import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { getChinaTodayDate } from './constants';
import {
  applyLiveBatchQuotesToDatasets,
  clearMarketDatasetCache,
  getRealMarketDataset,
  getRealStockDataset,
} from './marketData';
import {
  AssetCategory,
  IntradayDrawdownPoint,
  LiveQuoteTick,
  TodayOverviewSummary,
} from './types';

interface SinaKLineRow {
  day: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
}

interface QfqEntry {
  d: string;
  s: number;
  u: number;
}

interface StoredEtfRecord {
  id: string;
  code: string;
  name: string;
  sector: string;
  category: AssetCategory;
  isHedge: boolean;
  isTZero: boolean;
  isCrossBorder: boolean;
  firstDate: string;
  lastDate: string;
  bars: Array<[number, number, number, number, number, number]>;
}

interface RawRealDailyPayload {
  source: string;
  generatedAt: string;
  dates: string[];
  csi300Close: number[];
  csi300Open: number[];
  csi300High: number[];
  csi300Low: number[];
  csi1000Close: number[];
  csi300Volume: number[];
  etfCount?: number;
  etfs: StoredEtfRecord[];
}

interface StockQfqEntry {
  d: string;
  f: number;
}

interface StoredStockRecord {
  id: string;
  code: string;
  name: string;
  sector: string;
  board: 'MAIN' | 'CHINEXT' | 'STAR';
  firstDate: string;
  lastDate: string;
  bars: Array<[number, number, number, number, number, number]>;
}

interface RawRealStockPayload {
  source: string;
  generatedAt: string;
  dates: string[];
  stockCount: number;
  stocks: StoredStockRecord[];
}

export interface RealDataSyncResult {
  updated: boolean;
  latestDate: string;
  previousDate: string;
  addedDays: number;
  updatedEtfs: number;
  newEtfs: number;
  totalEtfs: number;
  checkedAt: string;
  elapsedMs: number;
  error?: string;
}

const DATA_PATH = path.resolve(
  process.cwd(),
  'src/quant/data/realMarketDataDaily.json.gz'
);

const STOCK_DATA_PATH = path.resolve(
  process.cwd(),
  'src/quant/data/realStockDataDaily.json.gz'
);

export function listStockDataPaths(): string[] {
  const dataDir = path.dirname(STOCK_DATA_PATH);
  if (!fs.existsSync(dataDir)) return [];
  const files = fs
    .readdirSync(dataDir)
    .filter(
      (f) =>
        f === 'realStockDataDaily.json.gz' ||
        /^realStockDataExtra\d+\.json\.gz$/.test(f)
    )
    .sort((a, b) => {
      if (a === 'realStockDataDaily.json.gz') return -1;
      if (b === 'realStockDataDaily.json.gz') return 1;
      return a.localeCompare(b, undefined, { numeric: true });
    });
  return files.map((f) => path.join(dataDir, f));
}

function isStockPayloadBehind(
  sp: RawRealStockPayload,
  targetDate: string,
  targetDateLen: number
): boolean {
  if (!Array.isArray(sp.dates) || !Array.isArray(sp.stocks) || sp.stocks.length === 0) {
    return false;
  }
  if (sp.dates.length < targetDateLen) return true;
  const activeStocksAtLatest = sp.stocks.filter((s) => s.lastDate >= targetDate).length;
  // Active A-share shards normally have ~97-100% coverage on the latest trading day;
  // <90% catches partial shard failures without looping on a handful of halted/delisted names.
  return activeStocksAtLatest < Math.floor(sp.stocks.length * 0.9);
}

let inflightSync: Promise<RealDataSyncResult> | null = null;
let lastCheckedAtMs = 0;
let lastSyncResult: RealDataSyncResult | null = null;

async function fetchTextWithTimeout(
  url: string,
  timeoutMs = 8000
): Promise<string> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
      Referer: 'https://finance.sina.com.cn/',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs = 8000
): Promise<T> {
  const txt = await fetchTextWithTimeout(url, timeoutMs);
  return JSON.parse(txt) as T;
}

