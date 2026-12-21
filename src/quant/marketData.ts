import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { AssetCategory, LiveQuoteTick } from './types';

export interface RealEtfMeta {
  idx: number;
  id: string;
  code: string;
  name: string;
  sector: string;
  category: AssetCategory;
  isHedge: boolean;
  isTZero: boolean;
  isCrossBorder: boolean;
  firstBarIdx: number;
  lastBarIdx: number;
  firstDate: string;
  lastDate: string;
}

export interface RealStockMeta {
  idx: number;
  id: string;
  code: string;
  name: string;
  sector: string;
  board: 'MAIN' | 'CHINEXT' | 'STAR';
  isTZero: boolean;
  isHedge: boolean;
  firstBarIdx: number;
  lastBarIdx: number;
  firstDate: string;
  lastDate: string;
}

export interface RealStockDataset {
  source: string;
  generatedAt: string;
  tradingDaysPerYear: number;
  dates: string[];
  stocks: RealStockMeta[];
  adjCloseMat: Float64Array[];
  openMat: Float64Array[];
  highMat: Float64Array[];
  lowMat: Float64Array[];
  amtWanMat: Float64Array[];
  retMat: Float64Array[];
}

export interface RealMarketDataset {
  source: string;
  generatedAt: string;
  tradingDaysPerYear: number;
  dates: string[];
  regimeLabels: string[];
  csi300Close: Float64Array;
  csi300Open: Float64Array;
  csi300High: Float64Array;
  csi300Low: Float64Array;
  csi1000Close: Float64Array;
  csi300Return: Float64Array;
  csi1000Return: Float64Array;
  csi300Vol12w: Float64Array; // trailing 20d/60d annualized volatility
  csi300Volume: Float64Array;
  etfs: RealEtfMeta[];
  adjCloseMat: Float64Array[]; // [etfIdx][barIdx] -> 0 if not listed/suspended
  rawCloseMat: Float64Array[];
  openMat: Float64Array[];
  highMat: Float64Array[];
  lowMat: Float64Array[];
  amtWanMat: Float64Array[]; // daily turnover in 10k RMB
  retMat: Float64Array[]; // daily return
}

interface RawRealDailyJson {
  source: string;
  generatedAt: string;
  dates: string[];
  csi300Close: number[];
  csi300Open?: number[];
  csi300High?: number[];
  csi300Low?: number[];
  csi1000Close: number[];
  csi300Volume?: number[];
  etfs: Array<{
    id: string;
    code: string;
    name: string;
    sector: string;
    category: AssetCategory;
    isHedge: boolean;
    isTZero?: boolean;
    isCrossBorder?: boolean;
    firstDate: string;
    lastDate: string;
    bars: Array<[number, number, number, number, number, number]>;
  }>;
}

interface RawRealStockJson {
  source: string;
  generatedAt: string;
  dates: string[];
  stocks: Array<{
    id: string;
    code: string;
    name: string;
    sector: string;
    board: 'MAIN' | 'CHINEXT' | 'STAR';
    firstDate: string;
    lastDate: string;
    bars: Array<[number, number, number, number, number, number]>;
  }>;
}

const REGIME_CALENDAR: Array<{ start: string; end: string; label: string }> = [
  { start: '2015-01-01', end: '2015-06-12', label: '2015 H1 杠杆改革牛' },
  { start: '2015-06-13', end: '2016-02-29', label: '2015-16 三轮股灾与熔断' },
  { start: '2016-03-01', end: '2017-12-31', label: '2016-17 供给侧改革与漂亮50' },
  { start: '2018-01-01', end: '2018-12-31', label: '2018 去杠杆与贸易战熊市' },
  { start: '2019-01-01', end: '2020-07-15', label: '2019-20 核心资产与半导体结构牛' },
  { start: '2020-07-16', end: '2021-12-31', label: '2021 碳中和新能源与顺周期爆发' },
  { start: '2022-01-01', end: '2022-10-31', label: '2022 全球加息与滞胀熊市' },
  { start: '2022-11-01', end: '2023-07-31', label: '2023 H1 AI算力与中特估轮动' },
  { start: '2023-08-01', end: '2024-09-20', label: '2023-24 缩量调整与高股息避险' },
  { start: '2024-09-21', end: '2025-06-30', label: '2024.924政策反转与科技自主' },
  { start: '2025-07-01', end: '2026-12-31', label: '2025-26 新质生产力与资源红利双驱' },
];

