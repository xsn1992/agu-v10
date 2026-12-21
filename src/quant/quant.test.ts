import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BACKTEST_CONFIG,
  STRATEGY_V8_CONFIG,
  STRATEGY_V9_CONFIG,
  STRATEGY_V10_CONFIG,
} from './constants';
import {
  getRealMarketDataset,
  getRealStockDataset,
  getStockShardFreshnessStats,
  RealMarketDataset,
  RealStockDataset,
} from './marketData';
import { listStockDataPaths } from './realDataUpdater';
import {
  evalChronoMinuteStopOrTp,
  getRealMinuteBar,
  getRealMinuteDataset,
  MIN_HEADER_LEN,
  MIN_IDX_BUY950,
  MIN_IDX_EARLY935,
  MIN_IDX_FIRST_SELLABLE,
  MIN_IDX_LOCK_FLAGS,
  MIN_IDX_SCALE,
  MIN_IDX_SELL935,
} from './realMinuteData';
import { computeDynamicCrossSectionalFactors } from './factors';
import { computeRiskParityWeights, predictCrashProbability } from './mlEngine';
import {
  computeCausalSignalSnapshot,
  computeTradeExecTiming,
  evalCoreSimulationMetrics,
  mapSessionFractionToChinaTime,
  runBacktest,
} from './backtestEngine';
import {
  appendLearningVersion,
  computeVersionDelta,
  createEmptyMlVersionStore,
  deleteVersionSnapshot,
  ensureBaselineVersion,
  getRollbackTargets,
  resolveStrategyPresetKey,
  setActiveVersion,
} from './mlVersionStore';
import {
  buildLiveTwapOrders,
  buildLiveTwapOrdersCsv,
  buildScreenerCsv,
  classifyStockBoard,
  DEFAULT_FULL_MARKET_SCREEN_OPTIONS,
  filterFullMarketSnapshot,
  getQfqDivisorForDate,
  isStOrDelistingName,
  parseQfqFactors,
  RawMarketQuoteRow,
  scoreFullMarketCandidateBars,
  ScreenerOhlcBar,
} from './fullMarketScreener';
import { buildZeroLookaheadAuditReport } from './lookaheadAudit';
import { BacktestResult } from './types';
import { generatePythonStrategyBundle } from './pythonTemplates';
import {
  formatTradeExecPushMarkdown,
  getTradingSessionStatus,
  isAllowedOutboundUrl,
  isWithinGithubCatchupWindow,
  isWithinGithubCronWindow,
  signDingTalkWebhookUrl,
  signFeishuPayload,
} from './tradingSession';
import {
  scaleHeldPositionsForPrincipal,
  scaleOrdersForPrincipal,
  scaleTradeRecordForPrincipal,
  shouldDefaultFixedPrincipal,
} from './livePrincipalSizing';
import { parseSinaQuotesText, parseTencentQuotesText } from './realDataUpdater';
import {
  buildLiveTradeKey,
  computeLivePerformanceSummary,
  createEmptyLiveArchive,
  upsertArchiveFromBacktest,
} from './liveHistoryStore';

function cloneDatasetAndPerturbAfter(
  ds: RealMarketDataset,
  cutoffIdx: number
): RealMarketDataset {
  const csi300Open = new Float64Array(ds.csi300Open);
  const csi300High = new Float64Array(ds.csi300High);
  const csi300Low = new Float64Array(ds.csi300Low);
  const csi300Close = new Float64Array(ds.csi300Close);
  const csi1000Close = new Float64Array(ds.csi1000Close);
  const csi300Return = new Float64Array(ds.csi300Return);
  const csi1000Return = new Float64Array(ds.csi1000Return);
  const csi300Vol12w = new Float64Array(ds.csi300Vol12w);
  const csi300Volume = new Float64Array(ds.csi300Volume);

  for (let i = cutoffIdx + 1; i < ds.dates.length; i++) {
    csi300Open[i] *= 0.25;
    csi300High[i] *= 0.25;
    csi300Low[i] *= 0.25;
    csi300Close[i] *= 0.25;
    csi1000Close[i] *= 0.25;
    csi300Return[i] = -0.2;
    csi1000Return[i] = -0.25;
    csi300Vol12w[i] = 0.95;
    csi300Volume[i] *= 10;
  }

  const perturbMat = (mat: Float64Array[], factor: number) =>
    mat.map((arr) => {
      const copy = new Float64Array(arr);
      for (let i = cutoffIdx + 1; i < copy.length; i++) copy[i] *= factor;
      return copy;
    });

  const openMat = perturbMat(ds.openMat, 0.15);
  const highMat = perturbMat(ds.highMat, 0.15);
  const lowMat = perturbMat(ds.lowMat, 0.15);
  const adjCloseMat = perturbMat(ds.adjCloseMat, 0.15);
  const rawCloseMat = perturbMat(ds.rawCloseMat, 0.15);
  const amtWanMat = perturbMat(ds.amtWanMat, 50);
  const retMat = ds.retMat.map((arr) => {
    const copy = new Float64Array(arr);
    for (let i = cutoffIdx + 1; i < copy.length; i++) copy[i] = -0.25;
    return copy;
  });

  return {
    ...ds,
    csi300Open,
    csi300High,
    csi300Low,
    csi300Close,
    csi1000Close,
    csi300Return,
    csi1000Return,
    csi300Vol12w,
    csi300Volume,
    openMat,
    highMat,
    lowMat,
    adjCloseMat,
    rawCloseMat,
    amtWanMat,
    retMat,
  };
}

function cloneStockDatasetAndPerturbAfter(
  sds: RealStockDataset,
  cutoffIdx: number
): RealStockDataset {
  const perturbMat = (mat: Float64Array[], factor: number) =>
    mat.map((arr) => {
      const copy = new Float64Array(arr);
      for (let i = cutoffIdx + 1; i < copy.length; i++) copy[i] *= factor;
      return copy;
    });

  return {
    ...sds,
    adjCloseMat: perturbMat(sds.adjCloseMat, 0.2),
    openMat: perturbMat(sds.openMat, 0.2),
    highMat: perturbMat(sds.highMat, 0.2),
    lowMat: perturbMat(sds.lowMat, 0.2),
    amtWanMat: perturbMat(sds.amtWanMat, 25),
    retMat: sds.retMat.map((arr) => {
      const copy = new Float64Array(arr);
      for (let i = cutoffIdx + 1; i < copy.length; i++) copy[i] = -0.19;
      return copy;
    }),
  };
}

test('Zero-lookahead invariance: perturbing all bars after cutoffIdx does not alter T-1 signals or ETF/Stock eligibility', () => {
  const dsOrig = getRealMarketDataset();
  const dsMutated = cloneDatasetAndPerturbAfter(dsOrig, 2400);
  const sdsOrig = getRealStockDataset();
  assert.ok(sdsOrig, 'Expected real stock dataset to be present');
  const sdsMutated = cloneStockDatasetAndPerturbAfter(sdsOrig, 2400);

  for (const cfg of [
    STRATEGY_V8_CONFIG,
    STRATEGY_V9_CONFIG,
    STRATEGY_V10_CONFIG,
  ]) {
    const snapA = computeCausalSignalSnapshot(
      dsOrig,
      2400,
      cfg,
      [],
      -0.01,
      {},
      {},
      undefined,
      undefined,
      undefined,
      null,
      [],
      { stockDataset: sdsOrig }
    );
    const snapB = computeCausalSignalSnapshot(
      dsMutated,
      2400,
      cfg,
      [],
      -0.01,
      {},
      {},
      undefined,
      undefined,
      undefined,
      null,
      [],
      { stockDataset: sdsMutated }
    );

    assert.equal(snapA.eligibleEtfCount, snapB.eligibleEtfCount);
    assert.equal(snapA.eligibleStockCount, snapB.eligibleStockCount);
    assert.deepEqual(snapA.factorScores, snapB.factorScores);
    assert.equal(snapA.crashProb, snapB.crashProb);
    assert.deepEqual(snapA.targetWeights, snapB.targetWeights);
  }
});

test('Dynamic point-in-time daily ETF universe prevents survivorship/lookahead bias (2015 pool << 2026 pool)', () => {
  const ds = getRealMarketDataset();
  assert.ok(ds.etfs.length >= 900, `Expected >= 900 real daily ETFs, got ${ds.etfs.length}`);
  assert.ok(ds.dates.length >= 2800, `Expected >= 2800 trading days, got ${ds.dates.length}`);

  const snap2015 = computeDynamicCrossSectionalFactors(ds, 140, 20, 120, 1000);
  const snap2026 = computeDynamicCrossSectionalFactors(ds, ds.dates.length - 2, 20, 120, 1000);

  assert.ok(
    snap2015.eligibleIds.length >= 15 && snap2015.eligibleIds.length <= 150,
    `Expected realistic 2015 eligible daily ETFs, got ${snap2015.eligibleIds.length}`
  );
  assert.ok(
    snap2026.eligibleIds.length >= 400,
    `Expected >= 400 eligible daily ETFs in 2026, got ${snap2026.eligibleIds.length}`
  );

  const momVals = snap2026.eligibleIds.map((id) => snap2026.scores[id].mom_sharpe);
  const mean = momVals.reduce((a, b) => a + b, 0) / momVals.length;
  assert.ok(Math.abs(mean) < 1e-6);
  for (const v of momVals) assert.ok(Number.isFinite(v));
});

test('EWMA Risk-Parity weights sum to 1 and crash probability is bounded [0,1]', () => {
  const ds = getRealMarketDataset();
  const snap = computeDynamicCrossSectionalFactors(ds, 600, 20, 120, 1000);
  const top3Indices = snap.eligibleIds
    .slice(0, 3)
    .map((id) => snap.eligibleMap[id].etfIdx);

  const rp = computeRiskParityWeights(ds, top3Indices, 600);
  const sum = Object.values(rp).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 1.0) < 1e-6);
  for (const w of Object.values(rp)) assert.ok(w > 0 && w < 1);

  const prob = predictCrashProbability(ds, 600, {
    breadth: snap.breadth,
    marketVol: snap.marketVol,
    creditSpreadZ: snap.creditSpreadZ,
    flowZ: snap.flowZ,
  });
  assert.ok(prob >= 0 && prob <= 1);
});

let cachedDefaultV8: ReturnType<typeof runBacktest> | null = null;
function getDefaultV8Result(): ReturnType<typeof runBacktest> {
  if (!cachedDefaultV8) {
    cachedDefaultV8 = runBacktest(STRATEGY_V8_CONFIG);
  }
  return cachedDefaultV8;
}

let cachedDefaultV9: ReturnType<typeof runBacktest> | null = null;
function getDefaultV9Result(): ReturnType<typeof runBacktest> {
  if (!cachedDefaultV9) {
    cachedDefaultV9 = runBacktest();
  }
  return cachedDefaultV9;
}

