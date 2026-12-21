import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

/**
 * Compact per-(symbol, date) intraday sub-hour schema backed by real historical 1m->5m/15m/30m/60m bars.
 * Values at indices [1..5] and [7..] are stored in basis points (bps) relative to day open[t]:
 *   price = open[t] * (1 + bps / 10000)
 * Layout of each Int16Array record:
 *   [0] scale: 5 (5-min bars, 48/day), 15 (15-min bars, 16/day), 30 (30-min bars, 8/day), or 60 (60-min bars, 4/day)
 *   [1] sell935Bps: TWAP sell window (09:35–09:50)
 *   [2] buy950Bps: TWAP buy window (09:50–10:05)
 *   [3] early935Bps: early open window (09:35–09:40 on 5m)
 *   [4] mid1015Bps: mid-morning window (10:10–10:30)
 *   [5] close1450Bps: closing TWAP window (14:50–15:00)
 *   [6] lockFlags: bitmask (1 = morningLockDown, 2 = morningLockUp, 4 = sealedLimitDownAllDay)
 *   [7] firstSellableBps: first non-limit-down bar close later in day when morningLockDown opens
 *   [8..] pathHL: chronological [highBps, lowBps, ...] pairs for every intraday sub-hour bar
 */
export const MIN_IDX_SCALE = 0;
export const MIN_IDX_SELL935 = 1;
export const MIN_IDX_BUY950 = 2;
export const MIN_IDX_EARLY935 = 3;
export const MIN_IDX_MID1015 = 4;
export const MIN_IDX_CLOSE1450 = 5;
export const MIN_IDX_LOCK_FLAGS = 6;
export const MIN_IDX_FIRST_SELLABLE = 7;
export const MIN_HEADER_LEN = 8;

export const LOCK_MORNING_DOWN = 1;
export const LOCK_MORNING_UP = 2;
export const LOCK_SEALED_DOWN_ALL_DAY = 4;

export interface SymbolMinuteSlab {
  dates: Int32Array;
  offsets: Uint32Array;
  data: Int16Array;
}

export interface RealMinuteDataset {
  source: string;
  minDate: string;
  maxDate: string;
  tickerCount: number;
  dayBarCount: number;
  syms: Map<string, SymbolMinuteSlab>;
}

export interface ChronoMinuteStopResult {
  side: 'SL' | 'TP';
  execPx: number;
  barSlotIdx: number;
  scale: 5 | 15 | 30 | 60;
  execTime: string;
}

let cachedMinuteDataset: RealMinuteDataset | null | undefined = undefined;

/**
 * Converts engine asset IDs/codes ('sh511010', 'sz301080', '301080.SZ', '600519.SH') to Sina symbols ('sh511010', 'sz301080').
 */
export function codeToSinaSym(idOrCode: string): string {
  const s = idOrCode.trim().toLowerCase();
  if (s.startsWith('sh') || s.startsWith('sz')) return s;
  const bare = s.replace(/\..*$/, '');
  return bare.startsWith('6') || bare.startsWith('5') ? `sh${bare}` : `sz${bare}`;
}

export function dateStrToInt(d: string): number {
  if (d.length < 10) return 0;
  return (
    (d.charCodeAt(0) - 48) * 10000000 +
    (d.charCodeAt(1) - 48) * 1000000 +
    (d.charCodeAt(2) - 48) * 100000 +
    (d.charCodeAt(3) - 48) * 10000 +
    (d.charCodeAt(5) - 48) * 1000 +
    (d.charCodeAt(6) - 48) * 100 +
    (d.charCodeAt(8) - 48) * 10 +
    (d.charCodeAt(9) - 48)
  );
}