export function labelRegimeForDate(dateStr: string): string {
  for (const r of REGIME_CALENDAR) {
    if (dateStr >= r.start && dateStr <= r.end) return r.label;
  }
  return REGIME_CALENDAR[REGIME_CALENDAR.length - 1].label;
}

let cachedDataset: RealMarketDataset | null = null;
let cachedStockDataset: RealStockDataset | null = null;

export function clearMarketDatasetCache() {
  cachedDataset = null;
  cachedStockDataset = null;
}

export interface StockShardFreshnessStats {
  totalStocks: number;
  stocksAtLatest: number;
  staleRecentStocks: number;
  latestMarketDate: string;
  latestStockDate: string;
}

export function getStockShardFreshnessStats(): StockShardFreshnessStats {
  const ds = getRealMarketDataset();
  const sds = getRealStockDataset();
  const latestMarketIdx = Math.max(0, ds.dates.length - 1);
  const latestMarketDate = ds.dates[latestMarketIdx] || '';
  if (!sds || sds.stocks.length === 0) {
    return {
      totalStocks: 0,
      stocksAtLatest: 0,
      staleRecentStocks: 0,
      latestMarketDate,
      latestStockDate: '',
    };
  }
  let stocksAtLatest = 0;
  let staleRecentStocks = 0;
  let latestStockDate = '';
  for (let i = 0; i < sds.stocks.length; i++) {
    const m = sds.stocks[i];
    if (m.lastDate > latestStockDate) latestStockDate = m.lastDate;
    if (m.lastBarIdx >= latestMarketIdx) {
      stocksAtLatest++;
    } else if (m.lastBarIdx >= latestMarketIdx - 15) {
      staleRecentStocks++;
    }
  }
  return {
    totalStocks: sds.stocks.length,
    stocksAtLatest,
    staleRecentStocks,
    latestMarketDate,
    latestStockDate,
  };
}