async function fetchSinaDaily(
  sym: string,
  datalen: number
): Promise<SinaKLineRow[] | null> {
  for (let retry = 0; retry < 3; retry++) {
    try {
      const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=240&ma=no&datalen=${datalen}`;
      const data = await fetchJsonWithTimeout<SinaKLineRow[]>(url, 9000);
      if (Array.isArray(data) && data.length > 0) return data;
    } catch {
      await new Promise((r) => setTimeout(r, 120 * (retry + 1)));
    }
  }
  return null;
}

async function fetchSinaQfq(sym: string): Promise<QfqEntry[]> {
  for (let retry = 0; retry < 2; retry++) {
    try {
      const url = `https://finance.sina.com.cn/realstock/company/${sym}/qfq.js`;
      const txt = await fetchTextWithTimeout(url, 6000);
      const eqIdx = txt.indexOf('=');
      if (eqIdx === -1) return [];
      const endComment = txt.indexOf('/*');
      const jsonStr = (
        endComment > eqIdx
          ? txt.slice(eqIdx + 1, endComment)
          : txt.slice(eqIdx + 1)
      ).trim();
      const parsed = JSON.parse(jsonStr) as {
        data?: Array<{ d: string; s: number; u: number }>;
      };
      if (Array.isArray(parsed?.data)) {
        return parsed.data
          .map((x) => ({
            d: String(x.d),
            s: Number(x.s) || 1,
            u: Number(x.u) || 0,
          }))
          .sort((a, b) => (b.d > a.d ? 1 : -1));
      }
      return [];
    } catch {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
  return [];
}

function getSplitFactor(qfqList: QfqEntry[], day: string): { s: number; u: number } {
  for (const item of qfqList) {
    if (day >= item.d) return { s: item.s || 1, u: item.u || 0 };
  }
  return { s: 1, u: 0 };
}

async function fetchStockQfq(sym: string): Promise<StockQfqEntry[]> {
  for (let retry = 0; retry < 2; retry++) {
    try {
      const url = `https://finance.sina.com.cn/realstock/company/${sym}/qfq.js`;
      const txt = await fetchTextWithTimeout(url, 6000);
      const eqIdx = txt.indexOf('=');
      if (eqIdx === -1) return [];
      const endComment = txt.indexOf('/*');
      const jsonStr = (
        endComment > eqIdx
          ? txt.slice(eqIdx + 1, endComment)
          : txt.slice(eqIdx + 1)
      ).trim();
      const parsed = JSON.parse(jsonStr) as {
        data?: Array<{ d: string; f: number }>;
      };
      if (Array.isArray(parsed?.data)) {
        return parsed.data
          .map((x) => ({
            d: String(x.d),
            f: Number(x.f) || 1,
          }))
          .sort((a, b) => (b.d > a.d ? 1 : -1));
      }
      return [];
    } catch {
      await new Promise((r) => setTimeout(r, 80));
    }
  }
  return [];
}

function getStockQfqDivisor(qfqList: StockQfqEntry[], day: string): number {
  for (const item of qfqList) {
    if (day >= item.d) return item.f > 0 ? item.f : 1;
  }
  return 1;
}

async function syncSingleStockShard(
  filePath: string,
  benchmarkDates: string[],
  dateIndexMap: Map<string, number>,
  addedDays: number,
  options?: { onlyIfBehind?: boolean }
): Promise<{ updatedStocks: number; skipped: boolean }> {
  if (!fs.existsSync(filePath)) return { updatedStocks: 0, skipped: true };
  const stockPayload = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8')
  ) as RawRealStockPayload;

  const targetDate = benchmarkDates[benchmarkDates.length - 1] || '';
  if (
    options?.onlyIfBehind &&
    !isStockPayloadBehind(stockPayload, targetDate, benchmarkDates.length)
  ) {
    return { updatedStocks: 0, skipped: true };
  }

  const oldDates = stockPayload.dates;
  const dateGap = Math.max(0, benchmarkDates.length - oldDates.length);
  const tailLookback = Math.min(3000, Math.max(45, Math.max(addedDays, dateGap) + 35));
  const BATCH = 40;
  let updatedStocks = 0;

  for (let i = 0; i < stockPayload.stocks.length; i += BATCH) {
    const chunk = stockPayload.stocks.slice(i, i + BATCH);
    await Promise.all(
      chunk.map(async (stk) => {
        const [initialRows, qfqList] = await Promise.all([
          fetchSinaDaily(stk.id, tailLookback),
          fetchStockQfq(stk.id),
        ]);
        let rows = initialRows;
        if (!rows || rows.length === 0) return;

        const overlapDate = stk.lastDate;
        if (!rows.some((r) => r.day <= overlapDate) && tailLookback < 360) {
          const wider = await fetchSinaDaily(stk.id, 360);
          if (wider && wider.length > rows.length) rows = wider;
        }

        const validRows = rows.filter((r) => dateIndexMap.has(r.day));
        if (validRows.length === 0) return;
        const latestValid = validRows[validRows.length - 1];
        if (latestValid.day < overlapDate) return;

        let anchorRowIdx = -1;
        let anchorOldBarIdx = -1;
        for (let k = stk.bars.length - 1; k >= Math.max(0, stk.bars.length - 25); k--) {
          const bDay = oldDates[stk.bars[k][0]];
          const rIdx = validRows.findIndex((r) => r.day === bDay);
          if (rIdx >= 0) {
            anchorRowIdx = rIdx;
            anchorOldBarIdx = k;
            break;
          }
        }
        if (anchorRowIdx === -1 || anchorOldBarIdx === -1) return;

        const anchorRow = validRows[anchorRowIdx];
        const anchorDivisor = getStockQfqDivisor(qfqList, anchorRow.day);
        const newAnchorAdj = Number(anchorRow.close) / anchorDivisor;
        const oldAdjClose = stk.bars[anchorOldBarIdx][1];
        if (oldAdjClose > 0 && Number.isFinite(newAnchorAdj) && newAnchorAdj > 0) {
          const rescale = newAnchorAdj / oldAdjClose;
          if (Math.abs(rescale - 1) > 1e-4) {
            for (let k = 0; k < anchorOldBarIdx; k++) {
              stk.bars[k][1] = Number((stk.bars[k][1] * rescale).toFixed(4));
              stk.bars[k][2] = Number((stk.bars[k][2] * rescale).toFixed(4));
              stk.bars[k][3] = Number((stk.bars[k][3] * rescale).toFixed(4));
              stk.bars[k][4] = Number((stk.bars[k][4] * rescale).toFixed(4));
            }
          }
        }

        const anchorBIdx = dateIndexMap.get(anchorRow.day)!;
        while (stk.bars.length > 0 && stk.bars[stk.bars.length - 1][0] >= anchorBIdx) {
          stk.bars.pop();
        }

        for (let k = anchorRowIdx; k < validRows.length; k++) {
          const r = validRows[k];
          const bIdx = dateIndexMap.get(r.day);
          if (bIdx === undefined) continue;
          const f = getStockQfqDivisor(qfqList, r.day);
          const rawClose = Number(r.close);
          const adjClose = rawClose / f;
          if (!Number.isFinite(adjClose) || adjClose <= 0 || rawClose <= 0) continue;
          const vol = Number(r.volume) || 0;
          stk.bars.push([
            bIdx,
            Number(adjClose.toFixed(4)),
            Number((Number(r.open) / f).toFixed(4)),
            Number((Number(r.high) / f).toFixed(4)),
            Number((Number(r.low) / f).toFixed(4)),
            Math.round((vol * rawClose) / 1e4),
          ]);
        }

        if (stk.bars.length > 0) {
          stk.firstDate = benchmarkDates[stk.bars[0][0]];
          stk.lastDate = benchmarkDates[stk.bars[stk.bars.length - 1][0]];
          updatedStocks++;
        }
      })
    );
  }

  stockPayload.dates = benchmarkDates;
  stockPayload.generatedAt = new Date().toISOString();
  stockPayload.stockCount = stockPayload.stocks.length;

  const tmpStockPath = `${filePath}.tmp`;
  const gzStock = zlib.gzipSync(JSON.stringify(stockPayload), { level: 6 });
  fs.writeFileSync(tmpStockPath, gzStock);
  fs.renameSync(tmpStockPath, filePath);
  return { updatedStocks, skipped: false };
}

async function syncRealStockData(
  benchmarkDates: string[],
  dateIndexMap: Map<string, number>,
  addedDays: number,
  options?: { onlyBehindShards?: boolean }
): Promise<{ updatedStocks: number; updatedShards: number }> {
  const shardPaths = listStockDataPaths();
  let updatedStocks = 0;
  let updatedShards = 0;
  for (const fp of shardPaths) {
    const r = await syncSingleStockShard(fp, benchmarkDates, dateIndexMap, addedDays, {
      onlyIfBehind: options?.onlyBehindShards,
    });
    if (!r.skipped) {
      updatedShards++;
      updatedStocks += r.updatedStocks;
    }
  }
  return { updatedStocks, updatedShards };
}

async function fetchEtfDirectoryFromSina(): Promise<
  Array<{ sym: string; code: string; mkt: number; name: string }>
> {
  const map = new Map<
    string,
    { sym: string; code: string; mkt: number; name: string }
  >();
  for (let p = 1; p <= 18; p++) {
    try {
      const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${p}&num=100&sort=amount&asc=0&node=etf_hq_fund`;
      const arr = await fetchJsonWithTimeout<Array<{ symbol?: string; name?: string }>>(
        url,
        8000
      );
      if (!Array.isArray(arr) || arr.length === 0) break;
      for (const x of arr) {
        const sym = String(x.symbol || '').trim();
        if (!sym.startsWith('sh') && !sym.startsWith('sz')) continue;
        const code = sym.slice(2);
        const mkt = sym.startsWith('sh') ? 1 : 0;
        map.set(sym, { sym, code, mkt, name: String(x.name || code).trim() });
      }
    } catch {
      break;
    }
  }
  return Array.from(map.values());
}

function classifyEtf(
  name: string,
  stdCode: string
): {
  category: AssetCategory;
  sector: string;
  isHedge: boolean;
  isTZero: boolean;
  isCrossBorder: boolean;
} {
  const isCashFlowEquity = /现金流|自由现金|800现金|300现金|500现金/.test(name);
  const isCash =
    !isCashFlowEquity &&
    (/日利|添益|快线|货币|短融|现金|添利|日日鑫|财富宝|天天金|保证金|快钱/.test(name) ||
      stdCode.startsWith('5118') ||
      stdCode.startsWith('5119') ||
      stdCode === '511660.SH' ||
      stdCode === '159001.SZ' ||
      stdCode === '159005.SZ');
  const isConvertibleBond = /可转债/.test(name);
  const isBond =
    !isCash &&
    !isCashFlowEquity &&
    !isConvertibleBond &&
    (/债|政金|基准做市|国开/.test(name) ||
      /^信用/.test(name) ||
      stdCode.startsWith('511') ||
      stdCode.startsWith('551'));
  const isPhysicalGold =
    (/黄金|金ETF|上海金/.test(name) ||
      stdCode.startsWith('5188') ||
      stdCode.startsWith('159934') ||
      stdCode.startsWith('159937')) &&
    !/黄金股|黄金产业|有色|现金/.test(name);
  const isCommodityFut = /白银|豆粕|有色期货|能源化工|原油/.test(name);
  const isCrossBorder =
    !/A股/.test(name) &&
    /恒生|港股|纳指|标普|中概|日经|德国|法国|美国|香港|越南|印度|沙特|亚太|道琼斯|东南亚|巴西|英国/.test(
      name
    );
  const isTZero =
    isCash || isBond || isConvertibleBond || isPhysicalGold || isCommodityFut || isCrossBorder;

  if (isCash) {
    return { category: 'hedge', sector: '现金/短融货基', isHedge: true, isTZero: true, isCrossBorder: false };
  }
  if (isBond) {
    return { category: 'hedge', sector: '利率/信用债券', isHedge: true, isTZero: true, isCrossBorder: false };
  }
  if (isPhysicalGold) {
    return { category: 'hedge', sector: '黄金/贵金属避险', isHedge: true, isTZero: true, isCrossBorder: false };
  }
  if (isConvertibleBond) {
    return { category: 'cyclical', sector: '可转债混合(T+0)', isHedge: false, isTZero: true, isCrossBorder: false };
  }
  if (isCommodityFut) {
    return { category: 'cyclical', sector: '大宗商品期货(T+0)', isHedge: false, isTZero: true, isCrossBorder: false };
  }
  if (isCrossBorder) {
    return { category: 'growth', sector: '跨境QDII/港股(T+0)', isHedge: false, isTZero: true, isCrossBorder: true };
  }
  if (/黄金股|黄金产业/.test(name)) {
    return { category: 'cyclical', sector: '有色/贵金属股票', isHedge: false, isTZero: false, isCrossBorder: false };
  }
  if (isCashFlowEquity || /红利|低波|银行|价值|央企|国企|高股息|上证50|沪深300|A50|中证A500/.test(name)) {
    return { category: 'defensive_equity', sector: '红利/大盘价值', isHedge: false, isTZero: false, isCrossBorder: false };
  }
  if (/煤炭|有色|稀土|钢铁|化工|油气|能源|资源|证券|券商|金融|地产|基建|工业|交运|电力|公用/.test(name)) {
    return { category: 'cyclical', sector: '顺周期/金融资源', isHedge: false, isTZero: false, isCrossBorder: false };
  }
  return { category: 'growth', sector: '科技/成长/制造', isHedge: false, isTZero: false, isCrossBorder: false };
}

function computeQfqForwardAdjusted(
  validRows: SinaKLineRow[],
  qfqList: QfqEntry[]
): number[] {
  const rawCloses = validRows.map((r) => Number(r.close));
  const factors = validRows.map((r) => getSplitFactor(qfqList, r.day));
  const totalRetPrices = new Array<number>(validRows.length).fill(0);
  totalRetPrices[validRows.length - 1] = rawCloses[validRows.length - 1];

  for (let k = validRows.length - 1; k >= 1; k--) {
    const rawCurr = rawCloses[k];
    const rawPrev = rawCloses[k - 1];
    const fCurr = factors[k];
    const fPrev = factors[k - 1];
    const divPerOldShare = Math.max(0, fPrev.u - fCurr.u);
    const adjGrossRet =
      rawPrev > 0
        ? (rawCurr * (fPrev.s / Math.max(1e-6, fCurr.s)) + divPerOldShare) /
          rawPrev
        : 1;
    const safeRet = Math.max(0.75, Math.min(1.25, adjGrossRet));
    totalRetPrices[k - 1] = totalRetPrices[k] / safeRet;
  }
  return totalRetPrices;
}

export function getLastMarketSyncInfo(): RealDataSyncResult | null {
  return lastSyncResult;
}

async function performSync(force: boolean): Promise<RealDataSyncResult> {
  const t0 = Date.now();
  const payload = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(DATA_PATH)).toString('utf8')
  ) as RawRealDailyPayload;

  const previousDate = payload.dates[payload.dates.length - 1] || '2026-11-20';
  const todayChina = getChinaTodayDate();

  try {
    const [csi300Raw, csi1000Raw] = await Promise.all([
      fetchSinaDaily('sh000300', 60),
      fetchSinaDaily('sh000852', 60),
    ]);

    if (!csi300Raw?.length || !csi1000Raw?.length) {
      const res: RealDataSyncResult = {
        updated: false,
        latestDate: previousDate,
        previousDate,
        addedDays: 0,
        updatedEtfs: 0,
        newEtfs: 0,
        totalEtfs: payload.etfs.length,
        checkedAt: new Date().toISOString(),
        elapsedMs: Date.now() - t0,
        error: '无法连接新浪财经指数日线接口',
      };
      lastSyncResult = res;
      return res;
    }

    const csi300Rows = csi300Raw.filter(
      (r) => r.day >= '2015-01-05' && r.day <= todayChina
    );
    const latestRow = csi300Rows[csi300Rows.length - 1];
    if (!latestRow) {
      const res: RealDataSyncResult = {
        updated: false,
        latestDate: previousDate,
        previousDate,
        addedDays: 0,
        updatedEtfs: 0,
        newEtfs: 0,
        totalEtfs: payload.etfs.length,
        checkedAt: new Date().toISOString(),
        elapsedMs: Date.now() - t0,
      };
      lastSyncResult = res;
      return res;
    }

    const latestMarketDate = latestRow.day;
    const prevIdx = payload.dates.length - 1;
    const closeChanged =
      Math.abs(Number(latestRow.close) - (payload.csi300Close[prevIdx] ?? 0)) >
      1e-3;
    const volChanged =
      Math.abs(
        (Number(latestRow.volume) || 0) - (payload.csi300Volume[prevIdx] ?? 0)
      ) > 1000;

    const hasNewDates = latestMarketDate > previousDate;
    const sameDayChanged = latestMarketDate === previousDate && (closeChanged || volChanged);

    let stocksBehind = false;
    for (const shardPath of listStockDataPaths()) {
      try {
        const sp = JSON.parse(
          zlib.gunzipSync(fs.readFileSync(shardPath)).toString('utf8')
        ) as RawRealStockPayload;
        if (isStockPayloadBehind(sp, latestMarketDate, payload.dates.length)) {
          stocksBehind = true;
          break;
        }
      } catch {
        // Ignore unreadable shard during pre-check
      }
    }

    if (!hasNewDates && !sameDayChanged && !stocksBehind) {
      const res: RealDataSyncResult = {
        updated: false,
        latestDate: previousDate,
        previousDate,
        addedDays: 0,
        updatedEtfs: 0,
        newEtfs: 0,
        totalEtfs: payload.etfs.length,
        checkedAt: new Date().toISOString(),
        elapsedMs: Date.now() - t0,
      };
      lastCheckedAtMs = Date.now();
      lastSyncResult = res;
      return res;
    }

    const dateIndexMap = new Map<string, number>();
    for (let i = 0; i < payload.dates.length; i++) {
      dateIndexMap.set(payload.dates[i], i);
    }

    if (!hasNewDates && !sameDayChanged && stocksBehind) {
      const stkRes = await syncRealStockData(payload.dates, dateIndexMap, 5, {
        onlyBehindShards: !force,
      });
      clearMarketDatasetCache();
      lastCheckedAtMs = Date.now();
      const res: RealDataSyncResult = {
        updated: stkRes.updatedShards > 0,
        latestDate: previousDate,
        previousDate,
        addedDays: 0,
        updatedEtfs: 0,
        newEtfs: 0,
        totalEtfs: payload.etfs.length,
        checkedAt: new Date().toISOString(),
        elapsedMs: Date.now() - t0,
      };
      lastSyncResult = res;
      return res;
    }

    const csi1000ByDay = new Map<string, number>();
    for (const r of csi1000Raw) {
      csi1000ByDay.set(r.day, Number(r.close));
    }

    let addedDays = 0;
    for (const r of csi300Rows) {
      if (r.day < previousDate) continue;
      const existingIdx = dateIndexMap.get(r.day);
      const o = Number(r.open);
      const h = Number(r.high);
      const l = Number(r.low);
      const c = Number(r.close);
      const v = Number(r.volume) || 0;
      const c1000 =
        csi1000ByDay.get(r.day) ??
        payload.csi1000Close[payload.csi1000Close.length - 1];

      if (existingIdx !== undefined) {
        payload.csi300Open[existingIdx] = o;
        payload.csi300High[existingIdx] = h;
        payload.csi300Low[existingIdx] = l;
        payload.csi300Close[existingIdx] = c;
        payload.csi300Volume[existingIdx] = v;
        if (Number.isFinite(c1000) && c1000 > 0) {
          payload.csi1000Close[existingIdx] = c1000;
        }
      } else {
        const nextIdx = payload.dates.length;
        dateIndexMap.set(r.day, nextIdx);
        payload.dates.push(r.day);
        payload.csi300Open.push(o);
        payload.csi300High.push(h);
        payload.csi300Low.push(l);
        payload.csi300Close.push(c);
        payload.csi300Volume.push(v);
        payload.csi1000Close.push(
          Number.isFinite(c1000) && c1000 > 0
            ? c1000
            : payload.csi1000Close[payload.csi1000Close.length - 1]
        );
        addedDays++;
      }
    }

    const tailLookback = Math.min(3000, Math.max(45, addedDays + 35));
    const existingIds = new Set(payload.etfs.map((e) => e.id));

    // Only track genuinely brand-new IPO ETFs listed strictly after previousDate
    // so daily incremental sync never retroactively mutates historical backtest bars.
    const liveDir = await fetchEtfDirectoryFromSina();
    const liveNameMap = new Map(liveDir.map((x) => [x.sym, x.name]));
    const newListings = liveDir.filter((x) => !existingIds.has(x.sym));

    let updatedEtfs = 0;
    const BATCH = 50;

    for (let i = 0; i < payload.etfs.length; i += BATCH) {
      const chunk = payload.etfs.slice(i, i + BATCH);
      await Promise.all(
        chunk.map(async (etf) => {
          const freshName = liveNameMap.get(etf.id);
          if (freshName && freshName !== etf.name) etf.name = freshName;

          const [initialRows, qfqList] = await Promise.all([
            fetchSinaDaily(etf.id, tailLookback),
            fetchSinaQfq(etf.id),
          ]);
          let rows = initialRows;
          if (!rows || rows.length === 0) return;

          const overlapDate = etf.lastDate;
          // If ETF had been halted across the short lookback window, try wider window
          if (!rows.some((r) => r.day <= overlapDate) && tailLookback < 360) {
            const wider = await fetchSinaDaily(etf.id, 360);
            if (wider && wider.length > rows.length) rows = wider;
          }

          const validRows = rows.filter((r) => dateIndexMap.has(r.day));
          if (validRows.length === 0) return;

          const latestValid = validRows[validRows.length - 1];
          if (latestValid.day < overlapDate) return;

          const totalRetPrices = computeQfqForwardAdjusted(validRows, qfqList);

          // Find exact anchor index matching existing ETF bars for continuous前复权 splicing
          let anchorRowIdx = -1;
          let anchorOldBarIdx = -1;
          for (let k = etf.bars.length - 1; k >= Math.max(0, etf.bars.length - 25); k--) {
            const bDay = payload.dates[etf.bars[k][0]];
            const rIdx = validRows.findIndex((r) => r.day === bDay);
            if (rIdx >= 0) {
              anchorRowIdx = rIdx;
              anchorOldBarIdx = k;
              break;
            }
          }

          if (anchorRowIdx === -1 || anchorOldBarIdx === -1) return;

          const oldBar = etf.bars[anchorOldBarIdx];
          const oldAdjClose = oldBar[1];
          const newAnchorAdj = totalRetPrices[anchorRowIdx];
          if (
            oldAdjClose > 0 &&
            Number.isFinite(newAnchorAdj) &&
            newAnchorAdj > 0
          ) {
            const rescale = newAnchorAdj / oldAdjClose;
            if (Math.abs(rescale - 1) > 1e-4) {
              for (let k = 0; k < anchorOldBarIdx; k++) {
                etf.bars[k][1] = Number((etf.bars[k][1] * rescale).toFixed(4));
                etf.bars[k][2] = Number((etf.bars[k][2] * rescale).toFixed(4));
                etf.bars[k][3] = Number((etf.bars[k][3] * rescale).toFixed(4));
                etf.bars[k][4] = Number((etf.bars[k][4] * rescale).toFixed(4));
              }
            }
          }

          // Trim old bars from anchor onward and append freshly computed forward-adjusted bars
          const anchorBIdx = dateIndexMap.get(validRows[anchorRowIdx].day)!;
          while (
            etf.bars.length > 0 &&
            etf.bars[etf.bars.length - 1][0] >= anchorBIdx
          ) {
            etf.bars.pop();
          }

          for (let k = anchorRowIdx; k < validRows.length; k++) {
            const r = validRows[k];
            const bIdx = dateIndexMap.get(r.day);
            if (bIdx === undefined) continue;
            const rawClose = Number(r.close);
            const adjClose = totalRetPrices[k];
            if (!Number.isFinite(adjClose) || adjClose <= 0 || rawClose <= 0) {
              continue;
            }
            const ratio = adjClose / rawClose;
            const open = Number(r.open) * ratio;
            const high = Number(r.high) * ratio;
            const low = Number(r.low) * ratio;
            const vol = Number(r.volume) || 0;
            const amountWan = Math.round((vol * rawClose) / 1e4);
            etf.bars.push([
              bIdx,
              Number(adjClose.toFixed(4)),
              Number(open.toFixed(4)),
              Number(high.toFixed(4)),
              Number(low.toFixed(4)),
              amountWan,
            ]);
          }

          if (etf.bars.length > 0) {
            etf.firstDate = payload.dates[etf.bars[0][0]];
            etf.lastDate = payload.dates[etf.bars[etf.bars.length - 1][0]];
            updatedEtfs++;
          }
        })
      );
    }

    let newEtfs = 0;
    for (let i = 0; i < newListings.length; i += BATCH) {
      const chunk = newListings.slice(i, i + BATCH);
      const created = await Promise.all(
        chunk.map(async (item): Promise<StoredEtfRecord | null> => {
          const [rows, qfqList] = await Promise.all([
            fetchSinaDaily(item.sym, 120),
            fetchSinaQfq(item.sym),
          ]);
          if (!rows || rows.length === 0) return null;
          // Reject pre-existing long-tail ETFs that were never in the audited universe;
          // only admit genuine brand-new IPOs listed strictly after previousDate.
          if (rows[0].day <= previousDate) return null;
          const validRows = rows.filter((r) => dateIndexMap.has(r.day));
          if (validRows.length === 0) return null;
          const totalRetPrices = computeQfqForwardAdjusted(validRows, qfqList);
          const bars: Array<[number, number, number, number, number, number]> = [];
          for (let k = 0; k < validRows.length; k++) {
            const r = validRows[k];
            const bIdx = dateIndexMap.get(r.day)!;
            const rawClose = Number(r.close);
            const adjClose = totalRetPrices[k];
            if (!Number.isFinite(adjClose) || adjClose <= 0 || rawClose <= 0) continue;
            const ratio = adjClose / rawClose;
            bars.push([
              bIdx,
              Number(adjClose.toFixed(4)),
              Number((Number(r.open) * ratio).toFixed(4)),
              Number((Number(r.high) * ratio).toFixed(4)),
              Number((Number(r.low) * ratio).toFixed(4)),
              Math.round(((Number(r.volume) || 0) * rawClose) / 1e4),
            ]);
          }
          if (bars.length < 20) return null;
          const stdCode = `${item.code}.${item.mkt === 1 ? 'SH' : 'SZ'}`;
          const meta = classifyEtf(item.name, stdCode);
          return {
            id: item.sym,
            code: stdCode,
            name: item.name,
            sector: meta.sector,
            category: meta.category,
            isHedge: meta.isHedge,
            isTZero: meta.isTZero,
            isCrossBorder: meta.isCrossBorder,
            firstDate: payload.dates[bars[0][0]],
            lastDate: payload.dates[bars[bars.length - 1][0]],
            bars,
          };
        })
      );
      for (const rec of created) {
        if (rec) {
          payload.etfs.push(rec);
          newEtfs++;
        }
      }
    }

    payload.generatedAt = new Date().toISOString();
    payload.etfCount = payload.etfs.length;

    const tmpPath = `${DATA_PATH}.tmp`;
    const gz = zlib.gzipSync(JSON.stringify(payload), { level: 6 });
    fs.writeFileSync(tmpPath, gz);
    fs.renameSync(tmpPath, DATA_PATH);

    await syncRealStockData(payload.dates, dateIndexMap, addedDays);

    clearMarketDatasetCache();
    lastCheckedAtMs = Date.now();

    const finalLatestDate = payload.dates[payload.dates.length - 1];
    const res: RealDataSyncResult = {
      updated: true,
      latestDate: finalLatestDate,
      previousDate,
      addedDays,
      updatedEtfs,
      newEtfs,
      totalEtfs: payload.etfs.length,
      checkedAt: payload.generatedAt,
      elapsedMs: Date.now() - t0,
    };
    lastSyncResult = res;
    return res;
  } catch (err) {
    const res: RealDataSyncResult = {
      updated: false,
      latestDate: previousDate,
      previousDate,
      addedDays: 0,
      updatedEtfs: 0,
      newEtfs: 0,
      totalEtfs: payload.etfs.length,
      checkedAt: new Date().toISOString(),
      elapsedMs: Date.now() - t0,
      error: err instanceof Error ? err.message : '行情增量同步异常',
    };
    lastSyncResult = res;
    return res;
  }
}

export async function syncRealMarketDataToLatest(options?: {
  force?: boolean;
  minCheckIntervalMs?: number;
}): Promise<RealDataSyncResult> {
  const force = Boolean(options?.force);
  const cooldownMs = options?.minCheckIntervalMs ?? 5 * 60 * 1000;

  if (!force && lastSyncResult && Date.now() - lastCheckedAtMs < cooldownMs) {
    return lastSyncResult;
  }

  if (inflightSync) return inflightSync;

  inflightSync = performSync(force).finally(() => {
    inflightSync = null;
  });
  return inflightSync;
}

const intradayCache = new Map<
  string,
  { fetchedAt: number; points: IntradayDrawdownPoint[]; dataSourceLabel: string }
>();

async function fetchSinaIntraday30m(
  sym: string,
  datalen = 24
): Promise<SinaKLineRow[] | null> {
  for (let retry = 0; retry < 2; retry++) {
    try {
      const url = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${sym}&scale=30&ma=no&datalen=${datalen}`;
      const data = await fetchJsonWithTimeout<SinaKLineRow[]>(url, 6000);
      if (Array.isArray(data) && data.length > 0) return data;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return null;
}

export async function fetchTodayIntradayOverview(params: {
  todayOverview: TodayOverviewSummary;
  prevNav: number;
  prevDrawdown: number;
  csiPrevNav: number;
  csiPrevDrawdown: number;
}): Promise<{
  intradayDrawdownSeries: IntradayDrawdownPoint[];
  intradayMaxDrawdownPct: number;
  dataSourceLabel: string;
}> {
  const {
    todayOverview,
    prevNav,
    prevDrawdown,
    csiPrevNav,
    csiPrevDrawdown,
  } = params;
  const targetDate = todayOverview.date;
  const positions = todayOverview.heldPositions.filter((p) => p.weightPct > 0.1);
  const cacheKey = `${targetDate}|${positions
    .map((p) => `${p.id}:${p.weightPct.toFixed(2)}`)
    .join(',')}`;

  const cached = intradayCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 2 * 60 * 1000) {
    let minDd = 0;
    for (const pt of cached.points) {
      if (pt.strategyDrawdownPct < minDd) minDd = pt.strategyDrawdownPct;
    }
    return {
      intradayDrawdownSeries: cached.points,
      intradayMaxDrawdownPct: Number(minDd.toFixed(2)),
      dataSourceLabel: cached.dataSourceLabel,
    };
  }

  const symsToFetch = ['sh000300', ...positions.slice(0, 6).map((p) => p.id)];
  const rawSeries = await Promise.all(
    symsToFetch.map((sym) => fetchSinaIntraday30m(sym, 24))
  );

  const csiRows = rawSeries[0];
  if (!csiRows || csiRows.length === 0) {
    return {
      intradayDrawdownSeries: todayOverview.intradayDrawdownSeries,
      intradayMaxDrawdownPct: todayOverview.intradayMaxDrawdownPct,
      dataSourceLabel: todayOverview.dataSourceLabel,
    };
  }

  const parseIntradayMap = (rows: SinaKLineRow[] | null, fromOpen = false) => {
    if (!rows || rows.length === 0) return null;
    const prevBars = rows.filter((r) => r.day.slice(0, 10) < targetDate);
    const todayBars = rows.filter((r) => r.day.slice(0, 10) === targetDate);
    if (todayBars.length === 0) return null;
    const open0930 = Number(todayBars[0].open);
    const prevClose =
      prevBars.length > 0
        ? Number(prevBars[prevBars.length - 1].close)
        : open0930;
    const basePx = fromOpen && Number.isFinite(open0930) && open0930 > 0 ? open0930 : prevClose;
    if (!Number.isFinite(basePx) || basePx <= 0) return null;

    const map = new Map<string, number>();
    if (Number.isFinite(open0930) && open0930 > 0) {
      map.set('09:30', fromOpen ? 0 : open0930 / basePx - 1);
    }
    for (const r of todayBars) {
      const hhmm = r.day.slice(11, 16);
      const c = Number(r.close);
      if (hhmm && Number.isFinite(c) && c > 0) {
        map.set(hhmm, c / basePx - 1);
      }
    }
    return map;
  };

  const csiMap = parseIntradayMap(csiRows, false);
  if (!csiMap || csiMap.size === 0) {
    return {
      intradayDrawdownSeries: todayOverview.intradayDrawdownSeries,
      intradayMaxDrawdownPct: todayOverview.intradayMaxDrawdownPct,
      dataSourceLabel: todayOverview.dataSourceLabel,
    };
  }

  const posMaps = new Map<string, Map<string, number>>();
  for (let i = 0; i < positions.length && i < 6; i++) {
    const m = parseIntradayMap(rawSeries[i + 1], Boolean(positions[i].boughtTodayAtOpen));
    if (m) posMaps.set(positions[i].id, m);
  }

  const timeKeys = Array.from(csiMap.keys()).sort();
  const peakBeforeToday =
    prevDrawdown < -1e-6 ? prevNav / (1 + prevDrawdown) : prevNav;
  const csiPeakBeforeToday =
    csiPrevDrawdown < -1e-6 ? csiPrevNav / (1 + csiPrevDrawdown) : csiPrevNav;

  let runningPeak = Math.max(peakBeforeToday, prevNav);
  let csiRunningPeak = Math.max(csiPeakBeforeToday, csiPrevNav);

  const points: IntradayDrawdownPoint[] = [
    {
      time: '昨收',
      strategyDrawdownPct: Number((prevDrawdown * 100).toFixed(2)),
      benchmarkDrawdownPct: Number((csiPrevDrawdown * 100).toFixed(2)),
      strategyIntradayRetPct: 0,
      benchmarkIntradayRetPct: 0,
    },
  ];

  let intradayMinDd = prevDrawdown * 100;
  const closedTodayRet = (todayOverview.closedTodayContributionPct ?? 0) / 100;
  const dailyCostRet = (todayOverview.dailyCostPct ?? 0) / 100;

  for (const tKey of timeKeys) {
    const csiRet = csiMap.get(tKey) ?? 0;
    let portRet = 0;
    let coveredW = 0;
    for (const p of positions) {
      const pm = posMaps.get(p.id);
      const r = pm?.get(tKey);
      if (r !== undefined) {
        portRet += (p.weightPct / 100) * r;
        coveredW += p.weightPct;
      }
    }
    if (coveredW <= 0 && positions.length > 0) {
      portRet = todayOverview.dailyReturnPct / 100;
    } else {
      portRet += closedTodayRet - dailyCostRet;
    }

    const navT = prevNav * (1 + portRet);
    runningPeak = Math.max(runningPeak, navT);
    const ddPct = (navT / runningPeak - 1) * 100;
    if (ddPct < intradayMinDd) intradayMinDd = ddPct;

    const csiNavT = csiPrevNav * (1 + csiRet);
    csiRunningPeak = Math.max(csiRunningPeak, csiNavT);
    const csiDdPct = (csiNavT / csiRunningPeak - 1) * 100;

    points.push({
      time: tKey,
      strategyDrawdownPct: Number(ddPct.toFixed(2)),
      benchmarkDrawdownPct: Number(csiDdPct.toFixed(2)),
      strategyIntradayRetPct: Number((portRet * 100).toFixed(2)),
      benchmarkIntradayRetPct: Number((csiRet * 100).toFixed(2)),
    });
  }

  const label = `新浪财经 30分钟盘中真实K线 (${targetDate})`;
  intradayCache.set(cacheKey, {
    fetchedAt: Date.now(),
    points,
    dataSourceLabel: label,
  });

  return {
    intradayDrawdownSeries: points,
    intradayMaxDrawdownPct: Number(intradayMinDd.toFixed(2)),
    dataSourceLabel: label,
  };
}

async function fetchBatchWithGbk(url: string, timeoutMs = 5000): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://finance.sina.com.cn/',
        },
      });
      if (res.status === 429 || res.status === 456 || res.status >= 500) {
        lastErr = new Error(`HTTP ${res.status}`);
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      return new TextDecoder('gbk').decode(buf);
    } catch (err) {
      lastErr = err;
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Quote fetch failed');
}

