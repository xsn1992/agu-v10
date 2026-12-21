import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parquetMetadata, parquetRead } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';

const MKT_PATH = path.resolve('src/quant/data/realMarketDataDaily.json.gz');
const STK_PATH = path.resolve('src/quant/data/realStockDataDaily.json.gz');
const LEGACY_MIN_PATH = path.resolve('src/quant/data/realMinuteData.ndjson.gz');
const OUT_SHARD_PREFIX = 'realMinutePart';
const OUT_SHARD_DIR = path.resolve('src/quant/data');
const MAX_SHARD_RAW_BYTES = 18 * 1024 * 1024;
const CACHE_DIR = '/tmp/axmn_min_cache';

const MIN_START_DATE = '2015-01-05';
const MIN_TS_MS = Date.UTC(2015, 0, 5, 0, 0, 0);
const LOCK_MORNING_DOWN = 1;
const LOCK_MORNING_UP = 2;
const LOCK_SEALED_DOWN_ALL_DAY = 4;

const clampBps = (v) => {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-32767, Math.min(32767, Math.round(v)));
};

const dateStrToInt = (d) =>
  Number(d.slice(0, 4)) * 10000 + Number(d.slice(5, 7)) * 100 + Number(d.slice(8, 10));

function msToDateIntAndMins(tMs) {
  const d = new Date(tMs);
  return {
    dateInt: d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate(),
    mins: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

function loadDailyContext() {
  const mkt = JSON.parse(zlib.gunzipSync(fs.readFileSync(MKT_PATH)).toString('utf8'));
  const dateInts = mkt.dates.map(dateStrToInt);
  const dailyMeta = new Map();

  for (const e of mkt.etfs || []) {
    const bars = e.bars || [];
    const dArr = new Int32Array(bars.length);
    const gapArr = new Float32Array(bars.length);
    let prevClose = 0;
    let maxAmtWan = 0;
    for (let k = 0; k < bars.length; k++) {
      const b = bars[k];
      dArr[k] = dateInts[b[0]] || 0;
      const cl = b[1];
      const op = b[2];
      const amt = b[5] || 0;
      if (amt > maxAmtWan) maxAmtWan = amt;
      gapArr[k] = prevClose > 0 && op > 0 ? op / prevClose : 1.0;
      if (cl > 0) prevClose = cl;
    }
    dailyMeta.set(e.id, { dArr, gapArr, isStock: false, board: 'MAIN', maxAmtWan });
  }
  const etfMetas = (mkt.etfs || []).map((e) => ({
    id: e.id,
    firstDate: e.firstDate,
    maxAmtWan: dailyMeta.get(e.id)?.maxAmtWan || 0,
  }));
  const maxDate = mkt.dates[mkt.dates.length - 1];
  const minDate = mkt.dates[0];

  const stk = JSON.parse(zlib.gunzipSync(fs.readFileSync(STK_PATH)).toString('utf8'));
  for (const s of stk.stocks || []) {
    const bars = s.bars || [];
    const dArr = new Int32Array(bars.length);
    const gapArr = new Float32Array(bars.length);
    let prevClose = 0;
    for (let k = 0; k < bars.length; k++) {
      const b = bars[k];
      dArr[k] = dateInts[b[0]] || 0;
      const cl = b[1];
      const op = b[2];
      gapArr[k] = prevClose > 0 && op > 0 ? op / prevClose : 1.0;
      if (cl > 0) prevClose = cl;
    }
    dailyMeta.set(s.id, { dArr, gapArr, isStock: true, board: s.board || 'MAIN' });
  }
  const stockMetas = (stk.stocks || []).map((s) => ({ id: s.id }));

  return { minDate, maxDate, etfs: etfMetas, stocks: stockMetas, dailyMeta };
}

function lookupDayMeta(symMeta, dateInt) {
  if (!symMeta) return undefined;
  const dArr = symMeta.dArr;
  let lo = 0;
  let hi = dArr.length - 1;
  let openGapRatio = 1.0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = dArr[mid];
    if (v === dateInt) {
      openGapRatio = symMeta.gapArr[mid];
      break;
    }
    if (v < dateInt) lo = mid + 1;
    else hi = mid - 1;
  }
  const is20 =
    symMeta.isStock &&
    (symMeta.board === 'STAR' || (symMeta.board === 'CHINEXT' && dateInt >= 20200824));
  return { openGapRatio, lim: is20 ? 0.192 : 0.095 };
}

function encode1mDayTo5mRecord(dayBars, meta, keepFull5mPath = true) {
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

  if (keepFull5mPath) {
    const out = new Array(8 + 96);
    out[0] = 5;
    out[1] = sell935Bps;
    out[2] = buy950Bps;
    out[3] = early935Bps;
    out[4] = mid1015Bps;
    out[5] = close1450Bps;
    out[6] = lockFlags;
    out[7] = firstSellableBps;
    for (let i = 0; i < 48; i++) {
      out[8 + i * 2] = bps(slots[i].h);
      out[8 + i * 2 + 1] = bps(slots[i].l);
    }
    return out;
  }

  // Exact 5m TWAP headers [1..7] + real 15m (16-bar) chronological pathHL for compact pre-2024 storage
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
    const hi = Math.max(b0.h, b1.h, b2.h);
    const lo = Math.min(b0.l, b1.l, b2.l);
    out[8 + i * 2] = bps(hi);
    out[8 + i * 2 + 1] = bps(lo);
  }
  return out;
}