export function getRealStockDataset(): RealStockDataset | null {
  if (cachedStockDataset) return cachedStockDataset;
  const stockGzPath = path.resolve(process.cwd(), 'src/quant/data/realStockDataDaily.json.gz');
  if (!fs.existsSync(stockGzPath)) return null;

  const raw = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(stockGzPath)).toString('utf8')
  ) as RawRealStockJson;

  // Merge compact sharded stock files (realStockDataExtra0..N.json.gz) so every file stays < 17 MB
  const dataDir = path.dirname(stockGzPath);
  const extraFiles = fs
    .readdirSync(dataDir)
    .filter((f) => /^realStockDataExtra\d+\.json\.gz$/.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const seenIds = new Set(raw.stocks.map((s) => s.id));
  const mergedStocks = [...raw.stocks];
  for (const ef of extraFiles) {
    const extraPath = path.join(dataDir, ef);
    const extraRaw = JSON.parse(
      zlib.gunzipSync(fs.readFileSync(extraPath)).toString('utf8')
    ) as RawRealStockJson;
    for (const s of extraRaw.stocks ?? []) {
      if (seenIds.has(s.id)) continue;
      seenIds.add(s.id);
      mergedStocks.push(s);
    }
  }
  const combinedSource =
    extraFiles.length > 0
      ? `${raw.source} + ${extraFiles.length} 个分层扩充真实A股分片 (${mergedStocks.length} 只)`
      : raw.source;

  const baseMarket = getRealMarketDataset();
  const T = Math.max(baseMarket.dates.length, raw.dates.length);
  const M = mergedStocks.length;

  const adjCloseMat: Float64Array[] = new Array(M);
  const openMat: Float64Array[] = new Array(M);
  const highMat: Float64Array[] = new Array(M);
  const lowMat: Float64Array[] = new Array(M);
  const amtWanMat: Float64Array[] = new Array(M);
  const retMat: Float64Array[] = new Array(M);
  const stocks: RealStockMeta[] = new Array(M);

  for (let j = 0; j < M; j++) {
    const src = mergedStocks[j];
    const adjArr = new Float64Array(T);
    const openArr = new Float64Array(T);
    const highArr = new Float64Array(T);
    const lowArr = new Float64Array(T);
    const amtArr = new Float64Array(T);
    const rArr = new Float64Array(T);

    for (const bar of src.bars) {
      const bIdx = bar[0];
      if (bIdx < 0 || bIdx >= T) continue;
      adjArr[bIdx] = bar[1];
      openArr[bIdx] = bar[2];
      highArr[bIdx] = bar[3];
      lowArr[bIdx] = bar[4];
      amtArr[bIdx] = bar[5];
    }

    const firstBarIdx = src.bars[0][0];
    const lastBarIdx = src.bars[src.bars.length - 1][0];
    for (let t = firstBarIdx + 1; t <= lastBarIdx; t++) {
      if (adjArr[t] === 0 && adjArr[t - 1] > 0) {
        adjArr[t] = adjArr[t - 1];
        openArr[t] = adjArr[t - 1];
        highArr[t] = adjArr[t - 1];
        lowArr[t] = adjArr[t - 1];
      }
      if (adjArr[t - 1] > 0 && adjArr[t] > 0) {
        rArr[t] = adjArr[t] / adjArr[t - 1] - 1;
      }
    }

    adjCloseMat[j] = adjArr;
    openMat[j] = openArr;
    highMat[j] = highArr;
    lowMat[j] = lowArr;
    amtWanMat[j] = amtArr;
    retMat[j] = rArr;

    const normalizedBoard =
      src.code.startsWith('688') || src.code.startsWith('689')
        ? 'STAR'
        : src.code.startsWith('30')
          ? 'CHINEXT'
          : (src.board ?? 'MAIN');

    stocks[j] = {
      idx: j,
      id: src.id,
      code: src.code,
      name: src.name,
      sector: src.sector,
      board: normalizedBoard,
      isTZero: false,
      isHedge: false,
      firstBarIdx,
      lastBarIdx,
      firstDate: src.firstDate,
      lastDate: src.lastDate,
    };
  }

  cachedStockDataset = {
    source: combinedSource,
    generatedAt: raw.generatedAt,
    tradingDaysPerYear: 243,
    dates: baseMarket.dates,
    stocks,
    adjCloseMat,
    openMat,
    highMat,
    lowMat,
    amtWanMat,
    retMat,
  };
  return cachedStockDataset;
}

