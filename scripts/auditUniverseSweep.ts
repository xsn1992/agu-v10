import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { getRealMarketDataset, getRealStockDataset, RealStockDataset } from '../src/quant/marketData';
import { STRATEGY_V10_CONFIG } from '../src/quant/constants';
import {
  DEFAULT_V10_TUNING,
  evalCoreSimulationMetrics,
  V6TuningParams,
} from '../src/quant/backtestEngine';
import { EquityPoint } from '../src/quant/types';

type Mode = 'audit' | 'sweep' | 'merge';

interface SweepCandidate {
  id: string;
  group: 'baseline' | 'max20_plateau' | 'prune' | 'low_dd_single' | 'low_dd_combo';
  description: string;
  universeMode?: 'both' | 'base_only' | 'extra_only';
  tuning: Partial<V6TuningParams>;
}

interface SegmentStats {
  cagr: number;
  maxDd: number;
  days: number;
}

interface RunMetrics {
  cagr: number;
  maxDrawdown: number;
  annualVol: number;
  sharpe: number;
  calmar: number;
  isCagr: number;
  isMaxDd: number;
  oosCagr: number;
  oosMaxDd: number;
  y2026: number;
  y2026Dd: number;
  posYears: number;
  totalYears: number;
  yearly: string;
  elapsedSec: number;
}

interface CandidateResult {
  id: string;
  group: SweepCandidate['group'];
  description: string;
  tuning: Partial<V6TuningParams>;
  combined: RunMetrics | null;
  extra800: RunMetrics | null;
  base462: RunMetrics | null;
}

interface UniverseSummary {
  label: string;
  total: number;
  aliveLast: number;
  aliveDec26: number;
  pre2026End: number;
  pre2025End: number;
  stCount: number;
  pre2016: number;
  post2020: number;
  boards: Record<string, number>;
  ewCagr: number | null;
  ewMaxDd: number | null;
  ewMult: number | null;
  inactiveSamples: string[];
}

interface AuditMetaReport {
  generatedAt: string;
  dateStart: string;
  dateEnd: string;
  totalDates: number;
  dateMismatchCount: number;
  csi300Cagr: number;
  csi1000Cagr: number;
  universes: UniverseSummary[];
}

const OUT_DIR = path.resolve(process.cwd(), 'audit-results');
const BASE_SPLIT_COUNT = 462;