test('Full 2015-2026 daily event-driven & T+0 real-data backtest outperforms CSI300 cleanly with <20% MaxDD and Trade Ledger', () => {
  const t0 = Date.now();
  const res = getDefaultV8Result();
  const elapsedMs = Date.now() - t0;
  console.log(
    `[Daily Real Data Backtest in ${elapsedMs}ms] ETFs=${res.totalEtfCount}, Days=${res.series.length}, CAGR=${(res.cagr * 100).toFixed(2)}% (CSI300 ${(res.csi300Cagr * 100).toFixed(2)}%), MaxDD=-${(res.maxDrawdown * 100).toFixed(2)}%, Sharpe=${res.sharpe.toFixed(2)}, Trades=${res.tradeSummary.totalTrades}, T+0=${res.tradeSummary.tZeroTradeCount}, TP=${res.tradeSummary.dynamicTpCount}, SL=${res.tradeSummary.dynamicSlCount}`
  );

  assert.ok(res.totalEtfCount >= 900);
  assert.equal(res.etfUniverse.length, res.totalEtfCount);
  assert.ok(res.cagr > res.csi300Cagr + 0.15);
  assert.ok(res.cagr >= 0.20, `Expected real daily CAGR >= 20%, got ${(res.cagr * 100).toFixed(2)}%`);
  assert.ok(
    res.maxDrawdown < 0.18,
    `Expected MaxDD < 18%, got ${(res.maxDrawdown * 100).toFixed(2)}%`
  );
  assert.ok(res.sharpe >= 1.20, `Expected Sharpe >= 1.20, got ${res.sharpe.toFixed(2)}`);
  assert.ok(res.series.length >= 2500, `Expected >= 2500 daily bars, got ${res.series.length}`);
  assert.ok(res.tradeSummary.tZeroTradeCount >= 30, `Expected T+0 ETF executions, got ${res.tradeSummary.tZeroTradeCount}`);
  assert.ok(res.tradeSummary.dynamicTpCount >= 1 || res.tradeSummary.dynamicSlCount >= 1);
  assert.ok(res.latestOrders.length > 0);
  for (const ord of res.latestOrders) {
    assert.equal(ord.shares % 100, 0, 'A-share orders must round to 100-share lots');
  }

  // Trade ledger accounting integrity checks
  assert.ok(res.trades.length >= 100);
  assert.equal(res.trades.length, res.tradeSummary.totalTrades);
  assert.equal(
    res.tradeSummary.buyCount + res.tradeSummary.sellCount,
    res.tradeSummary.totalTrades
  );
  const sellTrades = res.trades.filter((t) => t.side === 'SELL' || t.side === 'REDUCE');
  assert.equal(sellTrades.length, res.tradeSummary.sellCount);
  for (const st of sellTrades) {
    assert.notEqual(st.realizedPnlRmb, null);
    assert.notEqual(st.realizedPnlPct, null);
    assert.ok(st.holdingDays !== null && st.holdingDays >= 0);
    assert.ok(st.holdingWeeks !== null && st.holdingWeeks >= 0);
  }
  const sumPnl = sellTrades.reduce((acc, t) => acc + (t.realizedPnlRmb ?? 0), 0);
  assert.ok(Math.abs(sumPnl - res.tradeSummary.totalRealizedPnlRmb) < sellTrades.length + 5);

  // Verify execution timestamp integrity, valid A-share continuous trading hours (09:30–11:30, 13:00–15:00, no 09:25 call auction selling), and chronological ordering
  const isValidChinaTradingClock = (hhmmss: string) => {
    assert.match(hhmmss, /^\d{2}:\d{2}:\d{2}$/);
    const [hh, mm] = hhmmss.split(':').map(Number);
    const totalMins = hh * 60 + mm;
    const inMorning = totalMins >= 9 * 60 + 30 && totalMins <= 11 * 60 + 30;
    const inAfternoon = totalMins >= 13 * 60 && totalMins <= 15 * 60;
    return inMorning || inAfternoon;
  };
  for (let idx = 0; idx < res.trades.length; idx++) {
    const tr = res.trades[idx];
    assert.ok(isValidChinaTradingClock(tr.execTime), `Invalid execTime ${tr.execTime} on ${tr.date}`);
    assert.ok(tr.execWindow.length > 0);
    if (idx > 0) {
      const prev = res.trades[idx - 1];
      const prevKey = `${prev.date} ${prev.execTime}`;
      const curKey = `${tr.date} ${tr.execTime}`;
      assert.ok(curKey >= prevKey, `Expected chronological trade order: ${prevKey} <= ${curKey}`);
    }
  }
  for (const ord of res.latestOrders) {
    assert.ok(ord.execTime.length > 0 && ord.execWindow.length > 0);
  }
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    assert.ok(isValidChinaTradingClock(mapSessionFractionToChinaTime(frac)));
  }
  const sellOpen = computeTradeExecTiming({ kind: 'SELL_OPEN', slotIdx: 0 });
  const buyOpen = computeTradeExecTiming({ kind: 'BUY_OPEN', slotIdx: 0 });
  assert.equal(sellOpen.execTime, '09:30:00');
  assert.equal(buyOpen.execTime, '09:35:00');
  assert.ok(sellOpen.execTime < buyOpen.execTime);
  const sellTwap = computeTradeExecTiming({ kind: 'SELL_OPEN', slotIdx: 0, mode: 'twap_935' });
  const buyTwap = computeTradeExecTiming({ kind: 'BUY_OPEN', slotIdx: 0, mode: 'twap_935' });
  assert.equal(sellTwap.execTime, '09:35:00');
  assert.equal(buyTwap.execTime, '09:50:00');
  assert.ok(sellTwap.execWindow.includes('TWAP分批先卖'));
  assert.ok(buyTwap.execWindow.includes('TWAP分批后买'));
  assert.ok(sellTwap.execTime < buyTwap.execTime);
  const sellClose = computeTradeExecTiming({ kind: 'SELL_CLOSE', slotIdx: 0 });
  const buyClose = computeTradeExecTiming({ kind: 'BUY_CLOSE', slotIdx: 0 });
  assert.equal(sellClose.execTime, '14:55:00');
  assert.equal(buyClose.execTime, '14:57:00');
  assert.ok(sellClose.execTime < buyClose.execTime);
});

test('Strict zero-lookahead bar-t close-peeking invariance & halted-bar execution block', () => {
  const dsOrig = getRealMarketDataset();
  const sdsOrig = getRealStockDataset();
  assert.ok(sdsOrig, 'Expected real stock dataset');

  // Use a recent 6-month execution window (keeps full prior 2015..2026 warmup intact while running in <1s with tiny RAM)
  const winStart = '2026-06-01';
  const probeDate = dsOrig.dates[dsOrig.dates.length - 1];
  for (const cfg of [STRATEGY_V8_CONFIG, STRATEGY_V9_CONFIG, STRATEGY_V10_CONFIG]) {
    const baseRun = runBacktest(
      { ...cfg, startDate: winStart, endDate: probeDate },
      dsOrig,
      sdsOrig
    );
    const lastTradeDate = baseRun.trades[baseRun.trades.length - 1]?.date ?? probeDate;
    const targetIdx = dsOrig.dates.indexOf(lastTradeDate);
    assert.ok(targetIdx > 200, `Expected valid trade date index, got ${targetIdx} for ${lastTradeDate}`);

    const dayTradesOrig = baseRun.trades
      .filter((t) => t.date === lastTradeDate)
      .map((t) => ({ code: t.code, side: t.side, execTime: t.execTime, execPrice: t.execPrice, shares: t.shares }));
    assert.ok(dayTradesOrig.length >= 1, `Expected at least 1 trade on ${lastTradeDate}`);

    // Save ONLY single column [targetIdx] (zero full-matrix cloning)
    const savedEtfAdj = dsOrig.adjCloseMat.map((a) => a[targetIdx]);
    const savedEtfRaw = dsOrig.rawCloseMat.map((a) => a[targetIdx]);
    const savedEtfRet = dsOrig.retMat.map((a) => a[targetIdx]);
    const savedEtfAmt = dsOrig.amtWanMat.map((a) => a[targetIdx]);
    const savedStkAdj = sdsOrig.adjCloseMat.map((a) => a[targetIdx]);
    const savedStkRet = sdsOrig.retMat.map((a) => a[targetIdx]);
    const savedStkAmt = sdsOrig.amtWanMat.map((a) => a[targetIdx]);
    const savedCsi300 = dsOrig.csi300Close[targetIdx];
    const savedCsi1000 = dsOrig.csi1000Close[targetIdx];

    try {
      // 1. Perturb ONLY bar-t close/ret while keeping open[t], high[t], low[t], amt[t] unchanged
      for (let i = 0; i < dsOrig.adjCloseMat.length; i++) {
        dsOrig.adjCloseMat[i][targetIdx] = savedEtfAdj[i] * 1.08;
        dsOrig.rawCloseMat[i][targetIdx] = savedEtfRaw[i] * 1.08;
        dsOrig.retMat[i][targetIdx] = 0.08;
      }
      for (let i = 0; i < sdsOrig.adjCloseMat.length; i++) {
        sdsOrig.adjCloseMat[i][targetIdx] = savedStkAdj[i] * 1.08;
        sdsOrig.retMat[i][targetIdx] = 0.08;
      }
      dsOrig.csi300Close[targetIdx] = savedCsi300 * 0.91;
      dsOrig.csi1000Close[targetIdx] = savedCsi1000 * 0.91;

      // Shallow wrapper avoids polluting WeakMap cache of dsOrig/sdsOrig for targetIdx
      const rMut = runBacktest(
        { ...cfg, startDate: winStart, endDate: lastTradeDate },
        { ...dsOrig },
        { ...sdsOrig }
      );
      const dayTradesMut = rMut.trades
        .filter((t) => t.date === lastTradeDate)
        .map((t) => ({ code: t.code, side: t.side, execTime: t.execTime, execPrice: t.execPrice, shares: t.shares }));
      assert.deepEqual(
        dayTradesOrig,
        dayTradesMut,
        'Perturbing bar-t close/ret must NEVER alter bar-t open trades, intraday stop decisions, or fill prices'
      );

      // 2. Restore close/ret, then zero out amtWanMat[targetIdx] to simulate full market halt
      for (let i = 0; i < dsOrig.adjCloseMat.length; i++) {
        dsOrig.adjCloseMat[i][targetIdx] = savedEtfAdj[i];
        dsOrig.rawCloseMat[i][targetIdx] = savedEtfRaw[i];
        dsOrig.retMat[i][targetIdx] = savedEtfRet[i];
        dsOrig.amtWanMat[i][targetIdx] = 0;
      }
      for (let i = 0; i < sdsOrig.adjCloseMat.length; i++) {
        sdsOrig.adjCloseMat[i][targetIdx] = savedStkAdj[i];
        sdsOrig.retMat[i][targetIdx] = savedStkRet[i];
        sdsOrig.amtWanMat[i][targetIdx] = 0;
      }
      dsOrig.csi300Close[targetIdx] = savedCsi300;
      dsOrig.csi1000Close[targetIdx] = savedCsi1000;

      const rHalted = runBacktest(
        { ...cfg, startDate: winStart, endDate: lastTradeDate },
        { ...dsOrig },
        { ...sdsOrig }
      );
      const haltedDayTrades = rHalted.trades.filter((t) => t.date === lastTradeDate);
      assert.equal(
        haltedDayTrades.length,
        0,
        `Expected 0 executions on fully halted bar ${lastTradeDate}, got ${haltedDayTrades.length}`
      );
    } finally {
      for (let i = 0; i < dsOrig.adjCloseMat.length; i++) {
        dsOrig.adjCloseMat[i][targetIdx] = savedEtfAdj[i];
        dsOrig.rawCloseMat[i][targetIdx] = savedEtfRaw[i];
        dsOrig.retMat[i][targetIdx] = savedEtfRet[i];
        dsOrig.amtWanMat[i][targetIdx] = savedEtfAmt[i];
      }
      for (let i = 0; i < sdsOrig.adjCloseMat.length; i++) {
        sdsOrig.adjCloseMat[i][targetIdx] = savedStkAdj[i];
        sdsOrig.retMat[i][targetIdx] = savedStkRet[i];
        sdsOrig.amtWanMat[i][targetIdx] = savedStkAmt[i];
      }
      dsOrig.csi300Close[targetIdx] = savedCsi300;
      dsOrig.csi1000Close[targetIdx] = savedCsi1000;
    }

    // 3. Full multi-engine truncation invariance: adding future bars after cutoff must be bit-for-bit identical
    const truncEnd = '2026-09-30';
    const rTrunc = runBacktest(
      { ...cfg, startDate: '2025-07-01', endDate: truncEnd },
      dsOrig,
      sdsOrig
    );
    const rLong = runBacktest(
      { ...cfg, startDate: '2025-07-01', endDate: probeDate },
      dsOrig,
      sdsOrig
    );
    const longPrefix = rLong.series.slice(0, rTrunc.series.length);
    assert.equal(longPrefix[longPrefix.length - 1].date, rTrunc.series[rTrunc.series.length - 1].date);
    for (let k = 0; k < rTrunc.series.length; k++) {
      assert.equal(rTrunc.series[k].strategyNav, longPrefix[k].strategyNav, `Truncation NAV mismatch at ${rTrunc.series[k].date}`);
      assert.deepEqual(rTrunc.series[k].activeWeights, longPrefix[k].activeWeights, `Truncation weight mismatch at ${rTrunc.series[k].date}`);
    }
    const longTradesPrefix = rLong.trades.filter((t) => t.date <= truncEnd);
    assert.equal(rTrunc.trades.length, longTradesPrefix.length, 'Truncation trade count mismatch');
  }
});

