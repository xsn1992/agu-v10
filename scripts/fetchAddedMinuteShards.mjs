import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parquetMetadata, parquetRead } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const STK_PATH = path.resolve('src/quant/data/realStockDataDaily.json.gz');
const OUT_SHARD_DIR = path.resolve('src/quant/data');
const OUT_SHARD_PREFIX = 'realMinutePart';
const CACHE_DIR = '/tmp/axmn_added_cache';
const MAX_SHARD_RAW_BYTES = 18 * 1024 * 1024;
const MIN_START_DATE = '2015-01-05';
const MIN_TS_MS = Date.UTC(2015, 0, 5, 0, 0, 0);

const LOCK_MORNING_DOWN = 1;
const LOCK_MORNING_UP = 2;
const LOCK_SEALED_DOWN_ALL_DAY = 4;

const limitArg = process.argv.find((a) => a.startsWith('--limit='));
const LIMIT = limitArg ? Number(limitArg.split('=')[1]) : Infinity;
const concArg = process.argv.find((a) => a.startsWith('--conc='));
const CONC = concArg ? Math.max(1, Math.min(4, Number(concArg.split('=')[1]))) : 2;
const packOnly = process.argv.includes('--pack-only');
const onlyArg = process.argv.find((a) => a.startsWith('--only-file='));
const ONLY_FILE = onlyArg ? path.resolve(onlyArg.split('=')[1]) : null;
const startShardArg = process.argv.find((a) => a.startsWith('--start-shard='));
const START_SHARD = startShardArg ? Number(startShardArg.split('=')[1]) : 6;

const clampBps = (v) => (!Number.isFinite(v) ? 0 : Math.max(-32767, Math.min(32767, Math.round(v))));
const dateStrToInt = (d) =>
  Number(d.slice(0, 4)) * 10000 + Number(d.slice(5, 7)) * 100 + Number(d.slice(8, 10));