function getArg(name: string, fallback = ''): string {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

function sliceStockDataset(sds: RealStockDataset, start: number, end: number): RealStockDataset {
  const stocks = sds.stocks.slice(start, end).map((m, i) => ({ ...m, idx: i }));
  return {
    ...sds,
    stocks,
    adjCloseMat: sds.adjCloseMat.slice(start, end),
    openMat: sds.openMat.slice(start, end),
    highMat: sds.highMat.slice(start, end),
    lowMat: sds.lowMat.slice(start, end),
    amtWanMat: sds.amtWanMat.slice(start, end),
    retMat: sds.retMat.slice(start, end),
  };
}

function calcSegmentStats(series: EquityPoint[], tradingDaysPerYear: number): SegmentStats {
  if (series.length < 2) {
    return { cagr: 0, maxDd: 0, days: series.length };
  }
  const e0 = series[0].strategyNav;
  const e1 = series[series.length - 1].strategyNav;
  const yrs = (series.length - 1) / tradingDaysPerYear;
  const cagr = e0 > 0 && e1 > 0 && yrs > 0 ? Math.pow(e1 / e0, 1 / yrs) - 1 : 0;
  let peak = e0;
  let maxDd = 0;
  for (const pt of series) {
    const v = pt.strategyNav;
    if (v > peak) peak = v;
    if (peak > 0) {
      const dd = (peak - v) / peak;
      if (dd > maxDd) maxDd = dd;
    }
  }
  return { cagr, maxDd, days: series.length };
}

function computeEwStats(
  sds: RealStockDataset,
  startIdx: number,
  endIdx: number,
  evalStartBar: number,
  tradingDaysPerYear: number
): { ewCagr: number; ewMaxDd: number; ewMult: number } {
  const T = sds.dates.length;
  let eq = 1;
  let peak = 1;
  let maxDd = 0;
  let days = 0;
  for (let t = evalStartBar + 1; t < T; t++) {
    let sum = 0;
    let cnt = 0;
    for (let j = startIdx; j < endIdx; j++) {
      const meta = sds.stocks[j];
      if (t <= meta.firstBarIdx || t > meta.lastBarIdx) continue;
      if (sds.amtWanMat[j][t] <= 0) continue;
      const c0 = sds.adjCloseMat[j][t - 1];
      const c1 = sds.adjCloseMat[j][t];
      if (c0 > 0 && c1 > 0) {
        const r = c1 / c0 - 1;
        if (r > -0.5 && r < 1.0) {
          sum += r;
          cnt++;
        }
      }
    }
    if (cnt >= 10) {
      eq *= 1 + sum / cnt;
      if (eq > peak) peak = eq;
      const dd = (peak - eq) / peak;
      if (dd > maxDd) maxDd = dd;
      days++;
    }
  }
  const yrs = days / tradingDaysPerYear;
  return {
    ewCagr: yrs > 0 ? Math.pow(eq, 1 / yrs) - 1 : 0,
    ewMaxDd: maxDd,
    ewMult: eq,
  };
}

function buildSweepCandidates(): SweepCandidate[] {
  return [
    // 1. Reference baselines & survivorship control
    {
      id: 'v10_ref',
      group: 'baseline',
      description: 'V10 flagship (max20=1.0)',
      universeMode: 'both',
      tuning: {},
    },
    {
      id: 'v10_base462_only',
      group: 'baseline',
      description: 'V10 on BASE_462 winner pool only (survivorship control)',
      universeMode: 'base_only',
      tuning: {},
    },
    {
      id: 'v10_max20_0',
      group: 'max20_plateau',
      description: 'V10 without MAX(20) filter (max20=0.0)',
      universeMode: 'both',
      tuning: { satSmMax20W: 0.0 },
    },

    // 2. MAX(20) plateau verification on BOTH 1262 & EXTRA_800
    ...[0.5, 0.8, 1.2, 1.5, 2.0, 2.5].map((w) => ({
      id: `max20_${String(w).replace('.', 'p')}`,
      group: 'max20_plateau' as const,
      description: `satSmMax20W=${w}`,
      tuning: { satSmMax20W: w },
    })),

    // 3. Parameter pruning / anti-overfitting tests
    {
      id: 'prune_no_fast_drop',
      group: 'prune',
      description: 'Remove satFastCsi3dDrop panic guard',
      tuning: { satFastCsi3dDrop: 0.0 },
    },
    {
      id: 'prune_no_core_taper',
      group: 'prune',
      description: 'Remove satCoreDdTaper guard',
      tuning: { satCoreDdTaper: 0.0 },
    },
    {
      id: 'prune_no_both_guards',
      group: 'prune',
      description: 'Remove both fastDrop & coreDdTaper',
      tuning: { satFastCsi3dDrop: 0.0, satCoreDdTaper: 0.0 },
    },
    {
      id: 'prune_no_core_repl',
      group: 'prune',
      description: 'Disable satCoreStkRepl (0.0)',
      tuning: { satCoreStkRepl: 0.0 },
    },
    {
      id: 'prune_cont_lots',
      group: 'prune',
      description: 'Continuous weights check (strictLotExecMode=0)',
      tuning: { strictLotExecMode: 0 },
    },

    // 4. Single-lever <15% MaxDD risk-budgeting frontier
    ...[0.35, 0.45, 0.55, 0.65, 0.75].map((v) => ({
      id: `dir_share_${Math.round(v * 100)}`,
      group: 'low_dd_single' as const,
      description: `satDirectShare=${v}`,
      tuning: { satDirectShare: v },
    })),
    ...[0.25, 0.30, 0.35, 0.42, 0.50].map((v) => ({
      id: `vol_cap_${Math.round(v * 100)}`,
      group: 'low_dd_single' as const,
      description: `satVolCap=satDirVolCap=${v}`,
      tuning: { satVolCap: v, satDirVolCap: v },
    })),
    ...[0.50, 0.65, 0.80].map((v) => ({
      id: `bond_carve_${Math.round(v * 100)}`,
      group: 'low_dd_single' as const,
      description: `satBondCarve=satCarveEqCap=${v}`,
      tuning: { satBondCarve: v, satCarveEqCap: v },
    })),
    ...[0.35, 0.50, 0.65].map((v) => ({
      id: `core_taper_${Math.round(v * 100)}`,
      group: 'low_dd_single' as const,
      description: `satCoreDdTaper=${v}`,
      tuning: { satCoreDdTaper: v },
    })),
    ...[0.35, 0.50, 0.75].map((v) => ({
      id: `inv_vol_${Math.round(v * 100)}`,
      group: 'low_dd_single' as const,
      description: `satSmVolExp=${v} (60d inv-vol sizing)`,
      tuning: { satSmVolExp: v },
    })),
    ...[0.10, 0.12, 0.14].map((v) => ({
      id: `stk_cap_${Math.round(v * 100)}`,
      group: 'low_dd_single' as const,
      description: `satMaxStkWeight=stockSingleCap=${v}`,
      tuning: { satMaxStkWeight: v, stockSingleCap: v },
    })),
    ...[0.05, 0.065, 0.075].map((v) => ({
      id: `bond_only_dd_${Math.round(v * 1000)}`,
      group: 'low_dd_single' as const,
      description: `safeParkBondOnlyBelowDd=${v}`,
      tuning: { safeParkBondOnlyBelowDd: v },
    })),
    ...[8, 12, 15].map((h) => ({
      id: `sm_hold_${h}`,
      group: 'low_dd_single' as const,
      description: `satSmHold=${h}`,
      tuning: { satSmHold: h },
    })),
    ...[1500, 3000, 5000].map((amt) => ({
      id: `sm_amt_${amt}`,
      group: 'low_dd_single' as const,
      description: `satSmAmt=${amt}`,
      tuning: { satSmAmt: amt },
    })),

    // 5. Orthogonal multi-lever <15% MaxDD combos (unlevered, strictly causal)
    {
      id: 'combo_bal_65_v40',
      group: 'low_dd_combo',
      description: 'Balanced: dir=0.65, volCap=0.40, carve=0.80',
      tuning: { satDirectShare: 0.65, satVolCap: 0.40, satDirVolCap: 0.40, satBondCarve: 0.80, satCarveEqCap: 0.80 },
    },
    {
      id: 'combo_bal_55_v35',
      group: 'low_dd_combo',
      description: 'Defensive: dir=0.55, volCap=0.35, carve=0.70',
      tuning: { satDirectShare: 0.55, satVolCap: 0.35, satDirVolCap: 0.35, satBondCarve: 0.70, satCarveEqCap: 0.70 },
    },
    {
      id: 'combo_bal_45_v30',
      group: 'low_dd_combo',
      description: 'Conservative: dir=0.45, volCap=0.30, carve=0.60',
      tuning: { satDirectShare: 0.45, satVolCap: 0.30, satDirVolCap: 0.30, satBondCarve: 0.60, satCarveEqCap: 0.60 },
    },
    {
      id: 'combo_invvol_65_v40',
      group: 'low_dd_combo',
      description: 'InvVol Balanced: dir=0.65, volCap=0.40, invVol=0.50',
      tuning: { satDirectShare: 0.65, satVolCap: 0.40, satDirVolCap: 0.40, satSmVolExp: 0.50 },
    },
    {
      id: 'combo_invvol_75_v45_cap12',
      group: 'low_dd_combo',
      description: 'InvVol Capped: dir=0.75, volCap=0.45, invVol=0.50, cap=0.12',
      tuning: {
        satDirectShare: 0.75,
        satVolCap: 0.45,
        satDirVolCap: 0.45,
        satSmVolExp: 0.50,
        satMaxStkWeight: 0.12,
        stockSingleCap: 0.12,
      },
    },
    {
      id: 'combo_ddguard_tight',
      group: 'low_dd_combo',
      description: 'Tight DD Guard: taper=0.45, bondOnly=0.06, dir=0.65, volCap=0.38',
      tuning: {
        satCoreDdTaper: 0.45,
        safeParkBondOnlyBelowDd: 0.06,
        satDirectShare: 0.65,
        satVolCap: 0.38,
        satDirVolCap: 0.38,
      },
    },
    {
      id: 'combo_liq_3000_v40',
      group: 'low_dd_combo',
      description: 'Higher Liq + VolCap: amt=3000, volCap=0.40, dir=0.70, max20=1.0',
      tuning: { satSmAmt: 3000, satVolCap: 0.40, satDirVolCap: 0.40, satDirectShare: 0.70 },
    },
    {
      id: 'combo_max20_15_v40',
      group: 'low_dd_combo',
      description: 'Stronger Anti-Lottery: max20=1.5, volCap=0.40, dir=0.65',
      tuning: { satSmMax20W: 1.5, satVolCap: 0.40, satDirVolCap: 0.40, satDirectShare: 0.65 },
    },
    {
      id: 'combo_minimal_v10_v40',
      group: 'low_dd_combo',
      description: 'Minimalist V10: no fastDrop/taper, volCap=0.40, dir=0.65, max20=1.0',
      tuning: { satFastCsi3dDrop: 0.0, satCoreDdTaper: 0.0, satVolCap: 0.40, satDirVolCap: 0.40, satDirectShare: 0.65 },
    },
    {
      id: 'combo_offcore_low_v40',
      group: 'low_dd_combo',
      description: 'Defensive Off-Core: offCore=0.25, dir=0.65, volCap=0.40, bondOnly=0.065',
      tuning: { satDirectOffCore: 0.25, satDirectShare: 0.65, satVolCap: 0.40, satDirVolCap: 0.40, safeParkBondOnlyBelowDd: 0.065 },
    },
  ];
}

function runOne(
  sds: RealStockDataset,
  ds: ReturnType<typeof getRealMarketDataset>,
  useMinuteExec: boolean,
  override: Partial<V6TuningParams>
): RunMetrics {
  const t0 = Date.now();
  const cfg = { ...STRATEGY_V10_CONFIG, useMinuteExec };
  const tuning: V6TuningParams = { ...DEFAULT_V10_TUNING, ...override };
  const m = evalCoreSimulationMetrics(cfg, ds, sds, tuning);
  const isStats = calcSegmentStats(
    m.series.filter((p) => p.date <= '2020-12-31'),
    ds.tradingDaysPerYear
  );
  const oosStats = calcSegmentStats(
    m.series.filter((p) => p.date >= '2021-01-01'),
    ds.tradingDaysPerYear
  );
  const posYears = m.yearlyStats.filter((y) => y.strategyReturn > 0).length;
  const yearly = m.yearlyStats
    .map((y) => `${y.year.slice(2)}:${(y.strategyReturn * 100).toFixed(1)}%`)
    .join(' ');
  return {
    cagr: m.cagr,
    maxDrawdown: m.maxDrawdown,
    annualVol: m.annualVol,
    sharpe: m.sharpe,
    calmar: m.calmar,
    isCagr: isStats.cagr,
    isMaxDd: isStats.maxDd,
    oosCagr: oosStats.cagr,
    oosMaxDd: oosStats.maxDd,
    y2026: m.y2026,
    y2026Dd: m.y2026Dd,
    posYears,
    totalYears: m.yearlyStats.length,
    yearly,
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
  };
}

function pct(v: number | undefined | null): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  return `${(v * 100).toFixed(2)}%`;
}