export function getRealMarketDataset(): RealMarketDataset {
  if (cachedDataset) return cachedDataset;

  const dailyGzPath = path.resolve(process.cwd(), 'src/quant/data/realMarketDataDaily.json.gz');
  const raw = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(dailyGzPath)).toString('utf8')
  ) as RawRealDailyJson;

  const T = raw.dates.length;
  const N = raw.etfs.length;
  const tradingDaysPerYear = 243;

  const csi300Close = new Float64Array(T);
  const csi300Open = new Float64Array(T);
  const csi300High = new Float64Array(T);
  const csi300Low = new Float64Array(T);
  const csi1000Close = new Float64Array(T);
  const csi300Return = new Float64Array(T);
  const csi1000Return = new Float64Array(T);
  const csi300Vol12w = new Float64Array(T);
  const csi300Volume = new Float64Array(T);
  const regimeLabels: string[] = new Array(T);

  for (let t = 0; t < T; t++) {
    const c = raw.csi300Close[t];
    csi300Close[t] = c;
    csi300Open[t] = raw.csi300Open?.[t] ?? c;
    csi300High[t] = raw.csi300High?.[t] ?? c;
    csi300Low[t] = raw.csi300Low?.[t] ?? c;
    csi1000Close[t] = raw.csi1000Close[t];
    csi300Volume[t] = raw.csi300Volume?.[t] ?? 0;
    regimeLabels[t] = labelRegimeForDate(raw.dates[t]);
    csi300Return[t] =
      t > 0 && csi300Close[t - 1] > 0
        ? csi300Close[t] / csi300Close[t - 1] - 1
        : 0;
    csi1000Return[t] =
      t > 0 && csi1000Close[t - 1] > 0
        ? csi1000Close[t] / csi1000Close[t - 1] - 1
        : 0;

    // 60-day realized annualized vol (causal [t-59..t])
    const start = Math.max(1, t - 59);
    const sliceLen = Math.max(1, t - start + 1);
    let m = 0;
    for (let k = start; k <= t; k++) m += csi300Return[k];
    m /= sliceLen;
    let v = 0;
    for (let k = start; k <= t; k++) v += (csi300Return[k] - m) ** 2;
    csi300Vol12w[t] = Math.sqrt((v / sliceLen) * tradingDaysPerYear);
  }

  const adjCloseMat: Float64Array[] = new Array(N);
  const rawCloseMat: Float64Array[] = new Array(N);
  const openMat: Float64Array[] = new Array(N);
  const highMat: Float64Array[] = new Array(N);
  const lowMat: Float64Array[] = new Array(N);
  const amtWanMat: Float64Array[] = new Array(N);
  const retMat: Float64Array[] = new Array(N);
  const etfs: RealEtfMeta[] = new Array(N);

  for (let j = 0; j < N; j++) {
    const src = raw.etfs[j];
    const adjArr = new Float64Array(T);
    const rawArr = new Float64Array(T);
    const openArr = new Float64Array(T);
    const highArr = new Float64Array(T);
    const lowArr = new Float64Array(T);
    const amtArr = new Float64Array(T);
    const rArr = new Float64Array(T);

    for (const bar of src.bars) {
      const bIdx = bar[0];
      adjArr[bIdx] = bar[1];
      rawArr[bIdx] = bar[1];
      openArr[bIdx] = bar[2];
      highArr[bIdx] = bar[3];
      lowArr[bIdx] = bar[4];
      amtArr[bIdx] = bar[5];
    }

    const firstBarIdx = src.bars[0][0];
    const lastBarIdx = src.bars[src.bars.length - 1][0];
    for (let t = firstBarIdx + 1; t <= lastBarIdx; t++) {
      if (adjArr[t] === 0 && adjArr[t - 1] > 0) {
        adjArr[t] = adjArr[t - 1];
        rawArr[t] = rawArr[t - 1];
        openArr[t] = adjArr[t - 1];
        highArr[t] = adjArr[t - 1];
        lowArr[t] = adjArr[t - 1];
      }
      if (adjArr[t - 1] > 0 && adjArr[t] > 0) {
        rArr[t] = adjArr[t] / adjArr[t - 1] - 1;
      }
    }

    adjCloseMat[j] = adjArr;
    rawCloseMat[j] = rawArr;
    openMat[j] = openArr;
    highMat[j] = highArr;
    lowMat[j] = lowArr;
    amtWanMat[j] = amtArr;
    retMat[j] = rArr;

    const n = src.name;
    const isCashFlowEquity = /现金流|自由现金|800现金|300现金|500现金/.test(n);
    const isConvertibleBond = /可转债/.test(n);
    const isBondOrCash =
      !isCashFlowEquity &&
      !isConvertibleBond &&
      (/债|国开|政金|基准做市|短融|货币|日利|添益|快线|添利|日日鑫|财富宝|天天金|保证金|快钱/.test(
        n
      ) ||
        /^信用/.test(n) ||
        src.code.startsWith('511') ||
        src.code.startsWith('551'));
    const isPhysicalGold =
      (/黄金|上海金|金ETF/.test(n) ||
        src.code.startsWith('5188') ||
        src.code.startsWith('159934') ||
        src.code.startsWith('159937')) &&
      !/黄金股|黄金产业|有色|现金/.test(n);
    const isExcludedFakeHedge =
      n.includes('黄金股') ||
      n.includes('黄金产业') ||
      isConvertibleBond ||
      n.includes('能源化工') ||
      n.includes('豆粕') ||
      isCashFlowEquity;

    const isRealHedge = !isExcludedFakeHedge && (isBondOrCash || isPhysicalGold);
    const isCrossBorder =
      !/A股/.test(n) &&
      /恒生|港股|香港|纳指|标普|中概|日经|德国|法国|美国|越南|印度|沙特|亚太|道琼斯|东南亚|巴西|英国/.test(
        n
      );
    const isDefensiveDividend =
      !isRealHedge &&
      !isCrossBorder &&
      (isCashFlowEquity ||
        /红利|低波|银行|价值|央企|国企|高股息|上证50|沪深300|A50|中证A500/.test(n));
    const isTZero =
      isRealHedge ||
      isCrossBorder ||
      isConvertibleBond ||
      n.includes('豆粕') ||
      n.includes('能源化工') ||
      n.includes('白银') ||
      n.includes('有色期货');

    etfs[j] = {
      idx: j,
      id: src.id,
      code: src.code,
      name: src.name,
      sector: isBondOrCash
        ? /货币|日利|添益|快线|短融|现金|添利|日日鑫|财富宝|天天金|保证金|快钱/.test(n)
          ? '现金/短融货基'
          : '利率/信用债券'
        : isPhysicalGold
          ? '黄金/贵金属避险'
          : isDefensiveDividend
            ? '红利/大盘价值'
            : src.sector,
      category: isRealHedge
        ? 'hedge'
        : isDefensiveDividend
          ? 'defensive_equity'
          : src.category,
      isHedge: isRealHedge,
      isTZero,
      isCrossBorder,
      firstBarIdx,
      lastBarIdx,
      firstDate: src.firstDate,
      lastDate: src.lastDate,
    };
  }

  cachedDataset = {
    source: raw.source,
    generatedAt: raw.generatedAt,
    tradingDaysPerYear,
    dates: raw.dates,
    regimeLabels,
    csi300Close,
    csi300Open,
    csi300High,
    csi300Low,
    csi1000Close,
    csi300Return,
    csi1000Return,
    csi300Vol12w,
    csi300Volume,
    etfs,
    adjCloseMat,
    rawCloseMat,
    openMat,
    highMat,
    lowMat,
    amtWanMat,
    retMat,
  };

  return cachedDataset;
}