function encodeSinaDayToRecord(dayBars, scale, meta) {
  const expectedSlots = scale === 5 ? 48 : scale === 15 ? 16 : scale === 30 ? 8 : 4;
  if (!dayBars || dayBars.length === 0) return null;
  dayBars.sort((a, b) => a.mins - b.mins);
  const op = dayBars[0].o;
  if (!(op > 0)) return null;

  const slots = Array.from({ length: expectedSlots }, () => ({ o: 0, h: -1e9, l: 1e9, c: 0, n: 0 }));
  for (const b of dayBars) {
    let idx = -1;
    if (b.mins <= 11 * 60 + 30) {
      idx = Math.min(expectedSlots / 2 - 1, Math.max(0, Math.floor((b.mins - (9 * 60 + 31)) / scale)));
    } else if (b.mins >= 13 * 60) {
      idx =
        expectedSlots / 2 +
        Math.min(expectedSlots / 2 - 1, Math.max(0, Math.floor((b.mins - (13 * 60 + 1)) / scale)));
    }
    if (idx < 0 || idx >= expectedSlots) continue;
    const s = slots[idx];
    if (s.n === 0) s.o = b.o;
    if (b.h > s.h) s.h = b.h;
    if (b.l < s.l) s.l = b.l;
    s.c = b.c;
    s.n++;
  }

  let lastC = op;
  for (let i = 0; i < expectedSlots; i++) {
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
  let sell935Bps = 0;
  let buy950Bps = 0;
  let early935Bps = 0;
  let mid1015Bps = 0;
  let close1450Bps = 0;

  if (scale === 5) {
    sell935Bps = clampBps((bps(slots[0].c) + bps(slots[1].c) + bps(slots[2].c) + bps(slots[3].c)) / 4);
    buy950Bps = clampBps((bps(slots[3].c) + bps(slots[4].c) + bps(slots[5].c) + bps(slots[6].c)) / 4);
    early935Bps = bps(slots[0].c);
    mid1015Bps = clampBps((bps(slots[8].c) + bps(slots[9].c) + bps(slots[10].c) + bps(slots[11].c)) / 4);
    close1450Bps = clampBps((bps(slots[46].c) + bps(slots[47].c)) / 2);
  } else if (scale === 15) {
    sell935Bps = bps(slots[0].c);
    buy950Bps = clampBps((bps(slots[1].c) + bps(slots[2].c)) / 2);
    early935Bps = clampBps((0 + bps(slots[0].c)) / 2);
    mid1015Bps = bps(slots[3].c);
    close1450Bps = bps(slots[15].c);
  } else if (scale === 30) {
    sell935Bps = clampBps((0 + bps(slots[0].c)) / 2);
    buy950Bps = bps(slots[0].c);
    early935Bps = clampBps((0 + bps(slots[0].c)) * 0.25);
    mid1015Bps = bps(slots[1].c);
    close1450Bps = bps(slots[7].c);
  } else {
    const b0c = bps(slots[0].c);
    sell935Bps = clampBps(b0c * 0.25);
    buy950Bps = clampBps(b0c * 0.5);
    early935Bps = clampBps(b0c * 0.12);
    mid1015Bps = b0c;
    close1450Bps = bps(slots[3].c);
  }

  let lockFlags = 0;
  let firstSellableBps = sell935Bps;
  const lim = meta?.lim ?? 0.095;
  const gap = meta?.openGapRatio ?? 1.0;
  const prevCloseEquiv = gap > 0 ? op / gap : op;
  if (prevCloseEquiv > 0) {
    const downLim = prevCloseEquiv * (1 - lim);
    const upLim = prevCloseEquiv * (1 + lim);
    const mEnd = scale === 5 ? 3 : 0;
    let allDown = true;
    for (let k = 0; k <= mEnd; k++) {
      if (slots[k].c > downLim || slots[k].h > downLim * 1.001) {
        allDown = false;
        break;
      }
    }
    if (allDown) {
      lockFlags |= LOCK_MORNING_DOWN;
      let opened = false;
      for (let k = mEnd + 1; k < expectedSlots; k++) {
        if (slots[k].h > downLim * 1.001) {
          firstSellableBps = bps(slots[k].c);
          opened = true;
          break;
        }
      }
      if (!opened) lockFlags |= LOCK_SEALED_DOWN_ALL_DAY;
    }
    if (slots[0].c >= upLim && slots[0].l >= upLim * 0.999) {
      lockFlags |= LOCK_MORNING_UP;
    }
  }

  const out = new Array(8 + expectedSlots * 2);
  out[0] = scale;
  out[1] = sell935Bps;
  out[2] = buy950Bps;
  out[3] = early935Bps;
  out[4] = mid1015Bps;
  out[5] = close1450Bps;
  out[6] = lockFlags;
  out[7] = firstSellableBps;
  for (let i = 0; i < expectedSlots; i++) {
    out[8 + i * 2] = bps(slots[i].h);
    out[8 + i * 2 + 1] = bps(slots[i].l);
  }
  return out;
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout(${ms}ms): ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fetchJsonWithRetry(url, retries = 2, timeoutMs = 10000) {
  for (let i = 0; i < retries; i++) {
    try {
      const text = await withTimeout(
        (async () => {
          const res = await fetch(url, {
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
              'User-Agent': 'Mozilla/5.0 Chrome/120.0.0.0 Safari/537.36',
              Referer: 'https://finance.sina.com.cn/',
            },
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return await res.text();
        })(),
        timeoutMs + 2000,
        url
      );
      return JSON.parse(text);
    } catch {
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }
  return null;
}

async function fetchBufferWithRetry(url, retries = 3, timeoutMs = 35000) {
  for (let i = 0; i < retries; i++) {
    try {
      return await withTimeout(
        (async () => {
          const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return Buffer.from(await res.arrayBuffer());
        })(),
        timeoutMs + 3000,
        url
      );
    } catch {
      await new Promise((r) => setTimeout(r, 300 * (i + 1)));
    }
  }
  return null;
}

async function processParquetUrl(sym, url, symDailyMeta) {
  let buf = await fetchBufferWithRetry(url, 3, 35000);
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
      if (maxMs !== null && maxMs < MIN_TS_MS) {
        continue;
      }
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
    const rec = encode1mDayTo5mRecord(
      bars,
      lookupDayMeta(symDailyMeta, dateInt),
      dateInt >= 20240516
    );
    if (rec) {
      const y = Math.floor(dateInt / 10000);
      const m = Math.floor((dateInt % 10000) / 100);
      const d = dateInt % 100;
      const dStr = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      days[dStr] = rec;
    }
  }
  return days;
}

async function fetchSinaMinuteForSym(sym, scales, symDailyMeta) {
  const days = {};
  const sortedScales = [...scales].sort((a, b) => b - a);
  for (const sc of sortedScales) {
    const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=${sc}&ma=no&datalen=10000`;
    const rows = await fetchJsonWithRetry(url, 2, 8000);
    if (!Array.isArray(rows) || rows.length === 0) continue;
    const byDay = new Map();
    for (const r of rows) {
      const dayStr = String(r.day || '').slice(0, 10);
      if (dayStr < MIN_START_DATE) continue;
      const tStr = String(r.day || '').slice(11, 19);
      const mins = Number(tStr.slice(0, 2)) * 60 + Number(tStr.slice(3, 5));
      let arr = byDay.get(dayStr);
      if (!arr) {
        arr = [];
        byDay.set(dayStr, arr);
      }
      arr.push({
        mins,
        o: Number(r.open),
        h: Number(r.high),
        l: Number(r.low),
        c: Number(r.close),
      });
    }
    for (const [dStr, bars] of byDay.entries()) {
      const rec = encodeSinaDayToRecord(bars, sc, lookupDayMeta(symDailyMeta, dateStrToInt(dStr)));
      if (rec) days[dStr] = rec;
    }
  }
  return days;
}

function writeSymCache(sym, daysObj) {
  const keys = Object.keys(daysObj).sort();
  if (keys.length === 0) return;
  fs.writeFileSync(path.join(CACHE_DIR, `${sym}.json`), JSON.stringify(daysObj));
}

function readSymCache(sym) {
  const cachePath = path.join(CACHE_DIR, `${sym}.json`);
  if (!fs.existsSync(cachePath)) return {};
  return JSON.parse(fs.readFileSync(cachePath, 'utf8'));
}

function mergeDayMaps(target, incoming) {
  for (const [d, arr] of Object.entries(incoming)) {
    const cur = target[d];
    if (!cur || arr[0] < cur[0]) {
      target[d] = arr;
    }
  }
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const maxPqArg = process.argv.find((a) => a.startsWith('--max-pq='));
  const maxPq = maxPqArg ? Number(maxPqArg.split('=')[1]) : Infinity;

  const ctx = loadDailyContext();
  console.log(
    `Loaded daily context: ${ctx.stocks.length} stocks, ${ctx.etfs.length} ETFs, dates ${ctx.minDate}..${ctx.maxDate}`
  );

  const seededSyms = new Set();
  const seedMarker = path.join(CACHE_DIR, '_seeded_syms.json');
  if (fs.existsSync(seedMarker)) {
    for (const s of JSON.parse(fs.readFileSync(seedMarker, 'utf8'))) seededSyms.add(s);
    console.log(`1. Reusing ${seededSyms.size} seeded symbols from cache.`);
  } else if (fs.existsSync(LEGACY_MIN_PATH)) {
    console.log('1. Seeding from existing realMinuteData.ndjson.gz...');
    const txt = zlib.gunzipSync(fs.readFileSync(LEGACY_MIN_PATH)).toString('utf8');
    let pos = 0;
    let cnt = 0;
    while (pos < txt.length) {
      let nl = txt.indexOf('\n', pos);
      if (nl < 0) nl = txt.length;
      if (nl > pos) {
        const parsed = JSON.parse(txt.slice(pos, nl));
        seededSyms.add(parsed.sym);
        writeSymCache(parsed.sym, parsed.days);
        cnt++;
      }
      pos = nl + 1;
    }
    fs.writeFileSync(seedMarker, JSON.stringify([...seededSyms]));
    console.log(`   Seeded ${cnt} symbols from realMinuteData.ndjson.gz.`);
  }

  const hfMapFile = path.join(CACHE_DIR, '_hf_map.json');
  let hfStockArr, hfEtfArr;
  if (fs.existsSync(hfMapFile)) {
    const cached = JSON.parse(fs.readFileSync(hfMapFile, 'utf8'));
    hfStockArr = cached.stocks;
    hfEtfArr = cached.etfs;
  } else {
    console.log('2. Fetching HuggingFace 1-min dataset directories...');
    const [stkTree, etfTree] = await Promise.all([
      fetchJsonWithRetry('https://huggingface.co/api/datasets/vessel888/china-a-share-1min-ohlcv', 3, 20000),
      fetchJsonWithRetry('https://huggingface.co/api/datasets/neigezhu/china-etf-1min-ohlcv', 3, 20000),
    ]);
    hfStockArr = [];
    for (const s of stkTree?.siblings || []) {
      const m = String(s.rfilename || '').match(/^data\/stock_1m\/(SH|SZ|BJ)\/(\d{6})\.parquet$/);
      if (m) hfStockArr.push([`${m[1].toLowerCase()}${m[2]}`, s.rfilename]);
    }
    hfEtfArr = [];
    for (const s of etfTree?.siblings || []) {
      const m = String(s.rfilename || '').match(/^data\/etf_1m\/(SH|SZ)\/(\d{6})\.parquet$/);
      if (m) hfEtfArr.push([`${m[1].toLowerCase()}${m[2]}`, s.rfilename]);
    }
    fs.writeFileSync(hfMapFile, JSON.stringify({ stocks: hfStockArr, etfs: hfEtfArr }));
  }

  const hfStockMap = new Map(hfStockArr);
  const hfEtfMap = new Map(hfEtfArr);

  const pqTasks = [];
  for (const st of ctx.stocks) {
    const rf = hfStockMap.get(st.id);
    if (rf) {
      pqTasks.push({
        sym: st.id,
        url: `https://huggingface.co/datasets/vessel888/china-a-share-1min-ohlcv/resolve/main/${rf}`,
      });
    }
  }
  for (const [sym, rf] of hfEtfMap.entries()) {
    if (!ctx.dailyMeta.has(sym)) continue;
    pqTasks.push({
      sym,
      url: `https://huggingface.co/datasets/neigezhu/china-etf-1min-ohlcv/resolve/main/${rf}`,
    });
  }

  const pqDoneMarker = path.join(CACHE_DIR, '_pq_done.json');
  const pqDoneSet = new Set(fs.existsSync(pqDoneMarker) ? JSON.parse(fs.readFileSync(pqDoneMarker, 'utf8')) : []);
  const allPending = pqTasks.filter((t) => !pqDoneSet.has(t.sym));
  const pendingPq = Number.isFinite(maxPq) ? allPending.slice(0, maxPq) : allPending;
  console.log(`3. Streaming ${pendingPq.length} of ${allPending.length} remaining (${pqTasks.length} total) Parquet 1m->5m files sequentially...`);

  for (let i = 0; i < pendingPq.length; i++) {
    const task = pendingPq[i];
    try {
      const hfDays = await processParquetUrl(task.sym, task.url, ctx.dailyMeta.get(task.sym));
      const cur = readSymCache(task.sym);
      mergeDayMaps(cur, hfDays);
      writeSymCache(task.sym, cur);
      pqDoneSet.add(task.sym);
    } catch (e) {
      console.warn(`   [warn] ${task.sym} failed: ${e.message}`);
    }
    if ((i + 1) % 10 === 0 || i + 1 === pendingPq.length) {
      fs.writeFileSync(pqDoneMarker, JSON.stringify([...pqDoneSet]));
      if (global.gc) global.gc();
      const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(0);
      console.log(
        `   Parquet: ${i + 1}/${pendingPq.length} (total ${pqDoneSet.size}/${pqTasks.length}, rss=${rssMb}MB, ${((Date.now() - t0) / 1000).toFixed(1)}s)`
      );
    }
  }

  if (pqDoneSet.size < pqTasks.length) {
    console.log(`Batch complete (${pqDoneSet.size}/${pqTasks.length}). Re-run to continue.`);
    return;
  }

  const stkDoneMarker = path.join(CACHE_DIR, '_stk_sina_done.json');
  if (!fs.existsSync(stkDoneMarker)) {
    const missingRecentStocks = ctx.stocks.filter((s) => !seededSyms.has(s.id)).map((s) => s.id);
    console.log(`4a. Fetching Sina 5m/15m/30m tail (2024-05~2026-12) for ${missingRecentStocks.length} stocks...`);
    for (let i = 0; i < missingRecentStocks.length; i += 8) {
      const chunk = missingRecentStocks.slice(i, i + 8);
      await Promise.all(
        chunk.map(async (sym) => {
          const d = await fetchSinaMinuteForSym(sym, [30, 15, 5], ctx.dailyMeta.get(sym));
          const cur = readSymCache(sym);
          mergeDayMaps(cur, d);
          writeSymCache(sym, cur);
        })
      );
    }
    fs.writeFileSync(stkDoneMarker, 'true');
  }

  // Enrich all seeded ETFs + active pre-2024 ETFs (maxAmtWan >= 300) with Sina 60m (2022-08~2024-05)
  const etfToEnrich = ctx.etfs
    .filter((e) => seededSyms.has(e.id) || (e.firstDate <= '2023-06-01' && e.maxAmtWan >= 300))
    .map((e) => e.id);
  const etfDoneMarker = path.join(CACHE_DIR, '_etf_sina_done.json');
  const etfDoneSet = new Set(fs.existsSync(etfDoneMarker) ? JSON.parse(fs.readFileSync(etfDoneMarker, 'utf8')) : []);
  const pendingEtfs = etfToEnrich.filter((sym) => !etfDoneSet.has(sym));
  console.log(`4b. Fetching Sina 60m (2022-08~2024-05) for ${pendingEtfs.length}/${etfToEnrich.length} ETFs...`);

  for (let i = 0; i < pendingEtfs.length; i += 8) {
    const chunk = pendingEtfs.slice(i, i + 8);
    await Promise.all(
      chunk.map(async (sym) => {
        const scales = seededSyms.has(sym) ? [60] : [60, 30];
        const d = await fetchSinaMinuteForSym(sym, scales, ctx.dailyMeta.get(sym));
        const cur = readSymCache(sym);
        mergeDayMaps(cur, d);
        writeSymCache(sym, cur);
        etfDoneSet.add(sym);
      })
    );
    fs.writeFileSync(etfDoneMarker, JSON.stringify([...etfDoneSet]));
    if ((i / 8) % 10 === 0 || i + 8 >= pendingEtfs.length) {
      console.log(`   Sina ETF progress: ${Math.min(i + 8, pendingEtfs.length)}/${pendingEtfs.length}`);
    }
    await new Promise((r) => setTimeout(r, 20));
  }

  console.log('5. Packing AXMN v2 sharded binary slabs (lossless ZigZag Varint, <=14MB/shard)...');
  const symFiles = fs
    .readdirSync(CACHE_DIR)
    .filter((f) => !f.startsWith('_') && f.endsWith('.json'))
    .sort();

  const writeUVarint = (buf, pos, u0) => {
    let u = u0 >>> 0;
    while (u >= 0x80) {
      buf[pos++] = (u & 0x7f) | 0x80;
      u >>>= 7;
    }
    buf[pos++] = u;
    return pos;
  };
  const writeZigZag = (buf, pos, v) => {
    const u = ((v << 1) ^ (v >> 31)) >>> 0;
    return writeUVarint(buf, pos, u);
  };

  // Remove stale shards before writing new ones
  for (const oldF of fs.readdirSync(OUT_SHARD_DIR)) {
    if (/^realMinutePart\d+\.bin\.gz$/.test(oldF) || oldF === 'realMinuteDataFull.bin.gz') {
      fs.unlinkSync(path.join(OUT_SHARD_DIR, oldF));
    }
  }

  let totalDayBars = 0;
  let validSymCount = 0;
  let totalGzBytes = 0;
  let shardIdx = 0;
  let shardChunks = [];
  let shardBytes = 0;
  let shardSyms = 0;
  let shardDayBars = 0;
  let shardMinDate = 99999999;
  let shardMaxDate = 0;
  let scratch = Buffer.allocUnsafe(1024 * 1024);

  const flushShard = () => {
    if (shardChunks.length === 0) return;
    const sourceStr = `HuggingFace 1m->5m/15m (2015~2026) + Sina 5m/15m/30m/60m [Part ${shardIdx}] (${shardSyms} 标的 · ${shardDayBars} 条)`;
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
    const rawBin = Buffer.concat([hdr, ...shardChunks]);
    const gz = zlib.gzipSync(rawBin, { level: 6 });
    const outPath = path.join(OUT_SHARD_DIR, `${OUT_SHARD_PREFIX}${shardIdx}.bin.gz`);
    fs.writeFileSync(outPath, gz);
    totalGzBytes += gz.length;
    console.log(
      `   Wrote ${OUT_SHARD_PREFIX}${shardIdx}.bin.gz (${(gz.length / (1024 * 1024)).toFixed(2)} MB gz, ${shardSyms} syms, ${shardDayBars} bars)`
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

  for (let si = 0; si < symFiles.length; si++) {
    const f = symFiles[si];
    const sym = f.slice(0, -5);
    const mapObj = readSymCache(sym);
    const keys = Object.keys(mapObj).filter((d) => d >= MIN_START_DATE && d <= ctx.maxDate).sort();
    if (keys.length === 0) continue;

    validSymCount++;
    totalDayBars += keys.length;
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
      for (let m = 1; m <= 7; m++) {
        wp = writeZigZag(scratch, wp, arr[m]);
      }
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

    if (shardBytes >= MAX_SHARD_RAW_BYTES) {
      flushShard();
    }
  }
  flushShard();

  console.log(
    `Done! Saved ${shardIdx} shards (${(totalGzBytes / (1024 * 1024)).toFixed(2)} MB total gzipped, ${validSymCount} syms, ${totalDayBars} dayBars) in ${((Date.now() - t0) / 1000).toFixed(1)}s.`
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