function num(v: number | undefined | null): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '-';
  return v.toFixed(2);
}

function appendStepSummary(md: string) {
  const sumFile = process.env.GITHUB_STEP_SUMMARY;
  if (sumFile) {
    fs.appendFileSync(sumFile, md + '\n', 'utf8');
  }
}

async function runAuditMode() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const ds = getRealMarketDataset();
  const sds = getRealStockDataset();
  if (!sds) throw new Error('Missing stock dataset');

  const dates = ds.dates;
  const T = dates.length;
  const lastDate = dates[T - 1];
  const idxStart = dates.findIndex((d) => d >= '2015-07-06');
  const idx2016 = dates.findIndex((d) => d >= '2016-01-01');
  const idx2020 = dates.findIndex((d) => d >= '2020-01-01');
  const idx2025 = dates.findIndex((d) => d >= '2025-01-01');
  const idx2026 = dates.findIndex((d) => d >= '2026-01-01');
  const idxDec26 = dates.findIndex((d) => d >= '2026-12-01');

  const rawBase = JSON.parse(
    zlib
      .gunzipSync(fs.readFileSync(path.resolve(process.cwd(), 'src/quant/data/realStockDataDaily.json.gz')))
      .toString('utf8')
  ) as { dates: string[] };
  const dateMismatchCount = rawBase.dates.filter((d, i) => d !== dates[i]).length;

  function summarizeStocks(label: string, start: number, end: number): UniverseSummary {
    let aliveLast = 0;
    let aliveDec26 = 0;
    let pre2026End = 0;
    let pre2025End = 0;
    let stCount = 0;
    let pre2016 = 0;
    let post2020 = 0;
    const boards: Record<string, number> = {};
    const inactiveSamples: string[] = [];
    for (let j = start; j < end; j++) {
      const m = sds.stocks[j];
      if (m.lastBarIdx === T - 1) aliveLast++;
      if (m.lastBarIdx >= idxDec26) aliveDec26++;
      if (m.lastBarIdx < idx2026) pre2026End++;
      if (m.lastBarIdx < idx2025) pre2025End++;
      if (m.firstBarIdx <= idx2016) pre2016++;
      if (m.firstBarIdx >= idx2020) post2020++;
      if (/ST|\*/i.test(m.name)) stCount++;
      boards[m.board] = (boards[m.board] || 0) + 1;
      if (m.lastBarIdx < T - 1 && inactiveSamples.length < 8) {
        inactiveSamples.push(`${m.code}(${m.name}):${m.lastDate}`);
      }
    }
    const ew = computeEwStats(sds, start, end, idxStart, 242);
    return {
      label,
      total: end - start,
      aliveLast,
      aliveDec26,
      pre2026End,
      pre2025End,
      stCount,
      pre2016,
      post2020,
      boards,
      ewCagr: ew.ewCagr,
      ewMaxDd: ew.ewMaxDd,
      ewMult: ew.ewMult,
      inactiveSamples,
    };
  }

  let eAliveLast = 0;
  let eAliveDec26 = 0;
  let ePre2026 = 0;
  let ePre2025 = 0;
  let ePre2016 = 0;
  let ePost2020 = 0;
  const eInactive: string[] = [];
  for (const e of ds.etfs) {
    if (e.lastBarIdx === T - 1) eAliveLast++;
    if (e.lastBarIdx >= idxDec26) eAliveDec26++;
    if (e.lastBarIdx < idx2026) ePre2026++;
    if (e.lastBarIdx < idx2025) ePre2025++;
    if (e.firstBarIdx <= idx2016) ePre2016++;
    if (e.firstBarIdx >= idx2020) ePost2020++;
    if (e.lastBarIdx < T - 1 && eInactive.length < 8) {
      eInactive.push(`${e.code}(${e.name}):${e.lastDate}`);
    }
  }
  const etfSummary: UniverseSummary = {
    label: 'ETFS_927',
    total: ds.etfs.length,
    aliveLast: eAliveLast,
    aliveDec26: eAliveDec26,
    pre2026End: ePre2026,
    pre2025End: ePre2025,
    stCount: 0,
    pre2016: ePre2016,
    post2020: ePost2020,
    boards: { ETF: ds.etfs.length },
    ewCagr: null,
    ewMaxDd: null,
    ewMult: null,
    inactiveSamples: eInactive,
  };

  const yrs = (T - 1 - idxStart) / 242;
  const csi300Cagr = Math.pow(ds.csi300Close[T - 1] / ds.csi300Close[idxStart], 1 / yrs) - 1;
  const csi1000Cagr = Math.pow(ds.csi1000Close[T - 1] / ds.csi1000Close[idxStart], 1 / yrs) - 1;

  const report: AuditMetaReport = {
    generatedAt: new Date().toISOString(),
    dateStart: dates[idxStart],
    dateEnd: lastDate,
    totalDates: T,
    dateMismatchCount,
    csi300Cagr,
    csi1000Cagr,
    universes: [
      summarizeStocks('BASE_462', 0, Math.min(BASE_SPLIT_COUNT, sds.stocks.length)),
      summarizeStocks('EXTRA_800', BASE_SPLIT_COUNT, sds.stocks.length),
      summarizeStocks('COMBINED_1262', 0, sds.stocks.length),
      etfSummary,
    ],
  };

  fs.writeFileSync(path.join(OUT_DIR, 'audit-meta.json'), JSON.stringify(report, null, 2), 'utf8');

  const lines = [
    `## 样本池与幸存者偏差审计 (${report.dateStart} ~ ${report.dateEnd})`,
    `- 总交易日: \`${T}\` | 日期错位: \`${dateMismatchCount}\` | 沪深300 年化: **${pct(csi300Cagr)}** | 中证1000 年化: **${pct(csi1000Cagr)}**`,
    '',
    '| 池子 | 总数 | 最新活跃 | 2026前终止 | 2025前终止 | ST | 2020+新发 | 复权等权年化 | 等权最大回撤 | 倍数 |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...report.universes.map(
      (u) =>
        `| ${u.label} | ${u.total} | ${u.aliveLast} | ${u.pre2026End} | ${u.pre2025End} | ${u.stCount} | ${u.post2020} | ${pct(u.ewCagr)} | ${u.ewMaxDd !== null ? `-${pct(u.ewMaxDd)}` : '-'} | ${u.ewMult !== null ? `${u.ewMult.toFixed(2)}x` : '-'} |`
    ),
  ];
  const md = lines.join('\n');
  console.log(md);
  appendStepSummary(md);
}