function msToDateIntAndMins(tMs) {
  const d = new Date(tMs);
  return {
    dateInt: d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(),
    mins: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

function getExistingMinuteSymbols() {
  const syms = new Set();
  const files = fs.readdirSync(OUT_SHARD_DIR).filter((f) => /^realMinutePart\d+\.bin\.gz$/.test(f));
  for (const f of files) {
    const num = Number(f.match(/(\d+)/)[1]);
    if (num >= START_SHARD) continue; // ignore shards we are rebuilding
    const raw = zlib.gunzipSync(fs.readFileSync(path.join(OUT_SHARD_DIR, f)));
    if (raw.subarray(0, 4).toString('ascii') !== 'AXMN') continue;
    const version = raw.readUInt32LE(4);
    const symCount = raw.readUInt32LE(8);
    const sourceLen = raw.readUInt32LE(20);
    let pos = (24 + sourceLen + 3) & ~3;
    for (let i = 0; i < symCount; i++) {
      const symLen = raw.readUInt16LE(pos);
      const sym = raw.subarray(pos + 4, pos + 4 + symLen).toString('ascii');
      syms.add(sym);
      pos = (pos + 4 + symLen + 3) & ~3;
      const dayCount = raw.readUInt32LE(pos);
      pos += 4 + dayCount * 4;
      if (version === 1) {
        pos += (dayCount + 1) * 4;
        const totalInt16s = raw.readUInt32LE(pos);
        pos += 4 + ((totalInt16s * 2 + 3) & ~3);
      } else {
        pos += 4; // totalInt16s
        const byteLen = raw.readUInt32LE(pos);
        pos += 4 + ((byteLen + 3) & ~3);
      }
    }
  }
  return syms;
}

function encode1mDayToCompact15m(dayBars, meta) {
  if (!dayBars || dayBars.length < 4) return null;
  dayBars.sort((a, b) => a.mins - b.mins);

  const slots = Array.from({ length: 48 }, () => ({ o: 0, h: -1e9, l: 1e9, c: 0, n: 0 }));
  for (const b of dayBars) {
    const tot = b.mins;
    let idx = -1;
    if (tot >= 9 * 60 + 25 && tot <= 9 * 60 + 35) idx = 0;
    else if (tot > 9 * 60 + 35 && tot <= 11 * 60 + 30) {
      idx = Math.min(23, Math.floor((tot - (9 * 60 + 31)) / 5));
    } else if (tot >= 13 * 60 && tot <= 15 * 60 + 1) {
      idx = 24 + Math.min(23, Math.max(0, Math.floor((tot - (13 * 60 + 1)) / 5)));
    }
    if (idx < 0 || idx >= 48) continue;
    const s = slots[idx];
    if (s.n === 0) s.o = b.o;
    if (b.h > s.h) s.h = b.h;
    if (b.l < s.l) s.l = b.l;
    s.c = b.c;
    s.n++;
  }

  const firstValid = slots.find((s) => s.n > 0 && s.o > 0);
  if (!firstValid) return null;
  const op = firstValid.o;

  let lastC = op;
  for (let i = 0; i < 48; i++) {
    if (slots[i].n === 0 || slots[i].o <= 0) {
      slots[i].o = lastC;
      slots[i].h = lastC;
      slots[i].l = lastC;
      slots[i].c = lastC;
    } else {
      lastC = slots[i].c;
    }
  }

  const bps = (p) => clampBps((p / op - 1) * 10000);
  const avgIdx = (idxs) => {
    let sum = 0;
    for (const i of idxs) sum += bps(slots[i].c);
    return clampBps(sum / idxs.length);
  };

  const sell935Bps = avgIdx([0, 1, 2, 3]);
  const buy950Bps = avgIdx([3, 4, 5, 6]);
  const early935Bps = bps(slots[0].c);
  const mid1015Bps = avgIdx([8, 9, 10, 11]);
  const close1450Bps = avgIdx([46, 47]);

  let lockFlags = 0;
  let firstSellableBps = sell935Bps;
  const lim = meta?.lim ?? 0.095;
  const gap = meta?.openGapRatio ?? 1.0;
  const prevCloseEquiv = gap > 0 ? op / gap : op;

  if (prevCloseEquiv > 0) {
    const downLim = prevCloseEquiv * (1 - lim);
    const upLim = prevCloseEquiv * (1 + lim);
    const morningDown =
      slots[0].c <= downLim &&
      slots[1].c <= downLim &&
      slots[2].c <= downLim &&
      slots[3].c <= downLim &&
      slots[0].h <= downLim * 1.001 &&
      slots[1].h <= downLim * 1.001;
    if (morningDown) {
      lockFlags |= LOCK_MORNING_DOWN;
      let opened = false;
      for (let k = 4; k < 48; k++) {
        if (slots[k].h > downLim * 1.001) {
          firstSellableBps = bps(slots[k].c);
          opened = true;
          break;
        }
      }
      if (!opened) lockFlags |= LOCK_SEALED_DOWN_ALL_DAY;
    }
    const morningUp =
      slots[0].c >= upLim &&
      slots[1].c >= upLim &&
      slots[2].c >= upLim &&
      slots[0].l >= upLim * 0.999 &&
      slots[1].l >= upLim * 0.999;
    if (morningUp) lockFlags |= LOCK_MORNING_UP;
  }

  // Exact 5m TWAP headers [1..7] + real 15m (16-bar) chronological pathHL
  const out = new Array(8 + 32);
  out[0] = 15;
  out[1] = sell935Bps;
  out[2] = buy950Bps;
  out[3] = early935Bps;
  out[4] = mid1015Bps;
  out[5] = close1450Bps;
  out[6] = lockFlags;
  out[7] = firstSellableBps;
  for (let i = 0; i < 16; i++) {
    const b0 = slots[i * 3];
    const b1 = slots[i * 3 + 1];
    const b2 = slots[i * 3 + 2];
    out[8 + i * 2] = bps(Math.max(b0.h, b1.h, b2.h));
    out[8 + i * 2 + 1] = bps(Math.min(b0.l, b1.l, b2.l));
  }
  return out;
}

async function fetchBufferWithRetry(url, retries = 3, timeoutMs = 45000) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch {
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }
  return null;
}

async function processParquetUrl(url, symMetaMap) {
  let buf = await fetchBufferWithRetry(url, 3, 45000);
  if (!buf || buf.length < 100) return {};
  let ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  buf = null;

  const meta = parquetMetadata(ab);
  const byDay = new Map();
  let rowOffset = 0;
  for (const rg of meta.row_groups) {
    const numRows = Number(rg.num_rows);
    const rgStart = rowOffset;
    const rgEnd = rowOffset + numRows;
    rowOffset = rgEnd;

    const tsCol = rg.columns?.find((c) => {
      const p = c.meta_data?.path_in_schema;
      return Array.isArray(p) && p[p.length - 1] === 'timestamp';
    });
    const maxVal = tsCol?.meta_data?.statistics?.max_value ?? tsCol?.meta_data?.statistics?.max;
    if (maxVal !== undefined) {
      let maxMs = null;
      if (maxVal instanceof Date) maxMs = maxVal.getTime();
      else if (typeof maxVal === 'bigint' || typeof maxVal === 'number') {
        const n = Number(maxVal);
        maxMs = n > 1e14 ? Math.floor(n / 1000) : n > 1e11 ? n : n * 1000;
      }
      if (maxMs !== null && maxMs < MIN_TS_MS) continue;
    }

    const CHUNK = 40000;
    for (let cs = rgStart; cs < rgEnd; cs += CHUNK) {
      const ce = Math.min(rgEnd, cs + CHUNK);
      await parquetRead({
        file: ab,
        compressors,
        rowStart: cs,
        rowEnd: ce,
        columns: ['timestamp', 'open', 'high', 'low', 'close'],
        onComplete: (rows) => {
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            const ts = r[0];
            if (!(ts instanceof Date)) continue;
            const tMs = ts.getTime();
            if (tMs < MIN_TS_MS) continue;
            const { dateInt, mins } = msToDateIntAndMins(tMs);
            let arr = byDay.get(dateInt);
            if (!arr) {
              arr = [];
              byDay.set(dateInt, arr);
            }
            arr.push({ mins, o: r[1], h: r[2], l: r[3], c: r[4] });
          }
        },
      });
    }
  }
  ab = null;

  const days = {};
  for (const [dateInt, bars] of byDay.entries()) {
    const rec = encode1mDayToCompact15m(bars, symMetaMap.get(dateInt));
    if (rec) {
      const y = Math.floor(dateInt / 10000);
      const m = Math.floor((dateInt % 10000) / 100);
      const d = dateInt % 100;
      days[`${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`] = rec;
    }
  }
  return days;
}