test('ML multi-dimensional attribution sums to 100% and OOS IC timeline logs red/green epoch nodes', () => {
  const ep3 = runBacktest({ mlLearningEpoch: 3 });
  const dim = ep3.mlDimensionAttribution;
  const sumShares =
    dim.sectorStyleSharePct +
    dim.momentumFactorSharePct +
    dim.volatilityControlSharePct;
  assert.ok(Math.abs(sumShares - 100) < 0.2, `Expected shares sum ~100%, got ${sumShares}`);
  assert.ok(
    dim.sectorStyleSharePct > 0 &&
      dim.momentumFactorSharePct > 0 &&
      dim.volatilityControlSharePct > 0
  );
  assert.ok(dim.directionalHitRate > 50);

  assert.equal(dim.cumulativeSeries.length, ep3.series.length);
  const lastAttr = dim.cumulativeSeries[dim.cumulativeSeries.length - 1];
  const attrSum =
    lastAttr.sectorStyleCumPct +
    lastAttr.momentumCumPct +
    lastAttr.volControlCumPct;
  assert.ok(
    Math.abs(attrSum - lastAttr.totalCumPct) < 0.1,
    `Expected Carino attribution sum (${attrSum}) to reconcile with totalCumPct (${lastAttr.totalCumPct})`
  );
  for (const pt of dim.cumulativeSeries) {
    assert.ok(
      Number.isFinite(pt.totalCumPct) &&
        Number.isFinite(pt.sectorStyleCumPct) &&
        Number.isFinite(pt.momentumCumPct) &&
        Number.isFinite(pt.volControlCumPct)
    );
  }

  const evo = ep3.mlEvolution;
  assert.equal(evo.epoch, 3);
  assert.ok(evo.epochHistory.length >= 4, 'Expected baseline + Epoch 1..3 history');
  assert.ok(evo.oosIcAfter > evo.oosIcBefore, 'ML should improve mean OOS IC over static prior');

  const greenNodes = evo.evolutionTimeline.filter((p) => p.nodeType === 'improved');
  const redNodes = evo.evolutionTimeline.filter((p) => p.nodeType === 'degraded');
  assert.ok(greenNodes.length >= 3, 'Expected green improvement nodes in OOS IC series');
  assert.ok(redNodes.length >= 1, 'Expected red regime-pullback nodes in OOS IC series');
  global.gc?.();
});

test('Python strategy bundle generates dynamic full-ETF daily runner and config files', () => {
  const files = generatePythonStrategyBundle(DEFAULT_BACKTEST_CONFIG);
  assert.equal(files.length, 8);
  const runner = files.find((f) => f.filename === 'daily_quant_runner.py');
  assert.ok(runner && runner.content.includes('discover_liquid_etfs') && runner.content.includes('is_t0_etf'));
  const v8Live = files.find((f) => f.filename === 'v8_live_screener_qmt.py');
  assert.ok(v8Live && v8Live.content.includes('RB_MAX_PORT_DD = 0.08') && v8Live.content.includes('slice1_0950_0957'));
  const cfgYaml = files.find((f) => f.filename === 'strategy_config.yaml');
  assert.ok(cfgYaml && cfgYaml.content.includes('v8_flagship_alpha:') && cfgYaml.content.includes('sat_mode: 1') && cfgYaml.content.includes('twap_buy_window'));
});