async function runSweepMode() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const shard = Number(getArg('shard', '0'));
  const shards = Math.max(1, Number(getArg('shards', '1')));
  const useMinuteExec = getArg('minute', 'false') === 'true';
  const all = buildSweepCandidates();
  const mine = all.filter((_, i) => i % shards === shard);

  const ds = getRealMarketDataset();
  const sds = getRealStockDataset();
  if (!sds) throw new Error('Missing stock dataset');
  const baseSds = sliceStockDataset(sds, 0, Math.min(BASE_SPLIT_COUNT, sds.stocks.length));
  const extraSds = sliceStockDataset(sds, BASE_SPLIT_COUNT, sds.stocks.length);

  console.log(
    `[Shard ${shard}/${shards}] Running ${mine.length}/${all.length} candidates (useMinuteExec=${useMinuteExec})`
  );

  const results: CandidateResult[] = [];
  for (const cand of mine) {
    const mode = cand.universeMode ?? 'both';
    let combined: RunMetrics | null = null;
    let extra800: RunMetrics | null = null;
    let base462: RunMetrics | null = null;

    if (mode === 'both') {
      combined = runOne(sds, ds, useMinuteExec, cand.tuning);
      extra800 = runOne(extraSds, ds, useMinuteExec, cand.tuning);
    } else if (mode === 'base_only') {
      base462 = runOne(baseSds, ds, useMinuteExec, cand.tuning);
    } else {
      extra800 = runOne(extraSds, ds, useMinuteExec, cand.tuning);
    }

    const row: CandidateResult = {
      id: cand.id,
      group: cand.group,
      description: cand.description,
      tuning: cand.tuning,
      combined,
      extra800,
      base462,
    };
    results.push(row);

    const cTxt = combined
      ? `1262=${pct(combined.cagr)}/-${pct(combined.maxDrawdown)}/Sh${num(combined.sharpe)}/Cal${num(combined.calmar)}`
      : base462
        ? `BASE462=${pct(base462.cagr)}/-${pct(base462.maxDrawdown)}/Sh${num(base462.sharpe)}/Cal${num(base462.calmar)}`
        : '';
    const eTxt = extra800
      ? `EXTRA800=${pct(extra800.cagr)}/-${pct(extra800.maxDrawdown)}/Sh${num(extra800.sharpe)}/Cal${num(extra800.calmar)}`
      : '';
    console.log(`  [${cand.id}] ${cTxt} | ${eTxt}`);
  }

  fs.writeFileSync(
    path.join(OUT_DIR, `shard-${shard}.json`),
    JSON.stringify({ shard, shards, useMinuteExec, generatedAt: new Date().toISOString(), results }, null, 2),
    'utf8'
  );
}

