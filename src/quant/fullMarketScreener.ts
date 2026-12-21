import {
  FullMarketScreenedStock,
  FullMarketScreenFunnel,
  FullMarketScreenOptions,
  FullMarketScreenReport,
  LiveTwapOrderRow,
} from './types';

export interface RawMarketQuoteRow {
  symbol: string; // e.g. sh600519, sz000001
  code: string; // e.g. 600519
  name: string;
  trade: number; // latest price (unadjusted RMB)
  changePercent: number; // daily % e.g. 2.34
  volume: number; // shares
  amount: number; // RMB (raw yuan, divide by 10000 for 万元)
  per: number | null; // PE TTM / dynamic
  pb: number | null;
  mktcap: number | null; // 万元 from Sina hs_a
  nmc: number | null; // 万元
}

export interface ScreenerOhlcBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  amountWan: number;
}

export const DEFAULT_FULL_MARKET_SCREEN_OPTIONS: FullMarketScreenOptions = {
  minAmtWan: 3000,
  minPrice: 3.0,
  maxLd60: 1,
  maxDdCap: 0.90,
  maxChangePct: 8.8,
  requirePositivePe: false,
  topK: 15,
};

const SINA_HEADERS = {
  Referer: 'https://finance.sina.com.cn/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'application/json,text/plain,*/*',
};

const SNAPSHOT_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedSnapshot: { fetchedAtMs: number; rows: RawMarketQuoteRow[] } | null = null;

export function classifyStockBoard(symbolOrCode: string): 'MAIN' | 'CHINEXT' | 'STAR' | 'OTHER' {
  const clean = symbolOrCode.trim().toLowerCase();
  const code = clean.replace(/^(sh|sz|bj)/, '');
  if (clean.startsWith('bj') || /^(4|8|92)/.test(code)) return 'OTHER';
  if (code.startsWith('688') || code.startsWith('689')) return 'STAR';
  if (code.startsWith('300') || code.startsWith('301')) return 'CHINEXT';
  if (/^(600|601|603|605|000|001|002|003)/.test(code)) return 'MAIN';
  return 'OTHER';
}

export function isStOrDelistingName(name: string): boolean {
  const upper = name.replace(/\s+/g, '').toUpperCase();
  if (!upper) return true;
  if (upper.includes('ST')) return true; // ST, *ST, SST, S*ST
  if (name.includes('退')) return true; // 退市整理 / XX退
  if (upper.startsWith('PT')) return true;
  return false;
}

export function normalizeScreenOptions(
  raw?: Partial<FullMarketScreenOptions> | null
): FullMarketScreenOptions {
  const base = DEFAULT_FULL_MARKET_SCREEN_OPTIONS;
  const clamp = (v: unknown, min: number, max: number, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    minAmtWan: clamp(raw?.minAmtWan, 500, 100000, base.minAmtWan),
    minPrice: clamp(raw?.minPrice, 1.0, 50, base.minPrice),
    maxLd60: Math.round(clamp(raw?.maxLd60, 0, 10, base.maxLd60)),
    maxDdCap: clamp(raw?.maxDdCap, 0.3, 3.0, base.maxDdCap),
    maxChangePct: clamp(raw?.maxChangePct, 3.0, 19.5, base.maxChangePct),
    requirePositivePe: Boolean(raw?.requirePositivePe ?? base.requirePositivePe),
    topK: Math.round(clamp(raw?.topK, 5, 30, base.topK)),
  };
}

/**
 * Pure deterministic T-1 snapshot funnel filter across all ~5,200+ SH/SZ A-shares.
 */
export function filterFullMarketSnapshot(
  rows: RawMarketQuoteRow[],
  options: FullMarketScreenOptions
): {
  passed: RawMarketQuoteRow[];
  funnel: Omit<
    FullMarketScreenFunnel,
    'klineAttemptedCount' | 'klineScoredCount' | 'excludedAntiDistressKline'
  >;
} {
  let excludedNonHsA = 0;
  let excludedStOrDelist = 0;
  let excludedSuspended = 0;
  let excludedLowPrice = 0;
  let excludedIlliquid = 0;
  let excludedChaseUp = 0;
  let excludedNegativePe = 0;
  const passed: RawMarketQuoteRow[] = [];

  for (const r of rows) {
    const board = classifyStockBoard(r.symbol || r.code);
    if (board === 'OTHER') {
      excludedNonHsA++;
      continue;
    }
    if (isStOrDelistingName(r.name)) {
      excludedStOrDelist++;
      continue;
    }
    if (!Number.isFinite(r.trade) || r.trade <= 0 || !Number.isFinite(r.amount) || r.amount <= 0) {
      excludedSuspended++;
      continue;
    }
    if (r.trade < options.minPrice) {
      excludedLowPrice++;
      continue;
    }
    const amtWan = r.amount / 10000;
    if (amtWan < options.minAmtWan) {
      excludedIlliquid++;
      continue;
    }
    if (Number.isFinite(r.changePercent) && r.changePercent > options.maxChangePct) {
      excludedChaseUp++;
      continue;
    }
    if (options.requirePositivePe && (r.per === null || !Number.isFinite(r.per) || r.per <= 0)) {
      excludedNegativePe++;
      continue;
    }
    passed.push(r);
  }

  return {
    passed,
    funnel: {
      totalScanned: rows.length,
      excludedNonHsA,
      excludedStOrDelist,
      excludedSuspended,
      excludedLowPrice,
      excludedIlliquid,
      excludedChaseUp,
      excludedNegativePe,
      passedSnapshotCount: passed.length,
    },
  };
}

/**
 * Pure strictly-causal multi-factor scorer on a stock's historical forward-adjusted daily bars.
 * Requires >= 125 valid bars so 120d drawdown, 60d vol/limit-down & 20d lower-wick are fully formed.
 */
export function scoreFullMarketCandidateBars(
  bars: ScreenerOhlcBar[],
  quote: RawMarketQuoteRow,
  options: FullMarketScreenOptions,
  inLocal462: boolean
): FullMarketScreenedStock | null {
  const valid = bars.filter(
    (b) => b.close > 0 && b.open > 0 && b.high > 0 && b.low > 0 && b.date
  );
  if (valid.length < 125) return null;

  const boardRaw = classifyStockBoard(quote.symbol || quote.code);
  if (boardRaw === 'OTHER') return null;

  const s = valid.length - 1;
  const lastBar = valid[s];
  const c0 = lastBar.close;

  // 20d average daily amount (万元)
  let amtSum = 0;
  let amtCnt = 0;
  for (let k = s - 19; k <= s; k++) {
    if (valid[k].amountWan > 0) {
      amtSum += valid[k].amountWan;
      amtCnt++;
    }
  }
  const todayAmtWan = quote.amount / 10000;
  const amt20Wan = amtCnt >= 5 ? amtSum / amtCnt : todayAmtWan;
  if (amt20Wan <= 0) return null;

  // Multi-horizon drawdowns from trailing highs (60 / 90 / 120 trading days)
  let h60 = c0;
  let h90 = c0;
  let h120 = c0;
  for (let k = s - 119; k <= s; k++) {
    const c = valid[k].close;
    if (c > h120) h120 = c;
    if (k >= s - 89 && c > h90) h90 = c;
    if (k >= s - 59 && c > h60) h60 = c;
  }
  const avgDd = (h60 / c0 - 1 + (h90 / c0 - 1) + (h120 / c0 - 1)) / 3;

  // 20d lower-wick absorption sum: sum((min(o, c) - lo) / c)
  let lowerWick20 = 0;
  for (let k = s - 19; k <= s; k++) {
    const b = valid[k];
    const bodyLow = Math.min(b.open, b.close);
    lowerWick20 += Math.max(0, (bodyLow - b.low) / b.close);
  }

  // Trailing 20d & 5d returns
  const c20 = valid[s - 20].close;
  const c5 = valid[s - 5].close;
  const ret20 = c20 > 0 ? c0 / c20 - 1 : 0;
  const ret5 = c5 > 0 ? c0 / c5 - 1 : 0;

  // Trailing 60d realized annualized volatility & limit-down distress count
  const ldThresh = boardRaw === 'MAIN' ? -0.092 : -0.185;
  let limitDown60 = 0;
  let sqSum = 0;
  let ma60Sum = 0;
  for (let k = s - 59; k <= s; k++) {
    ma60Sum += valid[k].close;
    const prevC = valid[k - 1].close;
    const r = prevC > 0 ? valid[k].close / prevC - 1 : 0;
    sqSum += r * r;
    if (r <= ldThresh) limitDown60++;
  }
  const ma60 = ma60Sum / 60;
  const annVol60 = Math.sqrt((sqSum / 60) * 242);
  const aboveMa60 = c0 > ma60;

  // 20d range & 60d low for V8 Engine B (RB elastic range-breakout)
  let h20 = c0;
  let l20 = c0;
  for (let k = s - 19; k <= s; k++) {
    if (valid[k].high > h20) h20 = valid[k].high;
    if (valid[k].low < l20) l20 = valid[k].low;
  }
  let lo60 = c0;
  for (let k = s - 59; k <= s; k++) {
    if (valid[k].close < lo60) lo60 = valid[k].close;
  }
  const range20 = l20 > 0 ? (h20 - l20) / l20 : 0;

  // Exact causal SM_DD_W score: -log(amt20Wan) + 2.0 * avgDd + 2.5 * lowerWick20
  const smScore = -Math.log(Math.max(100, amt20Wan)) + 2.0 * avgDd + 2.5 * lowerWick20;
  // Exact causal RB score: -log(amt20Wan) + 20 * range20 + 1.5 * min(2, log(c0 / lo60))
  const rbScore =
    -Math.log(Math.max(100, amt20Wan)) +
    20.0 * range20 +
    1.5 * Math.min(2.0, Math.log(Math.max(1.0001, c0 / Math.max(1e-4, lo60))));

  // Exact causal NH breakout score (eligible when above MA60 & 5d return <= +16%)
  let nhScore: number | null = null;
  if (aboveMa60 && ret5 <= 0.16) {
    let hi240 = c0;
    let hiMax = c0;
    const start240 = Math.max(0, s - 239);
    for (let k = 0; k <= s; k++) {
      const c = valid[k].close;
      if (c > hiMax) hiMax = c;
      if (k >= start240 && c > hi240) hi240 = c;
    }
    nhScore = (c0 / h120 + c0 / hi240 + c0 / hiMax) / 3;
  }

  // Causal anti-distress health gate (unadjusted live price + scale-free K-line ratios)
  const antiDistressPass =
    quote.trade >= options.minPrice &&
    limitDown60 <= options.maxLd60 &&
    avgDd <= options.maxDdCap &&
    amt20Wan >= options.minAmtWan * 0.65;

  const r2 = (n: number) => Number(n.toFixed(2));
  const r4 = (n: number) => Number(n.toFixed(4));

  return {
    symbol: quote.symbol.toLowerCase(),
    code: quote.code,
    name: quote.name,
    board: boardRaw,
    lastDate: lastBar.date,
    price: r2(quote.trade),
    changePct: r2(quote.changePercent),
    todayAmtWan: Math.round(todayAmtWan),
    amt20Wan: Math.round(amt20Wan),
    peTtm: quote.per !== null && Number.isFinite(quote.per) ? r2(quote.per) : null,
    pb: quote.pb !== null && Number.isFinite(quote.pb) ? r2(quote.pb) : null,
    mktCapYi:
      quote.mktcap !== null && Number.isFinite(quote.mktcap) && quote.mktcap > 0
        ? r2(quote.mktcap / 10000)
        : null,
    avgDdPct: r2(avgDd * 100),
    lowerWick20Pct: r2(lowerWick20 * 100),
    ret20Pct: r2(ret20 * 100),
    ret5Pct: r2(ret5 * 100),
    annVol60Pct: r2(annVol60 * 100),
    limitDown60,
    aboveMa60,
    smScore: r4(smScore),
    nhScore: nhScore !== null ? r4(nhScore) : null,
    rbScore: r4(rbScore),
    antiDistressPass,
    inLocal462,
    discoveryTag: inLocal462 ? '本地462池内' : '全市场新发现',
  };
}

function escapeCsvCell(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function buildScreenerCsv(
  items: FullMarketScreenedStock[],
  bucket: 'SM' | 'NH'
): string {
  const header = [
    '排名',
    '股票代码',
    '股票名称',
    '板块',
    '来源标记',
    '最新交易日',
    '现价(元)',
    '当日涨跌(%)',
    '当日成交额(万)',
    '20日均额(万)',
    '总市值(亿)',
    'PE',
    '平均回撤60/90/120(%)',
    '20日下影线承接(%)',
    '近20日涨跌(%)',
    '60日年化波动(%)',
    '60日跌停次数',
    bucket === 'SM' ? 'SM_DD_W因果评分' : 'NH新高因果评分',
  ];
  const lines = [header.join(',')];
  items.forEach((it, idx) => {
    lines.push(
      [
        idx + 1,
        it.code,
        it.name,
        it.board === 'MAIN' ? '主板' : it.board === 'CHINEXT' ? '创业板' : '科创板',
        it.discoveryTag,
        it.lastDate,
        it.price.toFixed(2),
        it.changePct.toFixed(2),
        it.todayAmtWan,
        it.amt20Wan,
        it.mktCapYi !== null ? it.mktCapYi.toFixed(1) : '',
        it.peTtm !== null ? it.peTtm.toFixed(1) : '',
        it.avgDdPct.toFixed(1),
        it.lowerWick20Pct.toFixed(1),
        it.ret20Pct.toFixed(1),
        it.annVol60Pct.toFixed(1),
        it.limitDown60,
        bucket === 'SM'
          ? it.smScore.toFixed(4)
          : it.nhScore !== null
            ? it.nhScore.toFixed(4)
            : '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  });
  return '\uFEFF' + lines.join('\n');
}

export interface LiveTwapOrderOptions {
  capitalRmb: number;
  targetStockBudgetPct: number; // e.g. 42 (%) for primary direct satellite or live satellite weight
  sleeve: 'SM' | 'NH';
  topN?: number; // default 7 for SM, 10 for NH
  maxGapPct?: number; // default 0.025 (+2.5% anti-chase limit price)
  commissionRate?: number; // default 0.0002
  slippageRate?: number; // default 0.0002
}

/**
 * Pure deterministic generator for executable T-day A-share TWAP buy orders (100-share lots).
 * Strictly uses T-1 screener snapshot prices and causal scores (SM equal-weight / NH inv-vol^0.75).
 * Orders schedule after 09:35-09:50 sell settlement into two equal continuous-auction TWAP slices:
 * 09:50-09:57 & 09:57-10:05, capped at T-1 close * (1 + maxGapPct) to block high-open chase risk.
 */
export function buildLiveTwapOrders(
  items: FullMarketScreenedStock[],
  opts: LiveTwapOrderOptions
): LiveTwapOrderRow[] {
  const capital = Number.isFinite(opts.capitalRmb) && opts.capitalRmb > 0 ? opts.capitalRmb : 1_000_000;
  const budgetPct = Math.max(0, Math.min(100, Number.isFinite(opts.targetStockBudgetPct) ? opts.targetStockBudgetPct : 42));
  const topN = Math.max(1, Math.min(15, Math.round(opts.topN ?? (opts.sleeve === 'SM' ? 7 : 10))));
  const maxGap = Number.isFinite(opts.maxGapPct) ? Math.max(0.005, Math.min(0.09, opts.maxGapPct!)) : 0.025;
  const comm = opts.commissionRate ?? 0.0002;
  const slip = opts.slippageRate ?? 0.0002;

  const eligible = items
    .filter((s) => s.antiDistressPass && s.price > 0 && (opts.sleeve === 'SM' || s.nhScore !== null))
    .slice(0, topN);
  if (eligible.length === 0 || budgetPct <= 0) return [];

  // SM uses equal-weight; NH uses causal 60d inverse-vol weighting (exp = 0.75)
  const rawW = eligible.map((s) => {
    if (opts.sleeve === 'NH') {
      const v = Math.max(15, Number.isFinite(s.annVol60Pct) ? s.annVol60Pct : 30) / 100;
      return Math.pow(v, -0.75);
    }
    return 1.0;
  });
  const rawSum = rawW.reduce((a, b) => a + b, 0) || 1;
  const r2 = (n: number) => Number(n.toFixed(2));

  return eligible.map((s, idx) => {
    const shareOfSleeve = rawW[idx] / rawSum;
    const targetWeightPct = budgetPct * shareOfSleeve;
    const allocRmb = (capital * targetWeightPct) / 100;
    const lotCost = s.price * 100;
    const totalLots = lotCost > 0 ? Math.floor(allocRmb / lotCost) : 0;
    const estShares = totalLots * 100;
    const slice1Lots = Math.ceil(totalLots / 2);
    const slice2Lots = Math.max(0, totalLots - slice1Lots);
    const estAmountRmb = estShares * s.price;
    const estFeeRmb = estAmountRmb * (comm + slip);
    const isSh = s.symbol.startsWith('sh') || s.code.startsWith('6');
    const brokerCode = `${s.code}.${isSh ? 'SH' : 'SZ'}`;
    const limFactor = s.board === 'MAIN' ? 1.1 : 1.2;

    return {
      rank: idx + 1,
      code: s.code,
      symbol: s.symbol,
      brokerCode,
      name: s.name,
      board: s.board,
      sleeve: opts.sleeve,
      sleeveRole:
        opts.sleeve === 'SM'
          ? '主引擎 SM_DD_W (15日锁持/等权)'
          : '补位引擎 NH突破 (55%反波动^0.75)',
      discoveryTag: s.discoveryTag,
      refClose: r2(s.price),
      maxChasePrice: r2(s.price * (1 + maxGap)),
      limitUpRef: r2(s.price * limFactor),
      targetWeightPct: r2(targetWeightPct),
      estShares,
      slice1Shares: slice1Lots * 100,
      slice2Shares: slice2Lots * 100,
      estAmountRmb: Math.round(estAmountRmb),
      estFeeRmb: Math.round(estFeeRmb),
      score: opts.sleeve === 'SM' ? s.smScore : (s.nhScore ?? 0),
      annVol60Pct: s.annVol60Pct,
      amt20Wan: s.amt20Wan,
      execWindow: 'TWAP 09:50–10:05 (先卖后买2笔)',
      note:
        estShares < 100
          ? '单票预算不足1手(100股)，跳过或提高总资金'
          : `开盘高开≤+${(maxGap * 100).toFixed(1)}%限价分批挂单，涨停/停牌跳过`,
    };
  });
}

export function buildLiveTwapOrdersCsv(
  orders: LiveTwapOrderRow[],
  scannedAt: string
): string {
  const header = [
    '生成时间',
    '序号',
    '券商代码',
    '名称',
    '板块',
    '引擎角色',
    '来源标记',
    '方向',
    '结算',
    '执行窗口',
    'T-1参考收盘(元)',
    '最高限价(+2.5%防追高)',
    '涨停参考价(元)',
    '目标权重(%)',
    '总股数(整手)',
    '第1笔09:50-09:57',
    '第2笔09:57-10:05',
    '预计金额(元)',
    '预计佣金滑点(元)',
    '20日均额(万)',
    '60日年化波动(%)',
    '因果评分',
    '风控备注',
  ];
  const lines = [header.join(',')];
  for (const o of orders) {
    lines.push(
      [
        scannedAt,
        o.rank,
        o.brokerCode,
        o.name,
        o.board === 'MAIN' ? '主板' : o.board === 'CHINEXT' ? '创业板' : '科创板',
        o.sleeveRole,
        o.discoveryTag,
        'BUY',
        'T+1',
        o.execWindow,
        o.refClose.toFixed(2),
        o.maxChasePrice.toFixed(2),
        o.limitUpRef.toFixed(2),
        o.targetWeightPct.toFixed(2),
        o.estShares,
        o.slice1Shares,
        o.slice2Shares,
        o.estAmountRmb,
        o.estFeeRmb,
        o.amt20Wan,
        o.annVol60Pct.toFixed(1),
        o.score.toFixed(4),
        o.note,
      ]
        .map(escapeCsvCell)
        .join(',')
    );
  }
  return '\uFEFF' + lines.join('\n');
}


async function fetchSinaHsAPage(page: number): Promise<RawMarketQuoteRow[]> {
  const url = `https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData?page=${page}&num=100&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=init`;
  const resp = await fetch(url, {
    headers: SINA_HEADERS,
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) return [];
  const text = (await resp.text()).trim();
  if (!text || text === 'null' || text === '[]') return [];
  const arr = JSON.parse(text);
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item: Record<string, unknown>): RawMarketQuoteRow | null => {
      const symbol = String(item.symbol ?? '').trim().toLowerCase();
      const code = String(item.code ?? symbol.replace(/^(sh|sz|bj)/, '')).trim();
      const name = String(item.name ?? '').trim();
      if (!symbol || !code || !name) return null;
      const toNum = (v: unknown) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : 0;
      };
      const toOpt = (v: unknown) => {
        const n = Number(v);
        return v !== null && v !== undefined && v !== '' && Number.isFinite(n) ? n : null;
      };
      return {
        symbol,
        code,
        name,
        trade: toNum(item.trade),
        changePercent: toNum(item.changepercent),
        volume: toNum(item.volume),
        amount: toNum(item.amount),
        per: toOpt(item.per),
        pb: toOpt(item.pb),
        mktcap: toOpt(item.mktcap),
        nmc: toOpt(item.nmc),
      };
    })
    .filter((x): x is RawMarketQuoteRow => x !== null);
}

async function fetchAllSinaHsASnapshot(forceRefresh = false): Promise<{
  rows: RawMarketQuoteRow[];
  fromCache: boolean;
}> {
  const now = Date.now();
  if (
    !forceRefresh &&
    cachedSnapshot &&
    cachedSnapshot.rows.length > 3000 &&
    now - cachedSnapshot.fetchedAtMs < SNAPSHOT_CACHE_TTL_MS
  ) {
    return { rows: cachedSnapshot.rows, fromCache: true };
  }

  const maxPages = 62;
  const concurrency = 6;
  const allRows: RawMarketQuoteRow[] = [];
  const seen = new Set<string>();
  let emptyStreak = 0;
  let nextPage = 1;

  async function worker() {
    while (true) {
      if (emptyStreak >= 3) return;
      const p = nextPage++;
      if (p > maxPages) return;
      try {
        const pageRows = await fetchSinaHsAPage(p);
        if (pageRows.length === 0) {
          emptyStreak++;
          continue;
        }
        emptyStreak = 0;
        for (const r of pageRows) {
          if (!seen.has(r.symbol)) {
            seen.add(r.symbol);
            allRows.push(r);
          }
        }
      } catch {
        // Non-fatal single page timeout; continue remaining pages
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (allRows.length < 500) {
    throw new Error('新浪财经全市场行情接口暂时限流或不可达，请稍后重试');
  }
  cachedSnapshot = { fetchedAtMs: now, rows: allRows };
  return { rows: allRows, fromCache: false };
}

export interface QfqFactorEntry {
  date: string;
  factor: number;
}

/**
 * Parse Sina `qfq.js` forward-adjustment payload.
 * Real Sina format:
 *   `var sh600519qfq={"total":33,"data":[{"d":"2026-06-26","f":"1.0000..."},{"d":"2025-12-19","f":"1.0236..."},...]}/*...*\/`
 * where `f` is a divisor (`qfq_price = raw_price / f`, `f = 1.0` after latest ex-dividend date).
 * Also supports legacy key-value object format `data:{"YYYY-MM-DD":"1.0236"}` as fallback.
 * Returns entries sorted descending by date (`newest -> oldest`), matching `realDataUpdater.ts`.
 */
export function parseQfqFactors(text: string): QfqFactorEntry[] {
  if (!text) return [];
  const out: QfqFactorEntry[] = [];

  // 1. Primary path: JSON payload after `=` (Sina's actual production array format)
  const eqIdx = text.indexOf('=');
  if (eqIdx !== -1) {
    const commentIdx = text.indexOf('/*', eqIdx);
    const jsonStr = (
      commentIdx > eqIdx ? text.slice(eqIdx + 1, commentIdx) : text.slice(eqIdx + 1)
    )
      .trim()
      .replace(/;+$/, '');
    try {
      const parsed = JSON.parse(jsonStr) as {
        data?: Array<{ d?: unknown; f?: unknown }> | Record<string, unknown>;
      };
      if (Array.isArray(parsed?.data)) {
        for (const item of parsed.data) {
          const d = String(item?.d ?? '').slice(0, 10);
          const f = Number(item?.f);
          if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(f) && f > 0) {
            out.push({ date: d, factor: f });
          }
        }
      } else if (parsed?.data && typeof parsed.data === 'object') {
        for (const [k, v] of Object.entries(parsed.data)) {
          const d = k.slice(0, 10);
          const f = Number(v);
          if (/^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(f) && f > 0) {
            out.push({ date: d, factor: f });
          }
        }
      }
    } catch {
      // Fall through to regex extractor for unquoted JS object literals
    }
  }

  // 2. Fallback path: regex extraction for `{ "d": "YYYY-MM-DD", "f": "1.02" }` or `data:{"YYYY-MM-DD":"1.02"}`
  if (out.length === 0) {
    const arrRe = /"d"\s*:\s*"(\d{4}-\d{2}-\d{2})"\s*,\s*"f"\s*:\s*"?([0-9.]+)"?/g;
    let hit: RegExpExecArray | null;
    while ((hit = arrRe.exec(text)) !== null) {
      const f = Number(hit[2]);
      if (Number.isFinite(f) && f > 0) out.push({ date: hit[1], factor: f });
    }
  }
  if (out.length === 0) {
    const m = text.match(/data\s*:\s*\{([\s\S]*?)\}/);
    if (m) {
      const objRe = /"(\d{4}-\d{2}-\d{2})"\s*:\s*"?([0-9.]+)"?/g;
      let hit: RegExpExecArray | null;
      while ((hit = objRe.exec(m[1])) !== null) {
        const f = Number(hit[2]);
        if (Number.isFinite(f) && f > 0) out.push({ date: hit[1], factor: f });
      }
    }
  }

  out.sort((a, b) => (b.date > a.date ? 1 : b.date < a.date ? -1 : 0));
  return out;
}

/**
 * Look up Sina `qfq.js` divisor for a given trading date (`factors` sorted descending).
 * `qfq_price = raw_price / getQfqDivisorForDate(factors, date)` — exact match with `fetchRealStockData.mjs` & `realDataUpdater.ts`.
 */
export function getQfqDivisorForDate(factors: QfqFactorEntry[], dateStr: string): number {
  for (const item of factors) {
    if (dateStr >= item.date) return item.factor > 0 ? item.factor : 1;
  }
  return 1;
}

async function fetchSinaStockDailyBarsQfq(symbol: string): Promise<ScreenerOhlcBar[]> {
  const kUrl = `https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/CN_MarketData.getKLineData?symbol=${symbol}&scale=240&ma=no&datalen=260`;
  const qUrl = `https://finance.sina.com.cn/realstock/company/${symbol}/qfq.js`;

  const [kResp, qText] = await Promise.all([
    fetch(kUrl, { headers: SINA_HEADERS, signal: AbortSignal.timeout(7000) }),
    fetch(qUrl, { headers: SINA_HEADERS, signal: AbortSignal.timeout(4500) })
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => ''),
  ]);
  if (!kResp.ok) return [];
  const raw = (await kResp.text()).trim();
  if (!raw || raw === 'null' || raw === '[]') return [];
  const arr = JSON.parse(raw);
  if (!Array.isArray(arr) || arr.length < 125) return [];

  const factors = qText ? parseQfqFactors(qText) : [];

  const bars: ScreenerOhlcBar[] = [];
  for (const row of arr as Array<Record<string, unknown>>) {
    const date = String(row.day ?? '').slice(0, 10);
    const o = Number(row.open);
    const h = Number(row.high);
    const l = Number(row.low);
    const c = Number(row.close);
    const vol = Number(row.volume);
    if (!date || !(o > 0 && h > 0 && l > 0 && c > 0)) continue;
    const divisor = getQfqDivisorForDate(factors, date);
    // Sina KLine volume is shares; unadjusted close * volume / 10000 gives 万元 turnover
    const amountWan = Number.isFinite(vol) && vol > 0 ? (vol * c) / 10000 : 0;
    bars.push({
      date,
      open: o / divisor,
      high: h / divisor,
      low: l / divisor,
      close: c / divisor,
      amountWan,
    });
  }
  return bars;
}

/**
 * Live full-market A-share T-1 dynamic screener (scans all ~5,200+ SH/SZ A-shares,
 * filters ST/delisting/suspended/low-price/illiquid/limit-up, pulls real 260d qfq K-lines
 * for top candidate buckets, scores exact causal SM_DD_W & NH formulas).
 */
export async function runFullMarketDynamicScreen(
  rawOptions: Partial<FullMarketScreenOptions> | undefined,
  local462Codes: Set<string>,
  forceRefreshSnapshot = false
): Promise<FullMarketScreenReport> {
  const t0 = Date.now();
  const options = normalizeScreenOptions(rawOptions);
  const { rows, fromCache } = await fetchAllSinaHsASnapshot(forceRefreshSnapshot);
  const { passed, funnel: snapFunnel } = filterFullMarketSnapshot(rows, options);

  // Bucket A: 55 quietest liquid stocks (SM_DD_W strongly favors lowest -log(amt20) above minAmtWan)
  const quietPool = [...passed]
    .sort((a, b) => a.amount - b.amount || a.symbol.localeCompare(b.symbol))
    .slice(0, 55);

  // Bucket B: 35 active mid/large-cap liquid trend candidates (for NH 120/240 breakout)
  const nhMinYuan = Math.max(options.minAmtWan, 8000) * 10000;
  const trendPool = passed
    .filter((r) => r.amount >= nhMinYuan && r.changePercent >= 0.5 && r.changePercent <= options.maxChangePct)
    .sort((a, b) => b.changePercent - a.changePercent || b.amount - a.amount)
    .slice(0, 35);

  const candidateMap = new Map<string, RawMarketQuoteRow>();
  for (const r of quietPool) candidateMap.set(r.symbol, r);
  for (const r of trendPool) candidateMap.set(r.symbol, r);
  const candidates = Array.from(candidateMap.values());

  const scoredAll: FullMarketScreenedStock[] = [];
  let idx = 0;
  const concurrency = 12;

  async function kWorker() {
    while (true) {
      const i = idx++;
      if (i >= candidates.length) return;
      const q = candidates[i];
      try {
        const bars = await fetchSinaStockDailyBarsQfq(q.symbol);
        if (bars.length < 125) continue;
        const inLocal =
          local462Codes.has(q.code) || local462Codes.has(q.symbol.toLowerCase());
        const item = scoreFullMarketCandidateBars(bars, q, options, inLocal);
        if (item) scoredAll.push(item);
      } catch {
        // Ignore single-stock fetch timeout gracefully
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => kWorker()));

  const healthy = scoredAll.filter((s) => s.antiDistressPass);
  const excludedAntiDistressKline = scoredAll.length - healthy.length;

  const smTop = [...healthy]
    .sort((a, b) => b.smScore - a.smScore || a.code.localeCompare(b.code))
    .slice(0, options.topK);

  const nhTop = healthy
    .filter((s) => s.nhScore !== null && s.amt20Wan >= Math.max(options.minAmtWan, 6000))
    .sort((a, b) => (b.nhScore ?? 0) - (a.nhScore ?? 0) || a.code.localeCompare(b.code))
    .slice(0, options.topK);

  const scannedAt = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date());

  return {
    scannedAt,
    snapshotCached: fromCache,
    elapsedMs: Date.now() - t0,
    dataSource: '新浪财经全市场沪深A股实时行情 (hs_a) + 260日前复权K线',
    options,
    funnel: {
      ...snapFunnel,
      klineAttemptedCount: candidates.length,
      klineScoredCount: scoredAll.length,
      excludedAntiDistressKline,
    },
    smTop,
    nhTop,
    newDiscoveryCountSm: smTop.filter((s) => !s.inLocal462).length,
    newDiscoveryCountNh: nhTop.filter((s) => !s.inLocal462).length,
  };
}