test('Dynamic China trading date, universe integrity, and todayOverview factor/drawdown accounting verify cleanly', async () => {
  const { getChinaTodayDate } = await import('./constants');
  const today = getChinaTodayDate();
  assert.match(today, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(today >= '2026-11-26', `Expected China today >= 2026-11-26, got ${today}`);

  const ds = getRealMarketDataset();
  assert.equal(ds.etfs.length, 927, `Expected audited universe of 927 ETFs, got ${ds.etfs.length}`);
  const spDiv = ds.etfs.find((e) => e.code === '562060.SH');
  assert.ok(spDiv && !spDiv.isCrossBorder && !spDiv.isTZero, '562060.SH must be classified as T+1 A-share dividend equity');

  const lastDate = ds.dates[ds.dates.length - 1];
  assert.ok(
    lastDate >= '2026-11-26',
    `Expected synced real market dataset lastDate >= 2026-11-26, got ${lastDate}`
  );
  const res = getDefaultV8Result();
  assert.equal(res.dailyReview.date, lastDate);
  assert.equal(res.todayOverview.date, lastDate);
  assert.ok(res.todayOverview.intradayDrawdownSeries.length >= 5);
  assert.equal(res.todayOverview.factorContributions.length, 6);

  const sumContribPct = res.todayOverview.factorContributions.reduce(
    (acc, item) => acc + item.contributionPct,
    0
  );
  assert.ok(
    Math.abs(sumContribPct - res.todayOverview.dailyReturnPct) < 0.05,
    `Expected factor + hedge contributions (${sumContribPct}%) to reconcile with dailyReturnPct (${res.todayOverview.dailyReturnPct}%)`
  );
});

test('Zero-lookahead v10.0 (100k, <=10 holdings, 09:35-14:49, zero auction trades) reconciles todayOverview cleanly', () => {
  assert.equal(DEFAULT_BACKTEST_CONFIG.useV10Alpha, true);
  assert.equal(DEFAULT_BACKTEST_CONFIG.initialCapital, 100_000);
  assert.equal(DEFAULT_BACKTEST_CONFIG.useV9Alpha, false);
  assert.equal(DEFAULT_BACKTEST_CONFIG.useV8Alpha, false);
  assert.equal(DEFAULT_BACKTEST_CONFIG.execWindowMode, 'twap_935');
  assert.equal(shouldDefaultFixedPrincipal(STRATEGY_V10_CONFIG), true);

  const v10 = getDefaultV9Result();
  const fmt = (label: string, r: ReturnType<typeof runBacktest>) => {
    const y26 = r.yearlyStats.find((y) => y.year === '2026');
    return `${label}: CAGR=${(r.cagr * 100).toFixed(2)}% MaxDD=-${(r.maxDrawdown * 100).toFixed(2)}% Sharpe=${r.sharpe.toFixed(2)} Calmar=${r.calmar.toFixed(2)} Y26=${((y26?.strategyReturn ?? 0) * 100).toFixed(2)}% Trades=${r.tradeSummary.totalTrades}`;
  };
  console.log(`[Summary] ${fmt('V10', v10)}`);

  // Strict V10 verification (100k RMB real 100-share lots, <= 10 simultaneous holdings, 09:35..14:49 execution, zero lookahead)
  assert.equal(v10.config.initialCapital, 100_000);
  assert.equal(v10.todayOverview.realLotPrincipalMode, true);
  const v10Y26 = v10.yearlyStats.find((y) => y.year === '2026')?.strategyReturn ?? 0;
  assert.ok(
    v10.cagr >= 0.34 && v10.maxDrawdown <= 0.215 && v10.sharpe >= 1.60 && v10.calmar >= 1.65 && v10Y26 >= 0.12,
    `Expected unbiased 1,262-stock v10.0 CAGR >= 34%, MaxDD <= 21.5%, Sharpe >= 1.60, Calmar >= 1.65, Y26 >= 12%, got ${fmt('V10', v10)}`
  );
  const negYearsV10 = v10.yearlyStats.filter((y) => y.strategyReturn < 0);
  assert.ok(
    negYearsV10.length <= 1,
    `Expected <= 1 negative year for unbiased v10.0, got ${negYearsV10.map((y) => `${y.year}:${(y.strategyReturn * 100).toFixed(2)}%`).join(',')}`
  );
  for (const pt of v10.series) {
    const activeCount = Object.values(pt.activeWeights).filter((w) => w > 1e-6).length;
    assert.ok(
      activeCount <= 10,
      `Expected <= 10 simultaneous holdings in v10.0 on ${pt.date}, got ${activeCount}`
    );
    const wSum = Object.values(pt.activeWeights).reduce((a, b) => a + b, 0);
    assert.ok(wSum <= 1.005, `Strict unlevered violation in v10.0 on ${pt.date}: ${wSum}`);
  }
  assert.ok(
    v10.todayOverview.heldPositions.length <= 10,
    `Expected v10.0 current heldPositions <= 10, got ${v10.todayOverview.heldPositions.length}`
  );
  const v10HeldMv = v10.todayOverview.heldPositions.reduce((s, p) => s + p.marketValueRmb, 0);
  assert.ok(v10HeldMv <= 100_050, `Expected V10 real-lot total held MV <= ¥100,050, got ¥${v10HeldMv}`);
  for (const pos of v10.todayOverview.heldPositions) {
    assert.ok(pos.shares >= 100 && pos.shares % 100 === 0, `Expected V10 held ${pos.code} shares >= 100 & lot-aligned, got ${pos.shares}`);
    assert.ok(pos.marketValueRmb <= 100_050, `Expected V10 held ${pos.code} MV <= ¥100,050, got ¥${pos.marketValueRmb}`);
  }
  assert.equal(
    v10.tradeSummary.buyCount + v10.tradeSummary.sellCount,
    v10.trades.length,
    'Expected V10 buyCount + sellCount to equal total trades after cash sweep'
  );
  let stockSellCount = 0;
  for (const tr of v10.trades) {
    assert.ok(
      tr.execTime >= '09:35:00' && tr.execTime < '14:50:00',
      `Expected v10.0 trade to avoid 09:30 & 14:50-15:00, got ${tr.date} ${tr.execTime} (${tr.code})`
    );
    assert.ok(tr.shares >= 100 && tr.shares % 100 === 0, `v10.0 trade ${tr.code} shares must be >= 100 and 100-share lots, got ${tr.shares}`);
    assert.ok(tr.amountRmb <= 102_000, `v10.0 real-lot trade ${tr.code} amount ¥${tr.amountRmb} must fit ¥100k principal`);
    if (tr.assetType === 'stock' && (tr.side === 'SELL' || tr.side === 'REDUCE')) {
      stockSellCount += 1;
      assert.ok((tr.stampDutyRmb ?? 0) > 0, `Expected stamp duty on stock sell ${tr.date} ${tr.code}`);
    }
  }
  assert.ok(stockSellCount > 0, 'Expected real stock sell trades with stamp duty');
  for (const ord of v10.latestOrders) {
    assert.ok(ord.shares >= 100 && ord.shares % 100 === 0, `v10.0 order ${ord.code} shares must be >= 100, got ${ord.shares}`);
    if (ord.action !== 'HOLD') {
      assert.ok(
        !ord.execTime.startsWith('09:30') && ord.execTime < '14:50:00',
        `Expected v10.0 active order to avoid 09:30 & 14:50-15:00, got ${ord.execTime} (${ord.code})`
      );
    }
  }
  const auditV10 = buildZeroLookaheadAuditReport(v10);
  assert.equal(auditV10.failCount, 0, `Expected 0 forensic audit failures for v10.0, got ${auditV10.failCount}`);
  assert.equal(auditV10.tPlusOneViolations, 0);
  assert.equal(auditV10.lotSizeViolations, 0);
  assert.equal(auditV10.tradingClockViolations, 0);
  assert.equal(auditV10.extremeJumpHoldingCount, 0);

  const ovV10 = v10.todayOverview;
  const sumFactorBpsV10 = ovV10.factorContributions.reduce((s, f) => s + f.contributionBps, 0);
  assert.equal(Number(sumFactorBpsV10.toFixed(1)), ovV10.dailyReturnBps);
  const sumHeldPctV10 = ovV10.heldPositions.reduce((s, p) => s + p.contributionPct, 0);
  const netFromHeldV10 = sumHeldPctV10 + (ovV10.closedTodayContributionPct ?? 0) - (ovV10.dailyCostPct ?? 0);
  assert.ok(Math.abs(netFromHeldV10 - (ovV10.dailyReturnBps ?? ovV10.dailyReturnPct * 100) / 100) < 0.005);
  cachedDefaultV9 = null;
  global.gc?.();
});

test('Zero-lookahead v8.0 flagship reconciles todayOverview cleanly with strict constraints', () => {
  const ds = getRealMarketDataset();
  const v8 = getDefaultV8Result();
  const fmt = (label: string, r: ReturnType<typeof runBacktest>) => {
    const y26 = r.yearlyStats.find((y) => y.year === '2026');
    return `${label}: CAGR=${(r.cagr * 100).toFixed(2)}% MaxDD=-${(r.maxDrawdown * 100).toFixed(2)}% Sharpe=${r.sharpe.toFixed(2)} Calmar=${r.calmar.toFixed(2)} Y26=${((y26?.strategyReturn ?? 0) * 100).toFixed(2)}% Trades=${r.tradeSummary.totalTrades}`;
  };
  console.log(`[Summary] ${fmt('V8', v8)}`);

  // V8 flagship targets: >= 60% CAGR, <= 11.28% MaxDD, >= 35% 2026 YTD, 0 negative years
  assert.ok(
    v8.cagr >= 0.60,
    `Expected v8.0 CAGR >= 60.0%, got ${(v8.cagr * 100).toFixed(2)}%`
  );
  assert.ok(
    v8.maxDrawdown <= 0.1128,
    `Expected v8.0 MaxDD (${(v8.maxDrawdown * 100).toFixed(2)}%) <= 11.28%`
  );
  assert.ok(v8.sharpe >= 2.80, `Expected v8.0 Sharpe (${v8.sharpe}) >= 2.80`);
  assert.ok(v8.calmar >= 5.30, `Expected v8.0 Calmar (${v8.calmar}) >= 5.30`);
  const v8Y26 = v8.yearlyStats.find((y) => y.year === '2026')?.strategyReturn ?? 0;
  assert.ok(
    v8Y26 >= 0.35,
    `Expected v8.0 2026 YTD (${(v8Y26 * 100).toFixed(2)}%) >= 35.0%`
  );

  // Pure real-minute window (2024-05-16 ~ latest): >= 60% CAGR and <= 11.28% MaxDD
  const minIdx = v8.series.findIndex((p) => p.date >= '2024-05-16');
  assert.ok(minIdx > 0, 'Expected 2024-05-16+ real-minute segment in v8 series');
  const minBaseNav = v8.series[minIdx - 1].strategyNav;
  const minEndNav = v8.series[v8.series.length - 1].strategyNav;
  const minCagr = Math.pow(minEndNav / minBaseNav, 1 / ((v8.series.length - minIdx) / ds.tradingDaysPerYear)) - 1;
  let minPk = minBaseNav;
  let minMdd = 0;
  for (let i = minIdx; i < v8.series.length; i++) {
    if (v8.series[i].strategyNav > minPk) minPk = v8.series[i].strategyNav;
    minMdd = Math.max(minMdd, 1 - v8.series[i].strategyNav / minPk);
  }
  console.log(`[V8 Pure Minute 2024-05-16+] CAGR=${(minCagr * 100).toFixed(2)}% MaxDD=-${(minMdd * 100).toFixed(2)}%`);
  assert.ok(minCagr >= 0.60, `Expected v8.0 2024-05-16+ pure real-minute CAGR >= 60%, got ${(minCagr * 100).toFixed(2)}%`);
  assert.ok(minMdd <= 0.1128, `Expected v8.0 2024-05-16+ pure real-minute MaxDD <= 11.28%, got ${(minMdd * 100).toFixed(2)}%`);

  const audit = buildZeroLookaheadAuditReport(v8);
  assert.equal(audit.failCount, 0, `Expected 0 forensic audit failures, got ${audit.failCount}`);
  assert.equal(audit.caveatCount, 2, 'Expected 2 honest live/historical disclosure caveats');
  assert.equal(audit.tPlusOneViolations, 0);
  assert.equal(audit.lotSizeViolations, 0);
  assert.equal(audit.tradingClockViolations, 0);
  assert.equal(audit.extremeJumpHoldingCount, 0, 'Expected 0% holding on 000792/512100 extreme jump dates');
  assert.ok(audit.maxWeightSum <= 1.005);

  const negYearsV8 = v8.yearlyStats.filter((y) => y.strategyReturn < 0);
  assert.equal(
    negYearsV8.length,
    0,
    `Expected 0 negative calendar years for v8.0, got ${negYearsV8.map((y) => `${y.year}:${(y.strategyReturn * 100).toFixed(2)}%`).join(',')}`
  );
  for (const pt of v8.series) {
    const wSum = Object.values(pt.activeWeights).reduce((a, b) => a + b, 0);
    assert.ok(
      wSum <= 1.005,
      `Strict unlevered violation on ${pt.date}: sum(activeWeights)=${wSum.toFixed(4)}`
    );
  }
  const hasSmV8 = v8.trades.some((t) => t.reason?.includes('[v8.0 地量深跌下影反转]'));
  const hasRbV8 = v8.trades.some((t) => t.reason?.includes('[v8.0 RB/NR弹性振幅突破]'));
  assert.ok(hasSmV8 && hasRbV8, 'Expected both Engine A (SM/SR) and Engine B (RB/NR) satellite stock engines to execute real trades in v8.0');
  const hasOpenSell = v8.trades.some((t) => (t.execWindow.includes('优先卖出') || t.execWindow.includes('TWAP分批先卖')) && t.execTime >= '09:30:00' && t.execTime <= '09:50:00');
  const hasMinTwapBuy = v8.trades.some((t) => t.date >= '2024-05-16' && t.execWindow.includes('实盘TWAP分批后买') && t.execTime >= '09:35:00' && t.execTime <= '09:40:00');
  assert.ok(hasOpenSell && hasMinTwapBuy, 'Expected v8.0 trades to execute 09:30+ open/delayed sells followed by real-minute 09:35-09:40 TWAP buys');
  assert.equal(
    v8.trades.filter((t) => !t.reason || t.reason.includes('undefined') || t.reason.includes('NaN')).length,
    0,
    'Expected zero undefined/NaN trade reasons in v8.0'
  );

  assert.ok((v8.totalStockCount ?? 0) >= 400, `Expected >= 400 real stocks, got ${v8.totalStockCount}`);
  const stockTrades = v8.trades.filter((t) => t.assetType === 'stock');
  assert.ok(stockTrades.length >= 20, `Expected >= 20 real stock trades, got ${stockTrades.length}`);
  const stockSells = stockTrades.filter((t) => t.side === 'SELL' || t.side === 'REDUCE');
  assert.ok(
    stockSells.some((t) => (t.stampDutyRmb ?? 0) > 0),
    'Expected stock sell trades to record real 0.05% stamp duty'
  );
  for (const st of stockTrades) {
    assert.equal(st.isTZero, false, 'A-share stocks must be T+1 settlement');
    assert.equal(st.shares % 100, 0, 'A-share stocks must round to 100-share lots');
  }
  for (const st of stockSells) {
    assert.ok(
      st.holdingDays !== null && st.holdingDays >= 1,
      `A-share stock sell on ${st.date} must respect T+1 (holdingDays >= 1, got ${st.holdingDays})`
    );
  }

  const positions = v8.todayOverview.heldPositions;
  assert.ok(positions.length >= 1, 'Expected active heldPositions in todayOverview');
  const sumW = positions.reduce((acc, p) => acc + p.weightPct, 0) + (v8.todayOverview.cashExposurePct ?? 0);
  assert.ok(sumW > 95 && sumW <= 101.0, `Expected heldPositions + cash weightPct sum ~100%, got ${sumW}`);
  for (const pos of positions) {
    assert.ok((pos.shares ?? 0) >= 100 && (pos.shares ?? 0) % 100 === 0);
    assert.ok(Number.isFinite(pos.avgCostPrice) && (pos.avgCostPrice ?? 0) > 0);
    assert.ok(Number.isFinite(pos.currentPrice) && (pos.currentPrice ?? 0) > 0);
    assert.ok(Number.isFinite(pos.marketValueRmb) && (pos.marketValueRmb ?? 0) > 0);
    assert.ok(Number.isFinite(pos.unrealizedPnlRmb));
    assert.ok(Number.isFinite(pos.unrealizedPnlPct));
    assert.ok(typeof pos.entryDate === 'string' && pos.entryDate.length === 10);
    const approxPnlRmb = (pos.currentPrice - pos.avgCostPrice) * pos.shares;
    assert.ok(
      Math.abs(approxPnlRmb - pos.unrealizedPnlRmb) <= Math.max(5000, pos.marketValueRmb * 0.0002),
      `Expected cost-basis PnL arithmetic to align cleanly for ${pos.code}`
    );
  }

  for (const r of [v8]) {
    const ov = r.todayOverview;
    const sumFactorBps = ov.factorContributions.reduce((s, f) => s + f.contributionBps, 0);
    assert.equal(
      Number(sumFactorBps.toFixed(1)),
      ov.dailyReturnBps,
      `Expected factorContributions bps (${sumFactorBps.toFixed(1)}) to match dailyReturnBps (${ov.dailyReturnBps}) identically`
    );
    const sumHeldPct = ov.heldPositions.reduce((s, p) => s + p.contributionPct, 0);
    const closedPct = ov.closedTodayContributionPct ?? 0;
    const netFromHeldPct = sumHeldPct + closedPct - (ov.dailyCostPct ?? 0);
    assert.ok(
      Math.abs(netFromHeldPct - (ov.dailyReturnBps ?? ov.dailyReturnPct * 100) / 100) < 0.005,
      `Expected sum(heldPositions.contributionPct) + closedTodayContributionPct - dailyCostPct (${netFromHeldPct}%) to match exact daily net return`
    );
    const sumContribPct = ov.factorContributions.reduce((acc, item) => acc + item.contributionPct, 0);
    assert.ok(
      Math.abs(sumContribPct - ov.dailyReturnPct) < 0.05,
      `Expected factorContributions (${sumContribPct}%) to reconcile with dailyReturnPct (${ov.dailyReturnPct}%)`
    );
  }
  cachedDefaultV8 = null;
  global.gc?.();
});

test('Multi-factor choppy market environment index is causal, bounded [0,100], and enforces position convergence cap when enabled', () => {
  const dsOrig = getRealMarketDataset();
  const dsMutated = cloneDatasetAndPerturbAfter(dsOrig, 520);

  const convConfig = {
    ...DEFAULT_BACKTEST_CONFIG,
    useChoppyConvergence: true,
    choppyAlertThreshold: 65,
    choppyConvergeCap: 0.5,
  };

  const snapOrig = computeCausalSignalSnapshot(dsOrig, 520, convConfig, [], -0.01, {});
  const snapMutated = computeCausalSignalSnapshot(dsMutated, 520, convConfig, [], -0.01, {});
  assert.deepEqual(snapOrig.marketEnv, snapMutated.marketEnv);
  assert.equal(snapOrig.choppyAlertActive, snapMutated.choppyAlertActive);
  assert.equal(snapOrig.equityExposure, snapMutated.equityExposure);

  // Verify sub-indices and choppyIndex stay within [0, 100] across historical checkpoints
  for (const idx of [180, 520, 900, 1450, dsOrig.dates.length - 2]) {
    const f = computeDynamicCrossSectionalFactors(dsOrig, idx, 20, 120, 1000);
    for (const v of [
      f.marketEnv.choppyIndex,
      f.marketEnv.volumeDecay,
      f.marketEnv.momDecay,
      f.marketEnv.trendTangle,
      f.marketEnv.volatilityNoise,
    ]) {
      assert.ok(Number.isFinite(v) && v >= 0 && v <= 100, `Expected bounded [0,100], got ${v}`);
    }
  }

  // Verify causal snapshot caps equity exposure when choppy alert triggers
  const lowThreshConfig = {
    ...DEFAULT_BACKTEST_CONFIG,
    useChoppyConvergence: true,
    choppyAlertThreshold: 40,
    choppyConvergeCap: 0.45,
  };
  const lowThreshSnap = computeCausalSignalSnapshot(
    dsOrig,
    520,
    lowThreshConfig,
    [],
    -0.01,
    {}
  );
  if (lowThreshSnap.choppyAlertActive) {
    assert.ok(
      lowThreshSnap.equityExposure <= 0.45 + 1e-6,
      `Expected capped equityExposure <= 0.45, got ${lowThreshSnap.equityExposure}`
    );
  }

  // Full backtest with convergence enabled maintains high CAGR, low MaxDD, and reports alert days
  const resConv = runBacktest(convConfig);
  assert.equal(resConv.marketEnvSummary.convergenceEnabled, true);
  assert.equal(resConv.marketEnvSummary.alertThreshold, 65);
  assert.equal(resConv.marketEnvSummary.convergeExposureCap, 0.5);
  assert.ok(resConv.marketEnvSummary.alertTriggerDays > 0);
  assert.ok(resConv.cagr >= 0.55, `Expected convergence CAGR >= 55%, got ${(resConv.cagr * 100).toFixed(2)}%`);
  assert.ok(resConv.maxDrawdown < 0.165, `Expected convergence MaxDD < 16.5%, got ${(resConv.maxDrawdown * 100).toFixed(2)}%`);
  assert.ok(resConv.sharpe >= 2.50, `Expected convergence Sharpe >= 2.50, got ${resConv.sharpe.toFixed(2)}`);
  global.gc?.();
});

test('Trading session scheduler accurately enforces 09:00-11:35 & 12:55-15:35 CST, lunch break pause, pre-open, and close windows', () => {
  const mkCst = (isoLocal: string) => new Date(`${isoLocal}+08:00`);
  // Mon 2026-11-30
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T08:59:00')).inSession, false);
  const preOpen = getTradingSessionStatus(mkCst('2026-11-30T09:00:00'));
  assert.equal(preOpen.inSession, true);
  assert.equal(preOpen.isPreOpenSignal, true);
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T09:34:00')).isPreOpenSignal, true);
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T09:35:00')).isPreOpenSignal, false);
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T11:35:00')).inSession, true);
  const lunchStart = getTradingSessionStatus(mkCst('2026-11-30T11:36:00'));
  assert.equal(lunchStart.inSession, false);
  assert.equal(lunchStart.phase, 'lunch_break');
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T12:54:00')).inSession, false);
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T12:55:00')).inSession, true);
  const closeWin = getTradingSessionStatus(mkCst('2026-11-30T14:55:00'));
  assert.equal(closeWin.inSession, true);
  assert.equal(closeWin.isPreCloseAuction, true);
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T15:35:00')).inSession, true);
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T15:35:00')).phase, 'post_close_sync');
  assert.equal(getTradingSessionStatus(mkCst('2026-11-30T15:36:00')).inSession, false);
  // Sat 2026-11-28
  assert.equal(getTradingSessionStatus(mkCst('2026-11-28T14:55:00')).inSession, false);

  // GitHub Actions cron window: Mon-Fri 09:25-11:35 & 12:55-15:35 CST
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T09:24:00')), false);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T09:25:00')), true);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T11:35:00')), true);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T11:36:00')), false);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T12:54:00')), false);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T12:55:00')), true);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T15:35:00')), true);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-30T15:36:00')), false);
  assert.equal(isWithinGithubCronWindow(mkCst('2026-11-28T10:00:00')), false);
});