function writeUVarint(buf, pos, u0) {
  let u = u0 >>> 0;
  while (u >= 0x80) {
    buf[pos++] = (u & 0x7f) | 0x80;
    u >>>= 7;
  }
  buf[pos++] = u;
  return pos;
}

function writeZigZag(buf, pos, v) {
  return writeUVarint(buf, pos, ((v << 1) ^ (v >> 31)) >>> 0);
}

function packShards(maxDate) {
  for (const f of fs.readdirSync(OUT_SHARD_DIR)) {
    const m = f.match(/^realMinutePart(\d+)\.bin\.gz$/);
    if (m && Number(m[1]) >= START_SHARD) {
      fs.unlinkSync(path.join(OUT_SHARD_DIR, f));
    }
  }

  const symFiles = fs
    .readdirSync(CACHE_DIR)
    .filter((f) => !f.startsWith('_') && f.endsWith('.json'))
    .sort();

  let shardIdx = START_SHARD;
  let shardChunks = [];
  let shardBytes = 0;
  let shardSyms = 0;
  let shardDayBars = 0;
  let shardMinDate = 99999999;
  let shardMaxDate = 0;
  let totalGzBytes = 0;
  let totalBars = 0;
  let totalSyms = 0;
  let scratch = Buffer.allocUnsafe(1024 * 1024);

  const flushShard = () => {
    if (shardChunks.length === 0) return;
    const sourceStr = `HuggingFace 1m->15m(5m TWAP headers) [Part ${shardIdx}] (${shardSyms} 标的 · ${shardDayBars} 条)`;
    const sourceBuf = Buffer.from(sourceStr, 'utf8');
    const hdrPadLen = (24 + sourceBuf.length + 3) & ~3;
    const hdr = Buffer.alloc(hdrPadLen);
    hdr.write('AXMN', 0, 'ascii');
    hdr.writeUInt32LE(2, 4);
    hdr.writeUInt32LE(shardSyms, 8);
    hdr.writeUInt32LE(shardMinDate, 12);
    hdr.writeUInt32LE(shardMaxDate, 16);
    hdr.writeUInt32LE(sourceBuf.length, 20);
    sourceBuf.copy(hdr, 24);
    const gz = zlib.gzipSync(Buffer.concat([hdr, ...shardChunks]), { level: 6 });
    const outPath = path.join(OUT_SHARD_DIR, `${OUT_SHARD_PREFIX}${shardIdx}.bin.gz`);
    fs.writeFileSync(outPath, gz);
    totalGzBytes += gz.length;
    console.log(
      `   Wrote ${OUT_SHARD_PREFIX}${shardIdx}.bin.gz (${(gz.length / 1048576).toFixed(2)} MB gz, ${shardSyms} syms, ${shardDayBars} bars)`
    );
    shardIdx++;
    shardChunks = [];
    shardBytes = 0;
    shardSyms = 0;
    shardDayBars = 0;
    shardMinDate = 99999999;
    shardMaxDate = 0;
    if (global.gc) global.gc();
  };

  for (const f of symFiles) {
    const sym = f.slice(0, -5);
    const mapObj = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, f), 'utf8'));
    const keys = Object.keys(mapObj).filter((d) => d >= MIN_START_DATE && d <= maxDate).sort();
    if (keys.length === 0) continue;
    totalSyms++;
    totalBars += keys.length;

    const d0 = dateStrToInt(keys[0]);
    const d1 = dateStrToInt(keys[keys.length - 1]);
    if (d0 < shardMinDate) shardMinDate = d0;
    if (d1 > shardMaxDate) shardMaxDate = d1;

    const symBuf = Buffer.from(sym, 'ascii');
    const symHdrLen = (4 + symBuf.length + 3) & ~3;
    const n = keys.length;
    let totalInt16s = 0;
    for (const k of keys) totalInt16s += mapObj[k].length;

    const maxBytesNeeded = totalInt16s * 3 + n * 8;
    if (scratch.length < maxBytesNeeded) {
      scratch = Buffer.allocUnsafe(maxBytesNeeded + 65536);
    }

    let wp = 0;
    const dates = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const k = keys[i];
      dates[i] = dateStrToInt(k);
      const arr = mapObj[k];
      wp = writeUVarint(scratch, wp, arr[0]);
      for (let m = 1; m <= 7; m++) wp = writeZigZag(scratch, wp, arr[m]);
      const pairs = (arr.length - 8) >> 1;
      wp = writeUVarint(scratch, wp, pairs);
      let prevH = 0;
      for (let bp = 0; bp < pairs; bp++) {
        const h = arr[8 + bp * 2];
        const l = arr[8 + bp * 2 + 1];
        wp = writeZigZag(scratch, wp, h - prevH);
        prevH = h;
        wp = writeZigZag(scratch, wp, h - l);
      }
    }

    const paddedPayloadLen = (wp + 3) & ~3;
    const recLen = symHdrLen + 4 + n * 4 + 4 + 4 + paddedPayloadLen;
    const buf = Buffer.alloc(recLen);
    let p = 0;
    buf.writeUInt16LE(symBuf.length, p);
    p += 4;
    symBuf.copy(buf, p);
    p = symHdrLen;
    buf.writeUInt32LE(n, p);
    p += 4;
    Buffer.from(dates.buffer).copy(buf, p);
    p += n * 4;
    buf.writeUInt32LE(totalInt16s, p);
    p += 4;
    buf.writeUInt32LE(wp, p);
    p += 4;
    scratch.copy(buf, p, 0, wp);
    shardChunks.push(buf);
    shardBytes += recLen;
    shardSyms++;
    shardDayBars += keys.length;
    if (shardBytes >= MAX_SHARD_RAW_BYTES) flushShard();
  }
  flushShard();
  console.log(
    `Packed ${shardIdx - START_SHARD} shards (${(totalGzBytes / 1048576).toFixed(2)} MB gz, ${totalSyms} syms, ${totalBars} dayBars).`
  );
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const rawStk = JSON.parse(zlib.gunzipSync(fs.readFileSync(STK_PATH)).toString('utf8'));
  const dates = rawStk.dates;
  const maxDate = dates[dates.length - 1];
  const existing = getExistingMinuteSymbols();

  if (packOnly) {
    packShards(maxDate);
    return;
  }

  let onlySet = null;
  if (ONLY_FILE && fs.existsSync(ONLY_FILE)) {
    onlySet = new Set(JSON.parse(fs.readFileSync(ONLY_FILE, 'utf8')));
  }

  const dailyMeta = new Map();
  const targetStocks = [];
  for (const st of rawStk.stocks) {
    if (existing.has(st.id)) continue;
    if (onlySet && !onlySet.has(st.id)) continue;
    targetStocks.push(st);
    const lim = st.board === 'STAR' || st.board === 'CHINEXT' || st.code.startsWith('30') || st.code.startsWith('688') ? 0.195 : 0.095;
    const mp = new Map();
    let prevC = 0;
    for (const bar of st.bars) {
      const dInt = dateStrToInt(dates[bar[0]]);
      const openGapRatio = prevC > 0 && bar[2] > 0 ? bar[2] / prevC : 1.0;
      mp.set(dInt, { lim, openGapRatio });
      prevC = bar[1];
    }
    dailyMeta.set(st.id, mp);
  }
  rawStk.stocks = [];

  // Load HF directory map
  const hfMapFile = path.join(CACHE_DIR, '_hf_map.json');
  let hfStockArr;
  if (fs.existsSync(hfMapFile)) {
    hfStockArr = JSON.parse(fs.readFileSync(hfMapFile, 'utf8'));
  } else {
    const res = await fetch('https://huggingface.co/api/datasets/vessel888/china-a-share-1min-ohlcv', {
      signal: AbortSignal.timeout(25000),
    });
    const tree = await res.json();
    hfStockArr = [];
    for (const s of tree?.siblings || []) {
      const m = String(s.rfilename || '').match(/^data\/stock_1m\/(SH|SZ|BJ)\/(\d{6})\.parquet$/);
      if (m) hfStockArr.push([`${m[1].toLowerCase()}${m[2]}`, s.rfilename]);
    }
    fs.writeFileSync(hfMapFile, JSON.stringify(hfStockArr));
  }
  const hfStockMap = new Map(hfStockArr);

  const tasks = [];
  for (const st of targetStocks) {
    const cacheFile = path.join(CACHE_DIR, `${st.id}.json`);
    if (fs.existsSync(cacheFile)) continue;
    const rf = hfStockMap.get(st.id);
    if (!rf) continue;
    tasks.push({
      sym: st.id,
      url: `https://huggingface.co/datasets/vessel888/china-a-share-1min-ohlcv/resolve/main/${rf}`,
    });
  }
  const runTasks = Number.isFinite(LIMIT) ? tasks.slice(0, LIMIT) : tasks;
  console.log(
    `Existing shard syms: ${existing.size} | Target missing: ${targetStocks.length} | Pending download: ${tasks.length} | Running: ${runTasks.length} (conc=${CONC})`
  );

  let ok = 0, fail = 0;
  for (let i = 0; i < runTasks.length; i += CONC) {
    const chunk = runTasks.slice(i, i + CONC);
    await Promise.all(
      chunk.map(async (task) => {
        try {
          const days = await processParquetUrl(task.url, dailyMeta.get(task.sym) || new Map());
          const cnt = Object.keys(days).length;
          if (cnt > 0) {
            fs.writeFileSync(path.join(CACHE_DIR, `${task.sym}.json`), JSON.stringify(days));
            ok++;
          } else {
            fail++;
          }
        } catch (e) {
          fail++;
        }
      })
    );
    if (global.gc) global.gc();
    if ((i / CONC) % 10 === 0 || i + CONC >= runTasks.length) {
      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      console.log(`   Progress: ${Math.min(i + CONC, runTasks.length)}/${runTasks.length} (ok=${ok}, fail=${fail}, ${elapsed}s)`);
    }
  }
  console.log(`Download batch done in ${((Date.now() - t0) / 1000).toFixed(1)}s (ok=${ok}, fail=${fail}).`);
  if (packOnly || runTasks.length === tasks.length) {
    packShards(maxDate);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