export function dateIntToStr(n: number): string {
  const y = Math.floor(n / 10000);
  const m = Math.floor((n % 10000) / 100);
  const d = n % 100;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function getRealMinuteBar(
  ds: RealMinuteDataset | null | undefined,
  sinaSym: string,
  barDate: string
): Int16Array | null {
  if (!ds) return null;
  const slab = ds.syms.get(sinaSym);
  if (!slab) return null;
  const target = dateStrToInt(barDate);
  const dates = slab.dates;
  let lo = 0;
  let hi = dates.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const v = dates[mid];
    if (v === target) {
      return slab.data.subarray(slab.offsets[mid], slab.offsets[mid + 1]);
    }
    if (v < target) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

export function clearRealMinuteDatasetCache(): void {
  cachedMinuteDataset = undefined;
}

function loadPackedBinaryMinuteDataset(filePath: string): RealMinuteDataset {
  const raw = zlib.gunzipSync(fs.readFileSync(filePath));
  if (raw.subarray(0, 4).toString('ascii') !== 'AXMN') {
    throw new Error('Invalid AXMN minute slab magic');
  }
  const version = raw.readUInt32LE(4);
  if (version !== 1 && version !== 2) {
    throw new Error(`Unsupported AXMN version: ${version}`);
  }
  const symCount = raw.readUInt32LE(8);
  const minDateInt = raw.readUInt32LE(12);
  const maxDateInt = raw.readUInt32LE(16);
  const sourceLen = raw.readUInt32LE(20);
  let pos = 24;
  const source = raw.subarray(pos, pos + sourceLen).toString('utf8');
  pos = (pos + sourceLen + 3) & ~3;

  const syms = new Map<string, SymbolMinuteSlab>();
  let dayBarCount = 0;

  for (let i = 0; i < symCount; i++) {
    const symLen = raw.readUInt16LE(pos);
    pos += 4;
    const sym = raw.subarray(pos, pos + symLen).toString('ascii');
    pos = (pos + symLen + 3) & ~3;

    const dayCount = raw.readUInt32LE(pos);
    pos += 4;
    dayBarCount += dayCount;

    const dates = new Int32Array(dayCount);
    new Uint8Array(dates.buffer).set(raw.subarray(pos, pos + dayCount * 4));
    pos += dayCount * 4;

    if (version === 1) {
      const offsets = new Uint32Array(dayCount + 1);
      new Uint8Array(offsets.buffer).set(raw.subarray(pos, pos + (dayCount + 1) * 4));
      pos += (dayCount + 1) * 4;

      const totalInt16s = raw.readUInt32LE(pos);
      pos += 4;

      const data = new Int16Array(totalInt16s);
      new Uint8Array(data.buffer).set(raw.subarray(pos, pos + totalInt16s * 2));
      pos = (pos + totalInt16s * 2 + 3) & ~3;

      syms.set(sym, { dates, offsets, data });
    } else {
      const totalInt16s = raw.readUInt32LE(pos);
      pos += 4;
      const payloadByteLen = raw.readUInt32LE(pos);
      pos += 4;

      const offsets = new Uint32Array(dayCount + 1);
      const data = new Int16Array(totalInt16s);
      let p = pos;
      let outOff = 0;

      for (let d = 0; d < dayCount; d++) {
        offsets[d] = outOff;

        let u = 0;
        let sh = 0;
        while (true) {
          const b = raw[p++];
          u |= (b & 0x7f) << sh;
          if ((b & 0x80) === 0) break;
          sh += 7;
        }
        data[outOff++] = u;

        for (let k = 1; k <= 7; k++) {
          u = 0;
          sh = 0;
          while (true) {
            const b = raw[p++];
            u |= (b & 0x7f) << sh;
            if ((b & 0x80) === 0) break;
            sh += 7;
          }
          data[outOff++] = (u >>> 1) ^ -(u & 1);
        }

        u = 0;
        sh = 0;
        while (true) {
          const b = raw[p++];
          u |= (b & 0x7f) << sh;
          if ((b & 0x80) === 0) break;
          sh += 7;
        }
        const pairs = u;
        let prevH = 0;
        for (let bp = 0; bp < pairs; bp++) {
          u = 0;
          sh = 0;
          while (true) {
            const b = raw[p++];
            u |= (b & 0x7f) << sh;
            if ((b & 0x80) === 0) break;
            sh += 7;
          }
          const dh = (u >>> 1) ^ -(u & 1);
          const h = prevH + dh;
          prevH = h;

          u = 0;
          sh = 0;
          while (true) {
            const b = raw[p++];
            u |= (b & 0x7f) << sh;
            if ((b & 0x80) === 0) break;
            sh += 7;
          }
          const dl = (u >>> 1) ^ -(u & 1);
          data[outOff++] = h;
          data[outOff++] = h - dl;
        }
      }
      offsets[dayCount] = outOff;
      pos = (pos + payloadByteLen + 3) & ~3;

      syms.set(sym, { dates, offsets, data });
    }
  }

  return {
    source,
    minDate: dateIntToStr(minDateInt),
    maxDate: dateIntToStr(maxDateInt),
    tickerCount: syms.size,
    dayBarCount,
    syms,
  };
}

function loadLegacyNdjsonMinuteDataset(filePath: string): RealMinuteDataset {
  const text = zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8');
  const syms = new Map<string, SymbolMinuteSlab>();
  let dayBarCount = 0;
  let minDate = '9999-99-99';
  let maxDate = '0000-00-00';

  let pos = 0;
  while (pos < text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = text.length;
    if (nl > pos) {
      const parsed = JSON.parse(text.slice(pos, nl)) as {
        sym: string;
        days: Record<string, number[]>;
      };
      const keys = Object.keys(parsed.days).sort();
      const dates = new Int32Array(keys.length);
      const offsets = new Uint32Array(keys.length + 1);
      let totalLen = 0;
      for (let k = 0; k < keys.length; k++) {
        const d = keys[k];
        if (d < minDate) minDate = d;
        if (d > maxDate) maxDate = d;
        dates[k] = dateStrToInt(d);
        offsets[k] = totalLen;
        totalLen += parsed.days[d].length;
        dayBarCount++;
      }
      offsets[keys.length] = totalLen;
      const data = new Int16Array(totalLen);
      for (let k = 0; k < keys.length; k++) {
        data.set(parsed.days[keys[k]], offsets[k]);
      }
      syms.set(parsed.sym, { dates, offsets, data });
    }
    pos = nl + 1;
  }

  return {
    source: `Sina 真实 5m/15m/30m 分钟线 (${syms.size} 标的 · ${minDate}~${maxDate})`,
    minDate,
    maxDate,
    tickerCount: syms.size,
    dayBarCount,
    syms,
  };
}

export function getRealMinuteDataset(): RealMinuteDataset | null {
  if (cachedMinuteDataset !== undefined) return cachedMinuteDataset;
  const dataDirs = [
    path.resolve(process.cwd(), 'src/quant/data'),
    path.resolve(process.cwd(), 'dist/quant/data'),
  ];
  for (const dir of dataDirs) {
    if (!fs.existsSync(dir)) continue;
    const shards = fs
      .readdirSync(dir)
      .filter((f) => /^realMinutePart\d+\.bin\.gz$/.test(f))
      .sort((a, b) => {
        const na = Number(a.match(/\d+/)?.[0] ?? 0);
        const nb = Number(b.match(/\d+/)?.[0] ?? 0);
        return na - nb;
      });
    if (shards.length > 0) {
      try {
        const merged = new Map<string, SymbolMinuteSlab>();
        let minDate = '9999-99-99';
        let maxDate = '0000-00-00';
        let dayBarCount = 0;
        for (const f of shards) {
          const part = loadPackedBinaryMinuteDataset(path.join(dir, f));
          if (part.minDate < minDate) minDate = part.minDate;
          if (part.maxDate > maxDate) maxDate = part.maxDate;
          dayBarCount += part.dayBarCount;
          for (const [k, v] of part.syms.entries()) merged.set(k, v);
        }
        cachedMinuteDataset = {
          source: `HuggingFace 1m->5m/15m (${minDate}~${maxDate}) + Sina 5m/15m/30m/60m (${merged.size} 标的 · ${dayBarCount} 交易日条)`,
          minDate,
          maxDate,
          tickerCount: merged.size,
          dayBarCount,
          syms: merged,
        };
        return cachedMinuteDataset;
      } catch (e) {
        console.warn('[realMinuteData] Failed loading minute shards:', e);
      }
    }
  }

  const binCandidates = [
    path.resolve(process.cwd(), 'src/quant/data/realMinuteDataFull.bin.gz'),
    path.resolve(process.cwd(), 'dist/quant/data/realMinuteDataFull.bin.gz'),
  ];
  const binPath = binCandidates.find((p) => fs.existsSync(p));
  if (binPath) {
    try {
      cachedMinuteDataset = loadPackedBinaryMinuteDataset(binPath);
      return cachedMinuteDataset;
    } catch (e) {
      console.warn('[realMinuteData] Failed loading full binary:', e);
    }
  }

  const ndjsonCandidates = [
    path.resolve(process.cwd(), 'src/quant/data/realMinuteData.ndjson.gz'),
    path.resolve(process.cwd(), 'dist/quant/data/realMinuteData.ndjson.gz'),
  ];
  const filePath = ndjsonCandidates.find((p) => fs.existsSync(p));
  if (!filePath) {
    cachedMinuteDataset = null;
    return null;
  }

  try {
    cachedMinuteDataset = loadLegacyNdjsonMinuteDataset(filePath);
  } catch {
    cachedMinuteDataset = null;
  }
  return cachedMinuteDataset;
}

export function minuteSlotToChinaTime(scale: 5 | 15 | 30 | 60, barSlotIdx: number): string {
  const s = Math.max(0, barSlotIdx);
  const barsPerHalf = scale === 5 ? 24 : scale === 15 ? 8 : scale === 30 ? 4 : 2;
  if (s < barsPerHalf) {
    const mins = 9 * 60 + 30 + (s + 1) * scale;
    const hh = Math.floor(mins / 60);
    const mm = mins % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`;
  }
  const afternoonIdx = s - barsPerHalf;
  const mins = 13 * 60 + (afternoonIdx + 1) * scale;
  const hh = Math.floor(mins / 60);
  const mm = mins % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`;
}

/**
 * Evaluates intraday stop-loss (SL) and resting limit take-profit (TP) chronologically
 * across real sub-hour bars [high_k, low_k]:
 * - If position was newly bought at open TWAP window (`boughtAtOpen`), only bars strictly
 *   AFTER completion of the buy window (`startBarIdx`) can trigger intraday exits!
 * - Within the exact same sub-hour bar k, SL is checked before TP (conservative intra-bar ordering).
 * - Gap-down SL at 09:30 auction still checked first if `!boughtAtOpen`.
 */
export function evalChronoMinuteStopOrTp(params: {
  rawBar: Int16Array;
  op: number;
  pc: number;
  lim: number;
  boughtAtOpen: boolean;
  buyWindowKind?: 'buy950' | 'early935';
  avoidBoundaryWindows?: boolean;
  stopRatio: number;
  tpRatio: number;
  anchor: number;
  throughBuf: number;
}): ChronoMinuteStopResult | null {
  const {
    rawBar,
    op,
    pc,
    lim,
    boughtAtOpen,
    buyWindowKind = 'buy950',
    avoidBoundaryWindows = false,
    stopRatio,
    tpRatio,
    anchor,
    throughBuf,
  } = params;
  if (rawBar.length < MIN_HEADER_LEN + 2 || op <= 0 || pc <= 0) return null;

  const rawScale = rawBar[MIN_IDX_SCALE];
  const scale: 5 | 15 | 30 | 60 =
    rawScale === 5 ? 5 : rawScale === 15 ? 15 : rawScale === 30 ? 30 : 60;

  const hs = stopRatio > 0 ? anchor * stopRatio : 0;
  const tpPx = tpRatio > 1.0 ? anchor * tpRatio : 0;

  // Gap checks at 09:30 open for previously settled overnight holdings only (skipped when avoiding 09:30 boundary window)
  if (!boughtAtOpen && !avoidBoundaryWindows) {
    if (hs > 0 && op <= hs && op / pc - 1 > -lim) {
      return {
        side: 'SL',
        execPx: op,
        barSlotIdx: 0,
        scale,
        execTime: '09:30:00',
      };
    }
    if (tpPx > 0 && op >= tpPx * throughBuf && op / pc - 1 < lim) {
      return {
        side: 'TP',
        execPx: throughBuf > 1.0 ? tpPx : op,
        barSlotIdx: 0,
        scale,
        execTime: '09:30:00',
      };
    }
  }

  // Newly entered positions only check minute bars strictly AFTER buy execution completes
  let startBarIdx = 0;
  if (boughtAtOpen) {
    if (buyWindowKind === 'early935') {
      startBarIdx = scale === 5 ? 2 : 1;
    } else {
      startBarIdx = scale === 5 ? 7 : scale === 15 ? 2 : 1;
    }
  }

  const totalBars = Math.floor((rawBar.length - MIN_HEADER_LEN) / 2);
  for (let barIdx = startBarIdx; barIdx < totalBars; barIdx++) {
    const barTime = minuteSlotToChinaTime(scale, barIdx);
    if (avoidBoundaryWindows && (barTime < '09:35:00' || barTime >= '14:50:00')) {
      continue;
    }
    const off = MIN_HEADER_LEN + barIdx * 2;
    const barHi = op * (1 + rawBar[off] / 10000);
    const barLo = op * (1 + rawBar[off + 1] / 10000);

    // Within sub-hour bar `barIdx`, test SL first (conservative)
    if (hs > 0 && barLo <= hs && hs / pc - 1 > -lim) {
      return {
        side: 'SL',
        execPx: Math.min(barHi, hs),
        barSlotIdx: barIdx,
        scale,
        execTime: barTime,
      };
    }
    if (tpPx > 0 && barHi >= tpPx * throughBuf && tpPx / pc - 1 < lim) {
      return {
        side: 'TP',
        execPx: tpPx,
        barSlotIdx: barIdx,
        scale,
        execTime: barTime,
      };
    }
  }

  return null;
}