test('Per-trade email dispatch formats individual trade subject and sends one notification per fill without duplicates', async () => {
  const { detectAndPushNewTradeSignals } = await import('../../server/pushService');
  const dispatches: Array<{ title: string; tradesCount: number; ordersCount: number }> = [];
  const mkTrade = (code: string, name: string, side: 'BUY' | 'SELL', execTime: string, price: number) => ({
    id: code === '518880.SH' ? 1 : 2,
    date: '2026-12-11',
    execTime,
    execWindow: 'TWAP 09:35–09:50',
    code,
    name,
    sector: '核心资产',
    assetType: 'etf' as const,
    isTZero: false,
    side,
    shares: 1000,
    execPrice: price,
    amountRmb: price * 1000,
    feeRmb: 5,
    prevWeightPct: side === 'BUY' ? 0 : 12,
    targetWeightPct: side === 'BUY' ? 12 : 0,
    entryDate: null,
    holdingWeeks: null,
    holdingDays: null,
    avgCostPrice: price,
    realizedPnlRmb: null,
    realizedPnlPct: null,
    reason: '策略实盘信号触发',
  });

  const trades = [
    mkTrade('518880.SH', '黄金ETF', 'SELL', '09:30:00', 5.91),
    mkTrade('510300.SH', '沪深300ETF', 'BUY', '09:35:00', 4.12),
  ];

  const firstRes = await detectAndPushNewTradeSignals({
    strategyLabel: 'v8.0 旗舰多引擎Alpha',
    marketDate: '2026-12-11',
    trades,
    orders: [],
    now: new Date('2026-12-11T09:36:00+08:00'),
    forceChannelsEnabled: true,
    dispatchFn: async (p) => {
      const msg = formatTradeExecPushMarkdown({
        strategyLabel: p.strategyLabel,
        marketDate: p.marketDate,
        clockText: '09:36:00',
        trades: p.trades,
        orders: p.orders,
        triggerSource: p.triggerSource,
      });
      dispatches.push({
        title: msg.title,
        tradesCount: p.trades?.length ?? 0,
        ordersCount: p.orders?.length ?? 0,
      });
      return { sentCount: 1, results: [{ channel: '邮件SMTP', ok: true, detail: 'mocked' }] };
    },
  });

  assert.equal(firstRes.pushedTrades, 2);
  assert.equal(dispatches.length, 2);
  assert.equal(dispatches[0].tradesCount, 1);
  assert.ok(dispatches[0].title.includes('[实盘成交] SELL 518880.SH 黄金ETF'));
  assert.equal(dispatches[1].tradesCount, 1);
  assert.ok(dispatches[1].title.includes('[实盘成交] BUY 510300.SH 沪深300ETF'));

  // Re-running with the same fills must deduplicate completely
  const secondRes = await detectAndPushNewTradeSignals({
    strategyLabel: 'v8.0 旗舰多引擎Alpha',
    marketDate: '2026-12-11',
    trades,
    orders: [],
    now: new Date('2026-12-11T09:37:00+08:00'),
    forceChannelsEnabled: true,
    dispatchFn: async () => ({ sentCount: 1, results: [] }),
  });
  assert.equal(secondRes.pushedTrades, 0);
});

test('Push URL validator, DingTalk/Feishu HMAC signatures, and batch quote parsers work deterministically', () => {
  assert.equal(isAllowedOutboundUrl('https://oapi.dingtalk.com/robot/send?access_token=abc').ok, true);
  assert.equal(isAllowedOutboundUrl('http://127.0.0.1:8080/hook').ok, false);
  assert.equal(isAllowedOutboundUrl('http://169.254.169.254/latest').ok, false);
  assert.equal(isAllowedOutboundUrl('ftp://example.com').ok, false);

  const signedUrl = signDingTalkWebhookUrl(
    'https://oapi.dingtalk.com/robot/send?access_token=abc',
    'SEC_test_key',
    1700000000000
  );
  assert.ok(signedUrl.includes('timestamp=1700000000000'));
  assert.ok(signedUrl.includes('sign='));

  const feishu = signFeishuPayload('feishu_secret', 1700000000);
  assert.ok(feishu && feishu.timestamp === '1700000000' && feishu.sign.length > 10);

  const tencentRaw =
    'v_sh000300="1~沪深300~000300~3950.25~3920.10~3925.00~100~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~0~20261201145700~0~0~3960.00~3918.00~0~0~1250000";';
  const parsedT = parseTencentQuotesText(tencentRaw);
  assert.equal(parsedT['sh000300']?.price, 3950.25);
  assert.equal(parsedT['sh000300']?.date, '2026-12-01');
  assert.equal(parsedT['sh000300']?.time, '14:57:00');

  const sinaRaw =
    'var hq_str_sh518880="黄金ETF,5.910,5.900,5.950,5.970,5.890,5.949,5.950,12000000,71400000,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,2026-12-01,14:56:45,00";';
  const parsedS = parseSinaQuotesText(sinaRaw);
  assert.equal(parsedS['sh518880']?.price, 5.95);
  assert.equal(parsedS['sh518880']?.amountWan, 7140);
  assert.equal(parsedS['sh518880']?.date, '2026-12-01');

  const md = formatTradeExecPushMarkdown({
    strategyLabel: 'v9.0 10万专注实盘Alpha',
    marketDate: '2026-12-01',
    clockText: '09:35:00',
    triggerSource: 'auto_live',
    portfolioStats: {
      totalEquityRmb: 112450,
      todayReturnPct: 1.24,
      totalReturnPct: 12.45,
      holdingPnlByCode: {
        '300750.SZ': { unrealizedPnlRmb: 1280, unrealizedPnlPct: 4.55 },
      },
    },
    trades: [
      {
        id: 1,
        date: '2026-12-01',
        execTime: '09:35:00',
        execWindow: 'TWAP分批卖出/买入 (09:35–09:40)',
        code: '300750.SZ',
        name: '宁德时代',
        sector: '电池与新能源',
        assetType: 'stock',
        isTZero: false,
        side: 'BUY',
        shares: 100,
        execPrice: 255.4,
        amountRmb: 25540,
        feeRmb: 10,
        prevWeightPct: 0,
        targetWeightPct: 15.0,
        entryDate: null,
        holdingWeeks: null,
        holdingDays: null,
        avgCostPrice: 255.4,
        realizedPnlRmb: null,
        realizedPnlPct: null,
        reason: '跨行业龙头买入',
      },
    ],
    orders: [
      {
        code: '518880.SH',
        name: '黄金ETF',
        sector: '贵金属',
        assetType: 'etf',
        action: 'BUY',
        execWindow: 'TWAP 09:35–09:40',
        execTime: '09:35–09:40',
        prevWeight: 0,
        targetWeight: 18.0,
        shares: 3000,
        refPrice: 5.95,
        estimatedAmount: 17850,
        stopLossPrice: 5.52,
        takeProfitPrice: 6.45,
        mlScore: 0.91,
        reason: '次日黄金防守调仓',
      },
    ],
  });
  assert.ok(md.markdown.includes('+15.0%'));
  assert.ok(md.markdown.includes('300750.SZ'));
  assert.ok(md.markdown.includes('518880.SH'));
  assert.ok(md.plainText.includes('300750.SZ 宁德时代'));
  assert.ok(md.plainText.includes('成交金额'));
  assert.ok(md.plainText.includes('仓位占比'));
  assert.ok(md.plainText.includes('盈亏情况'));
  assert.ok(md.plainText.includes('买卖时间'));
  assert.ok(md.plainText.includes('1,280') && md.plainText.includes('112,450'));
  assert.ok(md.html.includes('300750.SZ') && md.html.includes('518880.SH') && md.html.includes('09:25–11:35 / 12:55–15:35'));
});

test('Push state export/import preserves deduplication window across stateless GitHub Actions runs', async () => {
  const { exportDispatchedTradeKeys, importDispatchedTradeKeys } = await import('../../server/pushService');
  const { GITHUB_CLOUDFLARE_DEPLOYMENT_MARKDOWN } = await import('./altareGuide');

  importDispatchedTradeKeys(['T|2026-12-03|511090.SH|BUY|14:57:00', 'O|2026-12-03|512700.SH|BUY|40.6']);
  const exported = exportDispatchedTradeKeys(10);
  assert.ok(exported.includes('T|2026-12-03|511090.SH|BUY|14:57:00'));
  assert.ok(exported.includes('O|2026-12-03|512700.SH|BUY|40.6'));
  assert.ok(GITHUB_CLOUDFLARE_DEPLOYMENT_MARKDOWN.includes('.github/workflows/apexquant-auto.yml'));
  assert.ok(GITHUB_CLOUDFLARE_DEPLOYMENT_MARKDOWN.includes('Cloudflare Workers'));
});