async function sendDingTalkSummary(title: string, markdownText: string) {
  const webhook = (process.env.PUSH_DINGTALK_WEBHOOK || '').trim();
  if (!webhook) {
    console.log('DingTalk webhook not configured; skipping push.');
    return;
  }
  const keyword = (process.env.PUSH_DINGTALK_KEYWORD || 'V10').trim();
  const safeTitle = title.includes(keyword) ? title : `${keyword} ${title}`;
  const safeText = markdownText.includes(keyword) ? markdownText : `**${keyword}**\n\n${markdownText}`;
  const res = await fetch(webhook, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      msgtype: 'markdown',
      markdown: { title: safeTitle, text: safeText },
    }),
  });
  const body = (await res.json()) as { errcode?: number; errmsg?: string };
  if (!res.ok || (body.errcode !== undefined && body.errcode !== 0)) {
    throw new Error(`DingTalk push failed: errcode=${body.errcode} errmsg=${body.errmsg}`);
  }
  console.log('DingTalk sweep summary pushed.');
}

function buildRowMd(r: CandidateResult): string {
  const c = r.combined ?? r.base462;
  const e = r.extra800;
  return `| \`${r.id}\` | ${r.group} | ${pct(c?.cagr)} | ${c ? `-${pct(c.maxDrawdown)}` : '-'} | ${num(c?.sharpe)} | ${num(c?.calmar)} | ${pct(c?.y2026)} | ${pct(e?.cagr)} | ${e ? `-${pct(e.maxDrawdown)}` : '-'} | ${num(e?.sharpe)} | ${num(e?.calmar)} | ${pct(e?.y2026)} | ${pct(e?.oosCagr)} |`;
}