export function parseTencentQuotesText(raw: string): Record<string, LiveQuoteTick> {
  const out: Record<string, LiveQuoteTick> = {};
  const chunks = raw.split(';');
  for (const chunk of chunks) {
    const m = chunk.match(/v_((?:sh|sz)\d{6})="([^"]+)"/);
    if (!m) continue;
    const sym = m[1];
    const parts = m[2].split('~');
    if (parts.length < 38) continue;
    const name = (parts[1] || sym).trim();
    const price = Number(parts[3]);
    const prevClose = Number(parts[4]);
    const open = Number(parts[5]);
    const tsRaw = (parts[30] || '').trim();
    const high = Number(parts[33]);
    const low = Number(parts[34]);
    const amountWan = Number(parts[37]) || 0;
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(prevClose) || prevClose <= 0) {
      continue;
    }
    const tsDigits = tsRaw.replace(/\D/g, '');
    if (tsDigits.length < 14) continue;
    const date = `${tsDigits.slice(0, 4)}-${tsDigits.slice(4, 6)}-${tsDigits.slice(6, 8)}`;
    const time = `${tsDigits.slice(8, 10)}:${tsDigits.slice(10, 12)}:${tsDigits.slice(12, 14)}`;
    out[sym] = {
      symbol: sym,
      name,
      date,
      time,
      open: Number.isFinite(open) && open > 0 ? open : price,
      prevClose,
      price,
      high: Number.isFinite(high) && high > 0 ? high : price,
      low: Number.isFinite(low) && low > 0 ? low : price,
      amountWan,
    };
  }
  return out;
}