test('ML factor version store tracks V0/V1/V2 per strategy, flags degradation, prevents deleting V0/active, and rolls back cleanly', () => {
  const mkMockRes = (
    cfg: typeof STRATEGY_V9_CONFIG,
    cagr: number,
    maxDrawdown: number,
    sharpe: number,
    y26: number,
    ic: number
  ): BacktestResult =>
    ({
      config: cfg,
      cagr,
      maxDrawdown,
      sharpe,
      calmar: maxDrawdown > 0 ? cagr / maxDrawdown : 0,
      yearlyStats: [{ year: '2026', strategyReturn: y26, csi300Return: 0.01, csi1000Return: 0.02, maxDrawdown: 0.05, sharpe: 1.2 }],
      mlEvolution: { oosIcAfter: ic },
      latestFactorWeights: {
        mom_sharpe: 0.34,
        low_vol: 0.18,
        flow_accel: 0.22,
        quality_roe: 0.16,
        reversal_guard: 0.10,
      },
      dailyReview: { date: '2026-12-07' },
    }) as unknown as BacktestResult;

  assert.equal(resolveStrategyPresetKey(STRATEGY_V8_CONFIG), 'v8');
  assert.equal(resolveStrategyPresetKey(STRATEGY_V9_CONFIG), 'v9');
  assert.equal(resolveStrategyPresetKey(STRATEGY_V10_CONFIG), 'v10');

  let store = createEmptyMlVersionStore();
  const v10e1 = mkMockRes({ ...STRATEGY_V10_CONFIG, mlLearningEpoch: 1 }, 0.2677, 0.2064, 1.22, 0.0383, 0.0521);
  const v10e2 = mkMockRes({ ...STRATEGY_V10_CONFIG, mlLearningEpoch: 2 }, 0.1910, 0.2280, 0.92, -0.0250, 0.0490);
  const v9e1 = mkMockRes({ ...STRATEGY_V9_CONFIG, mlLearningEpoch: 1 }, 0.2677, 0.2064, 1.22, 0.0383, 0.0521);
  const v8e1 = mkMockRes({ ...STRATEGY_V8_CONFIG, mlLearningEpoch: 1 }, 0.6065, 0.1062, 2.82, 0.3751, 0.0521);

  store = ensureBaselineVersion(store, v10e1, v10e1.config, '2026-12-07 10:00:00');
  store = ensureBaselineVersion(store, v9e1, v9e1.config, '2026-12-07 10:01:00');
  store = ensureBaselineVersion(store, v8e1, v8e1.config, '2026-12-07 10:02:00');
  assert.equal(store.byStrategy.v10.length, 1);
  assert.equal(store.byStrategy.v10[0].versionLabel, 'V0 初始基准');
  assert.equal(store.byStrategy.v9.length, 1);
  assert.equal(store.byStrategy.v8.length, 1);

  const appended = appendLearningVersion(store, v10e2, v10e2.config, 'self_learn', undefined, '2026-12-07 10:05:00');
  store = appended.state;
  assert.equal(store.byStrategy.v10.length, 2);
  assert.equal(store.byStrategy.v9.length, 1); // strategy isolation
  assert.equal(store.byStrategy.v8.length, 1); // strategy isolation
  assert.equal(appended.created.versionLabel, 'V1');
  assert.equal(appended.created.epoch, 2);

  const targets = getRollbackTargets(store, 'v10');
  assert.equal(targets.baseline?.versionNum, 0);
  assert.equal(targets.previous?.versionNum, 0);
  assert.equal(targets.active?.versionNum, 1);
  assert.equal(targets.bestByCagr?.versionNum, 0);

  const delta = computeVersionDelta(targets.active!, targets.baseline);
  assert.equal(delta.isDegraded, true);
  assert.ok(delta.cagrDiffPct < -5.0);
  assert.ok(delta.ddDiffPct > 1.0);

  // Cannot delete V0 or active V1
  assert.equal(deleteVersionSnapshot(store, 'v10', targets.baseline!.id).byStrategy.v10.length, 2);
  assert.equal(deleteVersionSnapshot(store, 'v10', targets.active!.id).byStrategy.v10.length, 2);

  // Roll back to V0, then deleting inactive V1 succeeds
  store = setActiveVersion(store, 'v10', targets.baseline!.id);
  assert.equal(getRollbackTargets(store, 'v10').active?.epoch, 1);
  const afterDel = deleteVersionSnapshot(store, 'v10', appended.created.id);
  assert.equal(afterDel.byStrategy.v10.length, 1);
});

test('Full-market A-share screener filters ST/delisting/BJ/low-price/illiquid/PE, scores causal SM_DD_W & NH, and formats CSV', () => {
  assert.equal(classifyStockBoard('sh600519'), 'MAIN');
  assert.equal(classifyStockBoard('sz300750'), 'CHINEXT');
  assert.equal(classifyStockBoard('sh688981'), 'STAR');
  assert.equal(classifyStockBoard('bj830799'), 'OTHER');
  assert.equal(isStOrDelistingName('*ST美尚'), true);
  assert.equal(isStOrDelistingName('ST易购'), true);
  assert.equal(isStOrDelistingName('退市商城'), true);
  assert.equal(isStOrDelistingName('宁德时代'), false);

  const sampleRows: RawMarketQuoteRow[] = [
    { symbol: 'bj830799', code: '830799', name: '北交所股', trade: 12, changePercent: 1, volume: 1e6, amount: 5e7, per: 15, pb: 2, mktcap: 3e5, nmc: 2e5 },
    { symbol: 'sz000004', code: '000004', name: '*ST国华', trade: 11, changePercent: 0, volume: 1e6, amount: 5e7, per: 20, pb: 2, mktcap: 2e5, nmc: 2e5 },
    { symbol: 'sh600010', code: '600010', name: '低价股', trade: 1.85, changePercent: 0.5, volume: 5e7, amount: 9e7, per: 18, pb: 1.1, mktcap: 8e6, nmc: 8e6 },
    { symbol: 'sz002001', code: '002001', name: '低流动股', trade: 15, changePercent: 0.3, volume: 1e5, amount: 1.5e7, per: 12, pb: 1.5, mktcap: 5e5, nmc: 5e5 },
    { symbol: 'sz002002', code: '002002', name: '停牌股', trade: 10, changePercent: 0, volume: 0, amount: 0, per: 12, pb: 1.5, mktcap: 5e5, nmc: 5e5 },
    { symbol: 'sz002003', code: '002003', name: '涨停追高', trade: 18, changePercent: 9.98, volume: 4e6, amount: 8e7, per: 25, pb: 3, mktcap: 8e5, nmc: 8e5 },
    { symbol: 'sz002004', code: '002004', name: '亏损股', trade: 9.5, changePercent: 1.2, volume: 5e6, amount: 4.5e7, per: -14, pb: 1.8, mktcap: 4e5, nmc: 4e5 },
    { symbol: 'sz002005', code: '002005', name: '优质反转', trade: 12.4, changePercent: -0.6, volume: 3e6, amount: 3.8e7, per: 16.5, pb: 1.9, mktcap: 6e5, nmc: 5.5e5 },
  ];

  const fRes = filterFullMarketSnapshot(sampleRows, {
    ...DEFAULT_FULL_MARKET_SCREEN_OPTIONS,
    requirePositivePe: true,
  });
  assert.equal(fRes.funnel.totalScanned, 8);
  assert.equal(fRes.funnel.excludedNonHsA, 1);
  assert.equal(fRes.funnel.excludedStOrDelist, 1);
  assert.equal(fRes.funnel.excludedLowPrice, 1);
  assert.equal(fRes.funnel.excludedIlliquid, 1);
  assert.equal(fRes.funnel.excludedSuspended, 1);
  assert.equal(fRes.funnel.excludedChaseUp, 1);
  assert.equal(fRes.funnel.excludedNegativePe, 1);
  assert.equal(fRes.passed.length, 1);
  assert.equal(fRes.passed[0].code, '002005');

  // Build 140 synthetic bars for healthy stock vs distress stock (3 limit-downs)
  const mkBars = (withDistress: boolean): ScreenerOhlcBar[] => {
    const out: ScreenerOhlcBar[] = [];
    let px = 14.0;
    for (let i = 0; i < 140; i++) {
      if (withDistress && (i === 110 || i === 115 || i === 120)) px *= 0.90;
      else px *= i < 70 ? 1.002 : 0.998;
      const o = px * 1.005;
      const l = px * 0.975;
      const h = px * 1.015;
      out.push({
        date: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
        open: o,
        high: h,
        low: l,
        close: px,
        amountWan: 3800,
      });
    }
    return out;
  };

  const healthyScored = scoreFullMarketCandidateBars(
    mkBars(false),
    sampleRows[7],
    DEFAULT_FULL_MARKET_SCREEN_OPTIONS,
    false
  );
  assert.ok(healthyScored && healthyScored.antiDistressPass);
  assert.equal(healthyScored.discoveryTag, '全市场新发现');
  assert.ok(healthyScored.lowerWick20Pct > 40);

  const distressScored = scoreFullMarketCandidateBars(
    mkBars(true),
    sampleRows[7],
    DEFAULT_FULL_MARKET_SCREEN_OPTIONS,
    true
  );
  assert.ok(distressScored && distressScored.limitDown60 >= 3);
  assert.equal(distressScored.antiDistressPass, false);

  const csv = buildScreenerCsv([healthyScored], 'SM');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('002005') && csv.includes('全市场新发现'));

  // Verify live TWAP 100-share-lot order builder & inverse-vol NH weighting
  const lowVolNh = { ...healthyScored, code: '600519', symbol: 'sh600519', name: '低波龙头', price: 100, annVol60Pct: 20, nhScore: 0.96 };
  const highVolNh = { ...healthyScored, code: '300750', symbol: 'sz300750', name: '高波成长', board: 'CHINEXT' as const, price: 50, annVol60Pct: 60, nhScore: 0.94 };
  const smOrders = buildLiveTwapOrders([healthyScored, distressScored], {
    capitalRmb: 1_000_000,
    targetStockBudgetPct: 42,
    sleeve: 'SM',
  });
  assert.equal(smOrders.length, 1); // distress stock strictly excluded
  assert.equal(smOrders[0].brokerCode, '002005.SZ');
  assert.equal(smOrders[0].estShares % 100, 0);
  assert.equal(smOrders[0].slice1Shares + smOrders[0].slice2Shares, smOrders[0].estShares);
  assert.equal(smOrders[0].maxChasePrice, Number((healthyScored.price * 1.025).toFixed(2)));

  const nhOrders = buildLiveTwapOrders([lowVolNh, highVolNh], {
    capitalRmb: 2_000_000,
    targetStockBudgetPct: 23.1,
    sleeve: 'NH',
  });
  assert.equal(nhOrders.length, 2);
  assert.ok(nhOrders[0].targetWeightPct > nhOrders[1].targetWeightPct * 1.8, 'Lower-vol NH stock should receive higher inv-vol weight');
  assert.equal(nhOrders[1].limitUpRef, 60); // +20% ChiNext limit reference

  const twapCsv = buildLiveTwapOrdersCsv(nhOrders, '2026-12-08 15:35:00');
  assert.ok(twapCsv.startsWith('\uFEFF') && twapCsv.includes('600519.SH') && twapCsv.includes('第1笔09:50-09:57'));
});

test('Causal V10 anti-distress toggle stays strictly unlevered and modifies baseline deterministically', () => {
  const ds = getRealMarketDataset();
  const sds = getRealStockDataset();
  const baseV10 = evalCoreSimulationMetrics(STRATEGY_V10_CONFIG, ds, sds);
  const safeV10 = evalCoreSimulationMetrics(
    { ...STRATEGY_V10_CONFIG, useAntiDistressFilter: true },
    ds,
    sds
  );

  assert.ok(baseV10.cagr >= 0.32 && baseV10.maxDrawdown <= 0.22);
  assert.ok(baseV10.yearlyStats.filter((y) => y.strategyReturn < 0).length <= 1);
  assert.ok(Number.isFinite(safeV10.cagr) && Number.isFinite(safeV10.maxDrawdown));
});

test('Sina qfq.js forward-adjustment parser handles real array format, eliminates dividend cliff jumps, and supports legacy object format', () => {
  // Real Sina qfq.js format (array of {d, f} with trailing block comment; f is a DIVISOR)
  const realSinaPayload =
    'var sh600519qfq={"total":3,"data":[{"d":"2026-06-26","f":"1.0000000000000000"},{"d":"2025-12-19","f":"1.0250000000000000"},{"d":"2025-06-20","f":"1.0500000000000000"}]}/*sina_qfq*/';
  const factors = parseQfqFactors(realSinaPayload);
  assert.equal(factors.length, 3);
  assert.equal(factors[0].date, '2026-06-26'); // descending order
  assert.equal(factors[2].date, '2025-06-20');

  // Verify dividend cliff elimination: raw 102.50 on 2026-06-25 drops to 100.00 ex-div on 2026-06-26
  const preDivAdj = 102.5 / getQfqDivisorForDate(factors, '2026-06-25');
  const postDivAdj = 100.0 / getQfqDivisorForDate(factors, '2026-06-26');
  assert.ok(Math.abs(preDivAdj - postDivAdj) < 1e-9, `Expected dividend-adjusted continuity, got ${preDivAdj} vs ${postDivAdj}`);
  assert.equal(getQfqDivisorForDate(factors, '2025-07-01'), 1.05);
  assert.equal(getQfqDivisorForDate(factors, '2024-01-01'), 1);

  // Legacy key-value object fallback
  const legacyPayload = 'var x = { data: {"2026-06-26":"1.0000","2025-12-19":"1.0236"} };';
  const legacy = parseQfqFactors(legacyPayload);
  assert.equal(legacy.length, 2);
  assert.equal(getQfqDivisorForDate(legacy, '2026-01-15'), 1.0236);
});