function extendFloat64Array(src: Float64Array, newVal = 0): Float64Array {
  const next = new Float64Array(src.length + 1);
  next.set(src);
  next[src.length] = newVal;
  return next;
}

export function applyLiveBatchQuotesToDatasets(
  quotes: Record<string, LiveQuoteTick>,
  tradeDate: string
): { updatedEtfs: number; updatedStocks: number; appendedDay: boolean; latestDate: string } {
  const ds = getRealMarketDataset();
  const sds = getRealStockDataset();
  const idxQuote = quotes['sh000300'];
  if (!idxQuote || idxQuote.price <= 0 || idxQuote.date !== tradeDate) {
    return {
      updatedEtfs: 0,
      updatedStocks: 0,
      appendedDay: false,
      latestDate: ds.dates[ds.dates.length - 1] || tradeDate,
    };
  }

  const lastStoredDate = ds.dates[ds.dates.length - 1];
  if (tradeDate < lastStoredDate) {
    return { updatedEtfs: 0, updatedStocks: 0, appendedDay: false, latestDate: lastStoredDate };
  }

  let appendedDay = false;
  if (tradeDate > lastStoredDate) {
    appendedDay = true;
    const tPrev = ds.dates.length - 1;
    ds.dates.push(tradeDate);
    ds.regimeLabels.push(labelRegimeForDate(tradeDate));
    ds.csi300Close = extendFloat64Array(ds.csi300Close, idxQuote.price);
    ds.csi300Open = extendFloat64Array(ds.csi300Open, idxQuote.open || idxQuote.price);
    ds.csi300High = extendFloat64Array(ds.csi300High, idxQuote.high || idxQuote.price);
    ds.csi300Low = extendFloat64Array(ds.csi300Low, idxQuote.low || idxQuote.price);
    const c1000q = quotes['sh000852'];
    ds.csi1000Close = extendFloat64Array(
      ds.csi1000Close,
      c1000q && c1000q.price > 0 ? c1000q.price : ds.csi1000Close[tPrev]
    );
    ds.csi300Return = extendFloat64Array(ds.csi300Return, 0);
    ds.csi1000Return = extendFloat64Array(ds.csi1000Return, 0);
    ds.csi300Vol12w = extendFloat64Array(ds.csi300Vol12w, ds.csi300Vol12w[tPrev] || 0.18);
    ds.csi300Volume = extendFloat64Array(
      ds.csi300Volume,
      idxQuote.amountWan > 0 ? idxQuote.amountWan : ds.csi300Volume[tPrev]
    );

    for (let j = 0; j < ds.etfs.length; j++) {
      const carry = ds.adjCloseMat[j][tPrev] || 0;
      ds.adjCloseMat[j] = extendFloat64Array(ds.adjCloseMat[j], carry);
      ds.rawCloseMat[j] = extendFloat64Array(ds.rawCloseMat[j], carry);
      ds.openMat[j] = extendFloat64Array(ds.openMat[j], carry);
      ds.highMat[j] = extendFloat64Array(ds.highMat[j], carry);
      ds.lowMat[j] = extendFloat64Array(ds.lowMat[j], carry);
      ds.amtWanMat[j] = extendFloat64Array(ds.amtWanMat[j], ds.amtWanMat[j][tPrev] || 0);
      ds.retMat[j] = extendFloat64Array(ds.retMat[j], 0);
      if (carry > 0 && ds.etfs[j].lastBarIdx === tPrev) {
        ds.etfs[j].lastBarIdx = tPrev + 1;
        ds.etfs[j].lastDate = tradeDate;
      }
    }

    if (sds) {
      for (let j = 0; j < sds.stocks.length; j++) {
        const carry = sds.adjCloseMat[j][tPrev] || 0;
        sds.adjCloseMat[j] = extendFloat64Array(sds.adjCloseMat[j], carry);
        sds.openMat[j] = extendFloat64Array(sds.openMat[j], carry);
        sds.highMat[j] = extendFloat64Array(sds.highMat[j], carry);
        sds.lowMat[j] = extendFloat64Array(sds.lowMat[j], carry);
        sds.amtWanMat[j] = extendFloat64Array(sds.amtWanMat[j], sds.amtWanMat[j][tPrev] || 0);
        sds.retMat[j] = extendFloat64Array(sds.retMat[j], 0);
        if (carry > 0 && sds.stocks[j].lastBarIdx === tPrev) {
          sds.stocks[j].lastBarIdx = tPrev + 1;
          sds.stocks[j].lastDate = tradeDate;
        }
      }
    }
  }

  const t = ds.dates.length - 1;
  const tPrev = Math.max(0, t - 1);
  ds.csi300Close[t] = idxQuote.price;
  ds.csi300Open[t] = idxQuote.open > 0 ? idxQuote.open : idxQuote.price;
  ds.csi300High[t] = idxQuote.high > 0 ? idxQuote.high : idxQuote.price;
  ds.csi300Low[t] = idxQuote.low > 0 ? idxQuote.low : idxQuote.price;
  if (idxQuote.amountWan > 0) ds.csi300Volume[t] = idxQuote.amountWan;
  if (t > 0 && ds.csi300Close[tPrev] > 0) {
    ds.csi300Return[t] = ds.csi300Close[t] / ds.csi300Close[tPrev] - 1;
  }
  const c1000q = quotes['sh000852'];
  if (c1000q && c1000q.price > 0) {
    ds.csi1000Close[t] = c1000q.price;
    if (t > 0 && ds.csi1000Close[tPrev] > 0) {
      ds.csi1000Return[t] = c1000q.price / ds.csi1000Close[tPrev] - 1;
    }
  }
  const startV = Math.max(1, t - 59);
  const lenV = Math.max(1, t - startV + 1);
  let meanV = 0;
  for (let k = startV; k <= t; k++) meanV += ds.csi300Return[k];
  meanV /= lenV;
  let varV = 0;
  for (let k = startV; k <= t; k++) varV += (ds.csi300Return[k] - meanV) ** 2;
  ds.csi300Vol12w[t] = Math.sqrt((varV / lenV) * ds.tradingDaysPerYear);

  let updatedEtfs = 0;
  for (let j = 0; j < ds.etfs.length; j++) {
    const meta = ds.etfs[j];
    const q = quotes[meta.id];
    if (!q || q.price <= 0 || q.prevClose <= 0 || t === 0) continue;
    const prevAdj = ds.adjCloseMat[j][tPrev];
    if (prevAdj <= 0) continue;

    // Exact QFQ-continuous live update: adjToday = prevAdj * (livePrice / exchangePrevClose)
    const ratio = prevAdj / q.prevClose;
    const adjClose = Number((q.price * ratio).toFixed(4));
    const adjOpen = Number(((q.open > 0 ? q.open : q.price) * ratio).toFixed(4));
    const adjHigh = Number(((q.high > 0 ? q.high : q.price) * ratio).toFixed(4));
    const adjLow = Number(((q.low > 0 ? q.low : q.price) * ratio).toFixed(4));
    ds.adjCloseMat[j][t] = adjClose;
    ds.rawCloseMat[j][t] = adjClose;
    ds.openMat[j][t] = adjOpen;
    ds.highMat[j][t] = adjHigh;
    ds.lowMat[j][t] = adjLow;
    if (q.amountWan > 0) ds.amtWanMat[j][t] = q.amountWan;
    ds.retMat[j][t] = adjClose / prevAdj - 1;
    meta.lastBarIdx = t;
    meta.lastDate = tradeDate;
    updatedEtfs++;
  }

  let updatedStocks = 0;
  if (sds) {
    for (let j = 0; j < sds.stocks.length; j++) {
      const meta = sds.stocks[j];
      const q = quotes[meta.id];
      if (!q || q.price <= 0 || q.prevClose <= 0 || t === 0) continue;
      const prevAdj = sds.adjCloseMat[j][tPrev];
      if (prevAdj <= 0) continue;
      const ratio = prevAdj / q.prevClose;
      const adjClose = Number((q.price * ratio).toFixed(4));
      sds.adjCloseMat[j][t] = adjClose;
      sds.openMat[j][t] = Number(((q.open > 0 ? q.open : q.price) * ratio).toFixed(4));
      sds.highMat[j][t] = Number(((q.high > 0 ? q.high : q.price) * ratio).toFixed(4));
      sds.lowMat[j][t] = Number(((q.low > 0 ? q.low : q.price) * ratio).toFixed(4));
      if (q.amountWan > 0) sds.amtWanMat[j][t] = q.amountWan;
      sds.retMat[j][t] = adjClose / prevAdj - 1;
      meta.lastBarIdx = t;
      meta.lastDate = tradeDate;
      updatedStocks++;
    }
  }

  return {
    updatedEtfs,
    updatedStocks,
    appendedDay,
    latestDate: ds.dates[ds.dates.length - 1],
  };
}