export function parseSinaQuotesText(raw: string): Record<string, LiveQuoteTick> {
  const out: Record<string, LiveQuoteTick> = {};
  const lines = raw.split('\n');
  for (const line of lines) {
    const m = line.match(/hq_str_((?:sh|sz)\d{6})="([^"]+)"/);
    if (!m) continue;
    const sym = m[1];
    const f = m[2].split(',');
    if (f.length < 32) continue;
    const name = (f[0] || sym).trim();
    const open = Number(f[1]);
    const prevClose = Number(f[2]);
    const price = Number(f[3]);
    const high = Number(f[4]);
    const low = Number(f[5]);
    const amountWan = Math.round((Number(f[9]) || 0) / 1e4);
    const date = (f[30] || '').trim();
    const time = (f[31] || '').trim();
    if (
      !Number.isFinite(price) ||
      price <= 0 ||
      !Number.isFinite(prevClose) ||
      prevClose <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date)
    ) {
      continue;
    }
    out[sym] = {
      symbol: sym,
      name,
      date,
      time: /^\d{2}:\d{2}:\d{2}$/.test(time) ? time : '15:00:00',
      open: Number.isFinite(open) && open > 0 ? open : price,
      prevClose,
      price,
      high: Number.isFinite(high) && high > 0 ? high : price,
      low: Number.isFinite(low) && low > 0 ? low : price,
      amountWan,
    };
  }
  return out;
}