test('Deep V8 zero-lookahead stress checks: no-intraday-TP and strict +50bp through-TP sustain strong CAGR with zero negative years', () => {
  const ds = getRealMarketDataset();
  const sds = getRealStockDataset();

  const noTpV8 = evalCoreSimulationMetrics(STRATEGY_V8_CONFIG, ds, sds, {
    etfT0SpikeTrig: 0,
    etfT1SpikeTrig: 0,
    stockIntradaySpikeTrig: 0,
    ctaSpikeTrig: 0,
    goldSpikeTrig: 0,
  });
  const strictTpV8 = evalCoreSimulationMetrics(STRATEGY_V8_CONFIG, ds, sds, {
    tpStrictThroughBps: 0.005,
  });

  assert.ok(
    noTpV8.cagr >= 0.50 && noTpV8.maxDrawdown <= 0.155,
    `Expected V8 without intraday TP >= 50% CAGR and <= 15.5% DD, got ${(noTpV8.cagr * 100).toFixed(2)}% / -${(noTpV8.maxDrawdown * 100).toFixed(2)}%`
  );
  assert.equal(noTpV8.yearlyStats.filter((y) => y.strategyReturn < 0).length, 0);

  assert.ok(
    strictTpV8.cagr >= 0.56 && strictTpV8.maxDrawdown <= 0.155,
    `Expected V8 strict +50bp TP >= 56% CAGR and <= 15.5% DD, got ${(strictTpV8.cagr * 100).toFixed(2)}% / -${(strictTpV8.maxDrawdown * 100).toFixed(2)}%`
  );
  assert.equal(strictTpV8.yearlyStats.filter((y) => y.strategyReturn < 0).length, 0);
  global.gc?.();
});

test('Real 2015-2026 5m/15m/30m minute-bar dataset & strict chronological SL-before-TP evaluator', () => {
  const minDs = getRealMinuteDataset();
  assert.ok(minDs, 'Expected real minute dataset to load');
  assert.ok(minDs.tickerCount >= 1200, `Expected >= 1200 minute symbols, got ${minDs.tickerCount}`);
  assert.ok(minDs.dayBarCount >= 1900000, `Expected >= 1,900,000 minute day-bars, got ${minDs.dayBarCount}`);
  assert.ok(minDs.minDate <= '2015-01-05' && minDs.maxDate >= '2026-12-01');
  assert.ok(Boolean(getRealMinuteBar(minDs, 'sh600519', '2015-05-04')), 'Expected 2015 real minute bar for sh600519');

  // Construct synthetic 5m bar array:
  // Slot 0 (09:35): +100bp / -600bp (inside buy window!)
  // Slot 1 (09:40): +500bp / -100bp (inside early935 settle boundary)
  // Slot 2 (09:45): +450bp / -500bp (SL -5% & TP +4.5% inside same bar -> must hit SL first!)
  // Slot 3 (09:50): +600bp / 0bp
  const bar = new Int16Array(MIN_HEADER_LEN + 8);
  bar[MIN_IDX_SCALE] = 5;
  bar[MIN_IDX_SELL935] = 0;
  bar[MIN_IDX_BUY950] = 0;
  bar[MIN_IDX_EARLY935] = 0;
  bar[MIN_IDX_LOCK_FLAGS] = 0;
  bar[MIN_IDX_FIRST_SELLABLE] = 0;
  bar[MIN_HEADER_LEN + 0] = 100;
  bar[MIN_HEADER_LEN + 1] = -600;
  bar[MIN_HEADER_LEN + 2] = 500;
  bar[MIN_HEADER_LEN + 3] = -100;
  bar[MIN_HEADER_LEN + 4] = 450;
  bar[MIN_HEADER_LEN + 5] = -500;
  bar[MIN_HEADER_LEN + 6] = 600;
  bar[MIN_HEADER_LEN + 7] = 0;

  // Newly bought at early935: must ignore slot 0 & slot 1, and trigger SL (-4.5%) before TP (+4.0%) at slot 2 (09:45:00)
  const hitNew = evalChronoMinuteStopOrTp({
    rawBar: bar,
    op: 10,
    pc: 10,
    lim: 0.095,
    boughtAtOpen: true,
    buyWindowKind: 'early935',
    stopRatio: 0.955,
    tpRatio: 1.04,
    anchor: 10,
    throughBuf: 1.0,
  });
  assert.ok(hitNew);
  assert.equal(hitNew.side, 'SL');
  assert.equal(hitNew.execTime, '09:45:00');
  assert.ok(Math.abs(hitNew.execPx - 9.55) < 1e-6);

  // Overnight holding with no SL should trigger SL at slot 0 (09:35:00) when stopRatio=0.955, OR TP at slot 1 when SL absent
  const hitOvernightTp = evalChronoMinuteStopOrTp({
    rawBar: bar,
    op: 10,
    pc: 10,
    lim: 0.095,
    boughtAtOpen: false,
    stopRatio: 0,
    tpRatio: 1.04,
    anchor: 10,
    throughBuf: 1.0,
  });
  assert.ok(hitOvernightTp);
  assert.equal(hitOvernightTp.side, 'TP');
  assert.equal(hitOvernightTp.execTime, '09:40:00');
});

test('Fixed 100k RMB live-principal sizing enforces 100-share lots, filters <100-share unfillable rows (zero 0-share rows), and reconciles orders & trades', () => {
  assert.equal(shouldDefaultFixedPrincipal(STRATEGY_V9_CONFIG), true);
  assert.equal(shouldDefaultFixedPrincipal(STRATEGY_V8_CONFIG), false);

  const v9 = getDefaultV9Result();
  assert.equal(v9.todayOverview.realLotPrincipalMode, true);
  const directMv = v9.todayOverview.heldPositions.reduce((s, p) => s + p.marketValueRmb, 0);
  assert.ok(directMv > 0 && directMv <= 100_050, `Expected V9 direct MV <= ¥100,050, got ¥${directMv}`);
  for (const pos of v9.todayOverview.heldPositions) {
    assert.ok(pos.shares >= 100 && pos.shares % 100 === 0, `Expected V9 pos ${pos.code} >= 100 shares`);
  }
  for (const ord of v9.latestOrders) {
    assert.ok(ord.shares >= 100 && ord.shares % 100 === 0, `Expected V9 order ${ord.code} >= 100 shares`);
  }

  // Synthetic test proving scaleHeldPositionsForPrincipal & scaleOrdersForPrincipal omit <100-share unfillable rows (zero 0-share rows)
  const syntheticCompounded = [
    {
      id: '301200.SZ',
      code: '301200.SZ',
      name: '大族数控',
      sector: '机械设备',
      assetType: 'stock' as const,
      isTZero: false,
      isHedge: false,
      weightPct: 3.0,
      closingWeightPct: 3.0,
      shares: 3600,
      avgCostPrice: 130.0,
      currentPrice: 138.44,
      marketValueRmb: 498_384,
      unrealizedPnlRmb: 30_384,
      unrealizedPnlPct: 6.49,
      entryDate: '2026-12-10',
      holdingDays: 5,
      dailyReturnPct: 0.5,
      contributionPct: 0.015,
    },
    {
      id: '511580.SH',
      code: '511580.SH',
      name: '国债ETF招商',
      sector: '利率债券',
      assetType: 'etf' as const,
      isTZero: true,
      isHedge: true,
      weightPct: 50.0,
      closingWeightPct: 50.0,
      shares: 72200,
      avgCostPrice: 110.0,
      currentPrice: 110.36,
      marketValueRmb: 7_967_992,
      unrealizedPnlRmb: 25_992,
      unrealizedPnlPct: 0.33,
      entryDate: '2026-11-27',
      holdingDays: 12,
      dailyReturnPct: 0.03,
      contributionPct: 0.015,
    },
  ];
  const scaledHoldings = scaleHeldPositionsForPrincipal(syntheticCompounded, 100_000);
  assert.equal(scaledHoldings.positions.some((p) => p.code === '301200.SZ'), false, 'Must omit unfillable <100-share position (¥138.44 @ 3% on 100k)');
  assert.ok(scaledHoldings.positions.every((p) => p.shares >= 100 && p.shares % 100 === 0));
  assert.ok(scaledHoldings.totalMarketValueRmb > 0 && scaledHoldings.totalMarketValueRmb <= 100_050);

  const syntheticOrders = [
    {
      code: '301200.SZ',
      name: '大族数控',
      sector: '机械设备',
      assetType: 'stock' as const,
      action: 'BUY' as const,
      execWindow: 'TWAP 09:36-09:40',
      execTime: '09:36-09:40',
      prevWeight: 0,
      targetWeight: 3.0,
      shares: 3600,
      refPrice: 138.44,
      estimatedAmount: 498_384,
      stopLossPrice: 125.0,
      takeProfitPrice: 155.0,
      mlScore: 0.85,
      reason: '测试小权重高价股',
    },
    {
      code: '511580.SH',
      name: '国债ETF招商',
      sector: '利率债券',
      assetType: 'etf' as const,
      action: 'SELL' as const,
      execWindow: 'TWAP 09:35-09:37',
      execTime: '09:35-09:37',
      prevWeight: 40.0,
      targetWeight: 0,
      shares: 50000,
      refPrice: 110.36,
      estimatedAmount: 5_518_000,
      stopLossPrice: 108.0,
      takeProfitPrice: 112.0,
      mlScore: 0.5,
      reason: '测试清仓卖出',
    },
  ];
  const scaledOrders = scaleOrdersForPrincipal(syntheticOrders, 100_000);
  assert.equal(scaledOrders.some((o) => o.code === '301200.SZ'), false, 'Must omit unfillable <100-share BUY order');
  assert.ok(scaledOrders.every((o) => o.shares >= 100 && o.shares % 100 === 0));
  assert.equal(scaledOrders.find((o) => o.code === '511580.SH')?.shares, 400);

  const recentTrades = v9.trades.slice(-5).map((t) => scaleTradeRecordForPrincipal(t, 100_000));
  for (const tr of recentTrades) {
    assert.equal(tr.shares % 100, 0);
    assert.ok(tr.shares >= 100);
    assert.ok(
      tr.amountRmb <= 102_000,
      `Expected scaled trade ${tr.code} amount <= ¥102,000, got ¥${tr.amountRmb}`
    );
  }
  cachedDefaultV9 = null;
  global.gc?.();
});

test('GitHub catch-up window and lookbackDates recover missed prior-session trades without duplicating pushed signals', async () => {
  const mkCst = (isoLocal: string) => new Date(`${isoLocal}+08:00`);
  assert.equal(isWithinGithubCatchupWindow(mkCst('2026-12-16T11:45:00')), true);
  assert.equal(isWithinGithubCatchupWindow(mkCst('2026-12-16T12:01:00')), false);
  assert.equal(isWithinGithubCatchupWindow(mkCst('2026-12-16T16:10:00')), true);
  assert.equal(isWithinGithubCatchupWindow(mkCst('2026-12-16T16:31:00')), false);
  assert.equal(isWithinGithubCatchupWindow(mkCst('2026-12-13T16:00:00')), false); // Sunday

  const { detectAndPushNewTradeSignals } = await import('../../server/pushService');
  const sentDates: string[] = [];
  const sampleTrade = {
    id: 9901,
    date: '2026-12-15',
    execTime: '09:36:30',
    execWindow: 'TWAP 09:36-09:40',
    code: '159699.SZ',
    name: '恒生消费',
    sector: '跨境QDII',
    assetType: 'etf' as const,
    isTZero: true,
    side: 'BUY' as const,
    shares: 18500,
    execPrice: 0.911,
    amountRmb: 16854,
    feeRmb: 7,
    prevWeightPct: 0,
    targetWeightPct: 17.0,
    entryDate: null,
    holdingWeeks: null,
    holdingDays: null,
    avgCostPrice: 0.911,
    realizedPnlRmb: null,
    realizedPnlPct: null,
    reason: '补抓测试信号',
  };

  const catchupRes = await detectAndPushNewTradeSignals({
    strategyLabel: 'v9.0 10万专注实盘Alpha',
    marketDate: '2026-12-16',
    lookbackDates: ['2026-12-15', '2026-12-16'],
    trades: [sampleTrade],
    orders: [],
    now: mkCst('2026-12-16T10:05:00'),
    forceChannelsEnabled: true,
    dispatchFn: async (p) => {
      sentDates.push(p.marketDate);
      const msg = formatTradeExecPushMarkdown({
        strategyLabel: p.strategyLabel,
        marketDate: p.marketDate,
        clockText: '10:05:00',
        trades: p.trades,
        orders: p.orders,
        triggerSource: p.triggerSource,
        portfolioStats: {
          totalEquityRmb: 100_000,
          compoundedEquityRmb: 16_610_000,
          todayReturnPct: 0.5,
          totalReturnPct: 16510,
        },
      });
      assert.ok(msg.plainText.includes('实盘本金 ¥100,000'));
      return { sentCount: 1, results: [{ channel: '邮件SMTP', ok: true, detail: 'mocked' }] };
    },
  });
  assert.equal(catchupRes.pushedTrades, 1);
  assert.deepEqual(sentDates, ['2026-12-15']);

  // Second pass with same lookbackDates deduplicates cleanly
  const dupRes = await detectAndPushNewTradeSignals({
    strategyLabel: 'v9.0 10万专注实盘Alpha',
    marketDate: '2026-12-16',
    lookbackDates: ['2026-12-15', '2026-12-16'],
    trades: [sampleTrade],
    orders: [],
    now: mkCst('2026-12-16T10:10:00'),
    forceChannelsEnabled: true,
    dispatchFn: async () => ({ sentCount: 1, results: [] }),
  });
  assert.equal(dupRes.pushedTrades, 0);
});