async function runMergeMode() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const files = fs
    .readdirSync(OUT_DIR)
    .filter((f) => /^shard-\d+\.json$/.test(f))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  const allResults: CandidateResult[] = [];
  let useMinuteExec = false;
  for (const f of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(OUT_DIR, f), 'utf8')) as {
      useMinuteExec?: boolean;
      results: CandidateResult[];
    };
    useMinuteExec = Boolean(parsed.useMinuteExec);
    allResults.push(...parsed.results);
  }

  let meta: AuditMetaReport | null = null;
  const metaPath = path.join(OUT_DIR, 'audit-meta.json');
  if (fs.existsSync(metaPath)) {
    meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as AuditMetaReport;
  }

  // CSV export
  const csvHeader = [
    'id',
    'group',
    'description',
    'c1262_cagr',
    'c1262_dd',
    'c1262_sharpe',
    'c1262_calmar',
    'c1262_is_cagr',
    'c1262_oos_cagr',
    'c1262_y26',
    'e800_cagr',
    'e800_dd',
    'e800_sharpe',
    'e800_calmar',
    'e800_is_cagr',
    'e800_oos_cagr',
    'e800_y26',
    'e800_pos_years',
    'b462_cagr',
    'b462_dd',
    'tuning_json',
  ].join(',');

  const csvRows = allResults.map((r) => {
    const c = r.combined;
    const e = r.extra800;
    const b = r.base462;
    const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const f4 = (n?: number | null) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(4) : '');
    return [
      esc(r.id),
      esc(r.group),
      esc(r.description),
      f4(c?.cagr),
      f4(c?.maxDrawdown),
      f4(c?.sharpe),
      f4(c?.calmar),
      f4(c?.isCagr),
      f4(c?.oosCagr),
      f4(c?.y2026),
      f4(e?.cagr),
      f4(e?.maxDrawdown),
      f4(e?.sharpe),
      f4(e?.calmar),
      f4(e?.isCagr),
      f4(e?.oosCagr),
      f4(e?.y2026),
      e ? `${e.posYears}/${e.totalYears}` : '',
      f4(b?.cagr),
      f4(b?.maxDrawdown),
      esc(JSON.stringify(r.tuning)),
    ].join(',');
  });

  fs.writeFileSync(path.join(OUT_DIR, 'sweep_results.csv'), [csvHeader, ...csvRows].join('\n'), 'utf8');
  fs.writeFileSync(
    path.join(OUT_DIR, 'sweep_results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), useMinuteExec, meta, results: allResults }, null, 2),
    'utf8'
  );

  const byExtraCalmar = [...allResults]
    .filter((r) => r.extra800)
    .sort((a, b) => (b.extra800?.calmar ?? -9) - (a.extra800?.calmar ?? -9));

  const lowDdExtra = byExtraCalmar.filter((r) => (r.extra800?.maxDrawdown ?? 1) <= 0.155);
  const lowDdCombined = [...allResults]
    .filter((r) => r.combined && r.combined.maxDrawdown <= 0.155)
    .sort((a, b) => (b.combined?.cagr ?? -9) - (a.combined?.cagr ?? -9));

  const tableHdr = [
    '| ID | 分组 | 1262年化 | 1262回撤 | Sh | Cal | 26年 | **E800年化** | **E800回撤** | **Sh** | **Cal** | **26年** | **OOS>=21** |',
    '| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  const refRow = allResults.find((r) => r.id === 'v10_ref');
  const b462Row = allResults.find((r) => r.id === 'v10_base462_only');
  const noMax20Row = allResults.find((r) => r.id === 'v10_max20_0');

  const mdLines = [
    `# AV10 去偏差审计与 <15% 回撤扫参报告`,
    `- 生成时间: \`${new Date().toISOString()}\``,
    `- 执行模式: \`${useMinuteExec ? '含真实分钟级分片 (TWAP)' : '纯日线开盘撮合 (快速)'}\``,
    `- 候选总数: \`${allResults.length}\` (来自 \`${files.length}\` 个分片)`,
    '',
    ...(meta
      ? [
          `## 1. 样本池与幸存者偏差 (${meta.dateStart} ~ ${meta.dateEnd})`,
          `- 沪深300 年化: **${pct(meta.csi300Cagr)}** | 中证1000 年化: **${pct(meta.csi1000Cagr)}** | 日期错位: \`${meta.dateMismatchCount}\``,
          '| 池子 | 总数 | 最新活跃 | 2026前终止 | 2025前终止 | ST | 复权等权年化 | 等权回撤 |',
          '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
          ...meta.universes.map(
            (u) =>
              `| ${u.label} | ${u.total} | ${u.aliveLast} | ${u.pre2026End} | ${u.pre2025End} | ${u.stCount} | ${pct(u.ewCagr)} | ${u.ewMaxDd !== null ? `-${pct(u.ewMaxDd)}` : '-'} |`
          ),
          '',
        ]
      : []),
    `## 2. 照妖镜对比（V10 在 1262 / BASE_462 / EXTRA_800 / 无MAX20）`,
    ...tableHdr,
    ...[refRow, b462Row, noMax20Row].filter((x): x is CandidateResult => Boolean(x)).map(buildRowMd),
    '',
    `## 3. EXTRA_800 盲测 Calmar Top 12`,
    ...tableHdr,
    ...byExtraCalmar.slice(0, 12).map(buildRowMd),
    '',
    `## 4. 低回撤前沿（EXTRA_800 回撤 <= 15.5%）`,
    ...(lowDdExtra.length > 0 ? [...tableHdr, ...lowDdExtra.slice(0, 12).map(buildRowMd)] : ['*无候选同时满足 EXTRA_800 最大回撤 <= 15.5%*']),
    '',
    `## 5. 低回撤前沿（1262 回撤 <= 15.5%）`,
    ...(lowDdCombined.length > 0
      ? [...tableHdr, ...lowDdCombined.slice(0, 12).map(buildRowMd)]
      : ['*无候选满足 1262 最大回撤 <= 15.5%*']),
    '',
    `## 6. 全部候选完整明细`,
    ...tableHdr,
    ...allResults.map(buildRowMd),
  ];

  const md = mdLines.join('\n');
  fs.writeFileSync(path.join(OUT_DIR, 'REPORT.md'), md, 'utf8');
  console.log(md);
  appendStepSummary(md);

  if (process.env.PUSH_DINGTALK_ENABLED === 'true') {
    const top5 = byExtraCalmar
      .slice(0, 5)
      .map(
        (r, i) =>
          `${i + 1}. \`${r.id}\`: E800 ${pct(r.extra800?.cagr)} / -${pct(r.extra800?.maxDrawdown)} / Cal ${num(r.extra800?.calmar)} (1262: ${pct(r.combined?.cagr)} / -${pct(r.combined?.maxDrawdown)})`
      )
      .join('\n');
    const summaryText = [
      `### V10 独立盲测与扫参完成（共 ${allResults.length} 组）`,
      refRow
        ? `- 基线 V10: 1262 **${pct(refRow.combined?.cagr)} / -${pct(refRow.combined?.maxDrawdown)}** | E800 **${pct(refRow.extra800?.cagr)} / -${pct(refRow.extra800?.maxDrawdown)}**`
        : '',
      b462Row ? `- BASE_462 对照: **${pct(b462Row.base462?.cagr)} / -${pct(b462Row.base462?.maxDrawdown)}**` : '',
      `- 低回撤(<=15.5%)命中: E800 \`${lowDdExtra.length}\` 组 / 1262 \`${lowDdCombined.length}\` 组`,
      '',
      '**EXTRA_800 Calmar Top 5:**',
      top5 || '- 暂无',
      '',
      '完整报告请打开 GitHub Actions 页面的 Summary 或下载 `av10-audit-report` Artifact 查看。',
    ]
      .filter(Boolean)
      .join('\n');
    await sendDingTalkSummary('V10 独立扫参报告已生成', summaryText);
  }
}

async function main() {
  const mode = getArg('mode', 'audit') as Mode;
  if (mode === 'audit') {
    await runAuditMode();
  } else if (mode === 'sweep') {
    await runSweepMode();
  } else if (mode === 'merge') {
    await runMergeMode();
  } else {
    throw new Error(`Unknown --mode=${mode}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