export async function fetchLiveQuotesBatch(
  symbols: string[]
): Promise<{ quotes: Record<string, LiveQuoteTick>; source: string }> {
  const unique = Array.from(new Set(symbols.filter((s) => /^(sh|sz)\d{6}$/.test(s))));
  const quotes: Record<string, LiveQuoteTick> = {};
  const CHUNK = 80;
  const CONCURRENCY = 4;
  let source = '腾讯高速批量行情';

  const chunks: string[][] = [];
  for (let i = 0; i < unique.length; i += CHUNK) {
    chunks.push(unique.slice(i, i + CHUNK));
  }

  for (let i = 0; i < chunks.length; i += CONCURRENCY) {
    const group = chunks.slice(i, i + CONCURRENCY);
    await Promise.all(
      group.map(async (chunk) => {
        try {
          const txt = await fetchBatchWithGbk(`https://qt.gtimg.cn/q=${chunk.join(',')}`, 5000);
          Object.assign(quotes, parseTencentQuotesText(txt));
        } catch {
          source = '新浪批量行情(备援)';
          try {
            const txt = await fetchBatchWithGbk(
              `https://hq.sinajs.cn/list=${chunk.join(',')}`,
              5000
            );
            Object.assign(quotes, parseSinaQuotesText(txt));
          } catch {
            // Ignore single chunk network hiccup
          }
        }
      })
    );
    if (i + CONCURRENCY < chunks.length) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  // Fallback for missing benchmark or symbols via Sina batch endpoint
  const missing = unique.filter((s) => !quotes[s]);
  if (!quotes['sh000300'] && missing.length > 0) {
    source = '新浪批量行情';
    const mChunks: string[][] = [];
    for (let i = 0; i < missing.length; i += CHUNK) {
      mChunks.push(missing.slice(i, i + CHUNK));
    }
    for (let i = 0; i < mChunks.length; i += CONCURRENCY) {
      await Promise.all(
        mChunks.slice(i, i + CONCURRENCY).map(async (chunk) => {
          try {
            const txt = await fetchBatchWithGbk(
              `https://hq.sinajs.cn/list=${chunk.join(',')}`,
              5000
            );
            Object.assign(quotes, parseSinaQuotesText(txt));
          } catch {
            // Ignore network error
          }
        })
      );
    }
  }

  return { quotes, source };
}

export interface LiveTickRefreshSummary {
  ok: boolean;
  updated: boolean;
  appendedDay: boolean;
  updatedEtfs: number;
  updatedStocks: number;
  totalQuotes: number;
  source: string;
  marketDate: string;
  marketTime: string;
  elapsedMs: number;
  error?: string;
}

export async function syncLiveBatchQuotesForUniverse(
  priorityHoldingIds: string[] = []
): Promise<LiveTickRefreshSummary> {
  const t0 = Date.now();
  try {
    const ds = getRealMarketDataset();
    const sds = getRealStockDataset();
    const lastBarIdx = ds.dates.length - 1;

    // Poll ALL active ETFs and ALL active stocks in ~400ms via parallel Tencent batch requests
    const activeEtfs = ds.etfs
      .filter((e) => e.lastBarIdx >= lastBarIdx - 15)
      .map((e) => e.id);
    const activeStocks = sds
      ? sds.stocks
          .filter((s) => s.lastBarIdx >= lastBarIdx - 15)
          .map((s) => s.id)
      : [];

    const symbols = [
      'sh000300',
      'sh000852',
      ...priorityHoldingIds,
      ...activeEtfs,
      ...activeStocks,
    ];

    const { quotes, source } = await fetchLiveQuotesBatch(symbols);
    const idxQ = quotes['sh000300'];
    if (!idxQ) {
      return {
        ok: false,
        updated: false,
        appendedDay: false,
        updatedEtfs: 0,
        updatedStocks: 0,
        totalQuotes: Object.keys(quotes).length,
        source,
        marketDate: ds.dates[lastBarIdx] || getChinaTodayDate(),
        marketTime: '--:--:--',
        elapsedMs: Date.now() - t0,
        error: '实时批量行情暂时不可达',
      };
    }

    const applied = applyLiveBatchQuotesToDatasets(quotes, idxQ.date);
    return {
      ok: true,
      updated: applied.updatedEtfs > 0 || applied.updatedStocks > 0,
      appendedDay: applied.appendedDay,
      updatedEtfs: applied.updatedEtfs,
      updatedStocks: applied.updatedStocks,
      totalQuotes: Object.keys(quotes).length,
      source,
      marketDate: applied.latestDate,
      marketTime: idxQ.time,
      elapsedMs: Date.now() - t0,
    };
  } catch (err) {
    return {
      ok: false,
      updated: false,
      appendedDay: false,
      updatedEtfs: 0,
      updatedStocks: 0,
      totalQuotes: 0,
      source: '实时批量行情',
      marketDate: getChinaTodayDate(),
      marketTime: '--:--:--',
      elapsedMs: Date.now() - t0,
      error: err instanceof Error ? err.message : '实时行情刷新异常',
    };
  }
}