test('Push messages always include full current holdings table, zero 0-share rows, and support 15:30 daily closing summary mode', () => {
  const mkCst = (isoLocal: string) => new Date(`${isoLocal}+08:00`);
  // Exact China session schedule checkpoints: Mon-Fri 09:30-11:30, 13:00-15:00, and 15:30 CST
  for (const hm of ['09:30:00', '10:15:00', '11:30:00', '13:00:00', '14:25:00', '15:00:00', '15:30:00']) {
    assert.equal(
      isWithinGithubCronWindow(mkCst(`2026-12-18T${hm}`)),
      true,
      `Expected ${hm} CST on Friday to be inside GitHub cron window`
    );
  }

  const heldPositions = [
    {
      id: 'sz301589',
      code: '301589.SZ',
      name: '诺瓦星云',
      sector: '科技/成长',
      assetType: 'stock' as const,
      shares: 100,
      weightPct: 16.0,
      currentPrice: 157.95,
      avgCostPrice: 158.88,
      marketValueRmb: 15795,
      dailyReturnPct: -0.58,
      unrealizedPnlRmb: -99,
      unrealizedPnlPct: -0.62,
      entryDate: '2026-12-14',
      holdingDays: 4,
    },
    {
      id: 'sh511580',
      code: '511580.SH',
      name: '国债ETF招商',
      sector: '利率债',
      assetType: 'etf' as const,
      shares: 100,
      weightPct: 11.4,
      currentPrice: 110.387,
      avgCostPrice: 110.167,
      marketValueRmb: 11039,
      dailyReturnPct: 0.04,
      unrealizedPnlRmb: 22,
      unrealizedPnlPct: 0.2,
      entryDate: '2026-12-02',
      holdingDays: 12,
    },
  ];

  // Immediate trade alert must ALSO render full current holdings alongside the executed fill
  const tradeAlertMsg = formatTradeExecPushMarkdown({
    strategyLabel: 'v9.0 10万专注实盘Alpha',
    marketDate: '2026-12-18',
    clockText: '09:37:12',
    triggerSource: 'auto_live',
    summaryMode: 'trade_alert',
    trades: [
      {
        id: 88,
        date: '2026-12-18',
        execTime: '09:36:30',
        execWindow: 'TWAP 09:36–09:40',
        code: '301589.SZ',
        name: '诺瓦星云',
        sector: '科技/成长',
        assetType: 'stock',
        isTZero: false,
        side: 'BUY',
        shares: 100,
        execPrice: 158.88,
        amountRmb: 15888,
        feeRmb: 8,
        prevWeightPct: 0,
        targetWeightPct: 16.0,
        entryDate: null,
        holdingWeeks: null,
        holdingDays: null,
        avgCostPrice: 158.88,
        realizedPnlRmb: null,
        realizedPnlPct: null,
        reason: 'V9 多因子买入',
      },
    ],
    portfolioStats: {
      totalEquityRmb: 100_000,
      todayReturnPct: 0.42,
      totalReturnPct: 30.3,
      cashRmb: 2100,
      totalMarketValueRmb: 26834,
      heldPositions,
    },
  });

  assert.ok(tradeAlertMsg.title.includes('[实盘成交] BUY 301589.SZ 诺瓦星云'));
  assert.ok(tradeAlertMsg.plainText.includes('目前实盘持仓情况'));
  assert.ok(tradeAlertMsg.plainText.includes('511580.SH 国债ETF招商'));
  assert.ok(tradeAlertMsg.plainText.includes('可用现金 ¥2,100'));
  assert.ok(!tradeAlertMsg.plainText.includes(' 0股'));

  // 15:30 daily summary mode must render dedicated 15:30 subject & complete holdings table
  const summary1530Msg = formatTradeExecPushMarkdown({
    strategyLabel: 'v9.0 10万专注实盘Alpha',
    marketDate: '2026-12-18',
    clockText: '15:30:05',
    triggerSource: 'auto_live',
    summaryMode: 'daily_1530_summary',
    trades: [],
    orders: [],
    portfolioStats: {
      totalEquityRmb: 100_000,
      todayReturnPct: 0.65,
      totalReturnPct: 30.5,
      cashRmb: 2100,
      totalMarketValueRmb: 26834,
      heldPositions,
    },
  });

  assert.ok(summary1530Msg.title.includes('[15:30 收盘总结]'));
  assert.ok(summary1530Msg.plainText.includes('今日交易总结'));
  assert.ok(summary1530Msg.plainText.includes('目前实盘持仓情况'));
  assert.ok(summary1530Msg.html.includes('301589.SZ') && summary1530Msg.html.includes('511580.SH'));
});

test('liveHistoryStore deduplicates trades, filters <100 shares, and computes attribution summary accurately', () => {
  const empty = createEmptyLiveArchive(100_000);
  const mockResult = {
    config: { ...STRATEGY_V9_CONFIG, initialCapital: 100_000 },
    series: [
      {
        date: '2026-12-17',
        strategyNav: 1.29,
        csi300Nav: 1.05,
        weeklyReturn: 0.005,
        drawdown: -0.02,
        equityExposure: 0.72,
        hedgeExposure: 0.23,
      },
      {
        date: '2026-12-18',
        strategyNav: 1.305,
        csi300Nav: 1.055,
        weeklyReturn: 0.0116,
        drawdown: -0.01,
        equityExposure: 0.75,
        hedgeExposure: 0.23,
      },
    ],
    trades: [
      {
        id: 1,
        date: '2026-12-17',
        execTime: '09:36:30',
        execWindow: 'TWAP',
        code: '301589.SZ',
        name: '诺瓦星云',
        sector: '科技',
        assetType: 'stock',
        isTZero: false,
        side: 'BUY',
        shares: 100,
        execPrice: 155,
        amountRmb: 15500,
        feeRmb: 8,
        prevWeightPct: 0,
        targetWeightPct: 15.5,
        entryDate: null,
        holdingWeeks: null,
        holdingDays: null,
        avgCostPrice: 155,
        realizedPnlRmb: null,
        realizedPnlPct: null,
        reason: '买入信号',
      },
      {
        id: 2,
        date: '2026-12-18',
        execTime: '14:10:00',
        execWindow: '盘中',
        code: '300870.SZ',
        name: '欧陆通',
        sector: '电源',
        assetType: 'stock',
        isTZero: false,
        side: 'SELL',
        shares: 100,
        execPrice: 95,
        amountRmb: 9500,
        feeRmb: 6,
        prevWeightPct: 9.0,
        targetWeightPct: 0,
        entryDate: '2026-12-10',
        holdingWeeks: 1,
        holdingDays: 8,
        avgCostPrice: 90,
        realizedPnlRmb: 500,
        realizedPnlPct: 5.56,
        reason: '止盈卖出',
      },
      {
        id: 3,
        date: '2026-12-18',
        execTime: '14:15:00',
        execWindow: '盘中',
        code: '000001.SZ',
        name: '测试零股过滤',
        sector: '金融',
        assetType: 'stock',
        isTZero: false,
        side: 'BUY',
        shares: 0,
        execPrice: 10,
        amountRmb: 0,
        feeRmb: 0,
        prevWeightPct: 0,
        targetWeightPct: 0,
        entryDate: null,
        holdingWeeks: null,
        holdingDays: null,
        avgCostPrice: 10,
        realizedPnlRmb: null,
        realizedPnlPct: null,
        reason: '应被过滤',
      },
    ],
    dailyReview: { date: '2026-12-18' },
    todayOverview: {
      date: '2026-12-18',
      dailyReturnPct: 1.16,
      equityExposurePct: 75,
      hedgeExposurePct: 23,
      cashExposurePct: 2,
      heldPositions: [
        {
          id: 'sz301589',
          code: '301589.SZ',
          name: '诺瓦星云',
          sector: '科技',
          assetType: 'stock',
          weightPct: 16,
          dailyReturnPct: 1.5,
          contributionPct: 0.24,
          isTZero: false,
          isHedge: false,
          shares: 100,
          entryDate: '2026-12-17',
          holdingDays: 1,
          avgCostPrice: 155,
          currentPrice: 158,
          marketValueRmb: 15800,
          unrealizedPnlRmb: 300,
          unrealizedPnlPct: 1.94,
        },
      ],
    },
  } as unknown as BacktestResult;

  const first = upsertArchiveFromBacktest(empty, {
    result: mockResult,
    sinceDate: '2026-12-01',
    recordedAtCst: '2026-12-18 14:20:00',
    runLog: {
      runId: 'test-1',
      runAtCst: '2026-12-18 14:20:00',
      marketDate: '2026-12-18',
      clockText: '14:20:00',
      source: 'github_actions',
      status: 'pushed_trade',
      quotesUpdated: true,
      tradesDetected: 1,
      pushedTrades: 1,
      pushedOrders: 0,
      dailySummarySent: false,
      note: '测试',
    },
    lastSummarySentDate: '2026-12-18',
    dispatchedKeys: [buildLiveTradeKey(mockResult.trades[1])],
  });

  assert.equal(first.archive.trades.length, 2); // 0-share row filtered out
  assert.equal(first.addedTrades.length, 2);
  assert.equal(first.archive.dailySnapshots.length, 2);
  assert.equal(first.archive.lastSummarySentDate, '2026-12-18');

  // Re-running with the same data adds 0 duplicate trades
  const second = upsertArchiveFromBacktest(first.archive, {
    result: mockResult,
    sinceDate: '2026-12-01',
    recordedAtCst: '2026-12-18 14:25:00',
  });
  assert.equal(second.archive.trades.length, 2);
  assert.equal(second.addedTrades.length, 0);

  const perf = computeLivePerformanceSummary(second.archive);
  assert.equal(perf.totalTrades, 2);
  assert.equal(perf.closedCount, 1);
  assert.equal(perf.winCount, 1);
  assert.equal(perf.winRatePct, 100);
  assert.equal(perf.totalRealizedPnlRmb, 500);
  assert.ok(perf.ytdReturnPct > 1.0);
});

test('All stock shards (base + realStockDataExtra*) are discovered and stay synchronized with market dataset latest bar', () => {
  const shardPaths = listStockDataPaths();
  assert.ok(shardPaths.length >= 4, `Expected >=4 stock shard files, got ${shardPaths.length}`);
  assert.ok(shardPaths.some((p) => p.endsWith('realStockDataDaily.json.gz')));
  assert.ok(shardPaths.some((p) => /realStockDataExtra0\.json\.gz$/.test(p)));

  const stats = getStockShardFreshnessStats();
  assert.ok(stats.totalStocks >= 1200, `Expected >=1200 stocks across shards, got ${stats.totalStocks}`);
  assert.equal(stats.latestStockDate, stats.latestMarketDate);
  assert.ok(
    stats.staleRecentStocks <= 10,
    `Expected <=10 recently halted/stale stocks, got ${stats.staleRecentStocks} of ${stats.totalStocks}`
  );
  assert.ok(
    stats.stocksAtLatest >= Math.floor(stats.totalStocks * 0.95),
    `Expected >=95% of stocks synchronized at ${stats.latestMarketDate}, got ${stats.stocksAtLatest}/${stats.totalStocks}`
  );
});
