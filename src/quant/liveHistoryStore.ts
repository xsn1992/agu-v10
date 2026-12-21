import {
  BacktestResult,
  LiveDailySnapshot,
  LiveHistoryHeldPosition,
  LiveRecordedTrade,
  LiveRunAuditEntry,
  TradeRecord,
  V9LiveHistoryArchive,
} from './types';

export const DEFAULT_LIVE_ARCHIVE_SINCE_DATE = '2026-01-05';

export function buildLiveTradeKey(
  t: Pick<TradeRecord, 'date' | 'code' | 'side' | 'execTime'>
): string {
  return `T|${t.date}|${t.code}|${t.side}|${t.execTime}`;
}

export function createEmptyLiveArchive(
  initialCapital = 100_000,
  strategyLabel = 'v10.0 零前视10万实盘Alpha'
): V9LiveHistoryArchive {
  return {
    strategyVersion: 'v10',
    strategyLabel,
    initialCapital,
    updatedAt: '',
    lastSummarySentDate: undefined,
    dispatchedKeys: [],
    trades: [],
    dailySnapshots: [],
    runLogs: [],
  };
}

export function normalizeLiveHeldPositions(
  positions: BacktestResult['todayOverview']['heldPositions']
): LiveHistoryHeldPosition[] {
  return positions
    .filter((p) => Number.isFinite(p.shares) && p.shares >= 100)
    .map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      sector: p.sector,
      assetType: p.assetType,
      shares: Math.round(p.shares),
      weightPct: Number(p.weightPct.toFixed(2)),
      currentPrice: Number(p.currentPrice.toFixed(4)),
      avgCostPrice: Number(p.avgCostPrice.toFixed(4)),
      marketValueRmb: Math.round(p.marketValueRmb),
      dailyReturnPct: Number(p.dailyReturnPct.toFixed(2)),
      unrealizedPnlRmb: Math.round(p.unrealizedPnlRmb),
      unrealizedPnlPct: Number(p.unrealizedPnlPct.toFixed(2)),
      entryDate: p.entryDate,
      holdingDays: Math.max(0, Math.round(p.holdingDays)),
    }))
    .sort((a, b) => b.marketValueRmb - a.marketValueRmb);
}

export function upsertArchiveFromBacktest(
  prevArchive: V9LiveHistoryArchive | null | undefined,
  params: {
    result: BacktestResult;
    sinceDate?: string;
    recordedAtCst: string;
    runLog?: LiveRunAuditEntry;
    lastSummarySentDate?: string;
    dispatchedKeys?: string[];
  }
): {
  archive: V9LiveHistoryArchive;
  addedTrades: LiveRecordedTrade[];
  snapshotUpdated: boolean;
} {
  const {
    result,
    sinceDate = DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
    recordedAtCst,
    runLog,
    lastSummarySentDate,
    dispatchedKeys,
  } = params;
  const base: V9LiveHistoryArchive = prevArchive
    ? {
        ...prevArchive,
        trades: [...(prevArchive.trades ?? [])],
        dailySnapshots: [...(prevArchive.dailySnapshots ?? [])],
        runLogs: [...(prevArchive.runLogs ?? [])],
        dispatchedKeys: [...(prevArchive.dispatchedKeys ?? [])],
      }
    : createEmptyLiveArchive(result.config.initialCapital);

  const existingKeys = new Set(base.trades.map((t) => t.tradeKey));
  const addedTrades: LiveRecordedTrade[] = [];

  for (const t of result.trades) {
    if (t.date < sinceDate) continue;
    if (!Number.isFinite(t.shares) || t.shares < 100) continue;
    const key = buildLiveTradeKey(t);
    if (existingKeys.has(key)) continue;
    existingKeys.add(key);
    const rec: LiveRecordedTrade = {
      tradeKey: key,
      recordedAt: recordedAtCst,
      date: t.date,
      execTime: t.execTime,
      execWindow: t.execWindow,
      code: t.code,
      name: t.name,
      sector: t.sector,
      assetType: t.assetType === 'stock' ? 'stock' : 'etf',
      side: t.side,
      shares: Math.round(t.shares),
      execPrice: Number(t.execPrice.toFixed(4)),
      amountRmb: Math.round(t.amountRmb),
      feeRmb: Number(t.feeRmb.toFixed(2)),
      prevWeightPct: Number(t.prevWeightPct.toFixed(2)),
      targetWeightPct: Number(t.targetWeightPct.toFixed(2)),
      avgCostPrice: Number((t.avgCostPrice ?? t.execPrice).toFixed(4)),
      realizedPnlRmb:
        t.realizedPnlRmb !== null && Number.isFinite(t.realizedPnlRmb)
          ? Math.round(t.realizedPnlRmb)
          : null,
      realizedPnlPct:
        t.realizedPnlPct !== null && Number.isFinite(t.realizedPnlPct)
          ? Number(t.realizedPnlPct.toFixed(2))
          : null,
      holdingDays: t.holdingDays ?? null,
      reason: t.reason,
    };
    base.trades.push(rec);
    addedTrades.push(rec);
  }

  base.trades.sort((a, b) =>
    a.date !== b.date
      ? a.date.localeCompare(b.date)
      : a.execTime.localeCompare(b.execTime)
  );

  // Group trades by date for daily snapshot trade summaries
  const tradesByDate = new Map<string, LiveRecordedTrade[]>();
  for (const t of base.trades) {
    const arr = tradesByDate.get(t.date) ?? [];
    arr.push(t);
    tradesByDate.set(t.date, arr);
  }

  const snapMap = new Map<string, LiveDailySnapshot>();
  for (const s of base.dailySnapshots) {
    snapMap.set(s.date, s);
  }

  const latestDate = result.dailyReview.date;
  const recentSeries = result.series.filter((pt) => pt.date >= sinceDate);
  const firstSeriesPoint = recentSeries[0];
  const baseNav = firstSeriesPoint?.strategyNav || 1;
  const cleanHoldings = normalizeLiveHeldPositions(result.todayOverview.heldPositions);
  const totalHoldingsMv = cleanHoldings.reduce((acc, h) => acc + h.marketValueRmb, 0);

  let snapshotUpdated = false;
  for (let i = 0; i < recentSeries.length; i++) {
    const pt = recentSeries[i];
    const prevPt = i > 0 ? recentSeries[i - 1] : null;
    const isLatest = pt.date === latestDate;
    const dayTrades = tradesByDate.get(pt.date) ?? [];
    const summaryText =
      dayTrades.length > 0
        ? dayTrades
            .slice(0, 4)
            .map((x) => `${x.side} ${x.code} ${x.shares}股`)
            .join('；') + (dayTrades.length > 4 ? ` 等${dayTrades.length}笔` : '')
        : '全天稳健持仓 · 无触发调仓';

    const dailyReturnPct = isLatest
      ? Number(result.todayOverview.dailyReturnPct.toFixed(2))
      : Number((pt.weeklyReturn * 100).toFixed(2));
    const csi300DailyReturnPct =
      prevPt && prevPt.csi300Nav > 0
        ? Number(((pt.csi300Nav / prevPt.csi300Nav - 1) * 100).toFixed(2))
        : 0;
    const cumReturnPct = Number(((pt.strategyNav / baseNav - 1) * 100).toFixed(2));

    const prevExisting = snapMap.get(pt.date);
    const equityRmb = isLatest
      ? Math.round(result.config.initialCapital * (1 + result.todayOverview.dailyReturnPct / 100))
      : Math.round(result.config.initialCapital * (pt.strategyNav / baseNav));
    const cashRmb = isLatest
      ? Math.max(
          0,
          Math.round(
            (result.config.initialCapital *
              (result.todayOverview.cashExposurePct ?? 0)) /
              100
          )
        )
      : prevExisting?.cashRmb ?? 0;

    const nextSnap: LiveDailySnapshot = {
      date: pt.date,
      nav: Number(pt.strategyNav.toFixed(4)),
      equityRmb: isLatest ? Math.max(totalHoldingsMv + cashRmb, equityRmb) : equityRmb,
      csi300Nav: Number(pt.csi300Nav.toFixed(4)),
      dailyReturnPct,
      csi300DailyReturnPct,
      cumReturnPct,
      maxDrawdownPct: Number((pt.drawdown * 100).toFixed(2)),
      holdingsCount: isLatest
        ? cleanHoldings.length
        : prevExisting?.holdingsCount ?? cleanHoldings.length,
      cashRmb,
      equityExposurePct: isLatest
        ? Number(
            (
              result.todayOverview.equityExposurePct +
              result.todayOverview.hedgeExposurePct
            ).toFixed(1)
          )
        : prevExisting?.equityExposurePct ??
          Number(((pt.equityExposure + pt.hedgeExposure) * 100).toFixed(1)),
      tradesCount: dayTrades.length,
      executedTradesSummary: summaryText,
      ...(isLatest
        ? { heldPositions: cleanHoldings }
        : prevExisting?.heldPositions
          ? { heldPositions: prevExisting.heldPositions }
          : {}),
    };

    if (
      !prevExisting ||
      Math.abs(prevExisting.nav - nextSnap.nav) > 1e-4 ||
      Math.abs(prevExisting.dailyReturnPct - nextSnap.dailyReturnPct) > 0.01 ||
      prevExisting.tradesCount !== nextSnap.tradesCount ||
      (isLatest && prevExisting.holdingsCount !== nextSnap.holdingsCount)
    ) {
      snapshotUpdated = true;
    }
    snapMap.set(pt.date, nextSnap);
  }

  // Keep full heldPositions only on the 10 most recent dates to keep committed JSON compact
  const sortedDatesDesc = Array.from(snapMap.keys()).sort((a, b) => b.localeCompare(a));
  const keepHoldingsDates = new Set(sortedDatesDesc.slice(0, 10));
  const nextSnapshots = sortedDatesDesc
    .slice()
    .reverse()
    .map((d) => {
      const snap = snapMap.get(d)!;
      if (!keepHoldingsDates.has(d) && snap.heldPositions) {
        const rest = { ...snap };
        delete rest.heldPositions;
        return rest;
      }
      return snap;
    });

  if (runLog) {
    base.runLogs.unshift(runLog);
    if (base.runLogs.length > 80) {
      base.runLogs = base.runLogs.slice(0, 80);
    }
  }

  if (lastSummarySentDate) {
    base.lastSummarySentDate = lastSummarySentDate;
  }

  if (dispatchedKeys && dispatchedKeys.length > 0) {
    const mergedKeys = Array.from(
      new Set([...(base.dispatchedKeys ?? []), ...dispatchedKeys])
    );
    base.dispatchedKeys =
      mergedKeys.length > 200 ? mergedKeys.slice(mergedKeys.length - 200) : mergedKeys;
  }

  return {
    archive: {
      strategyVersion: result.config.useV10Alpha ? 'v10' : 'v9',
      strategyLabel:
        result.config.useV10Alpha
          ? 'v10.0 零前视10万实盘Alpha'
          : base.strategyLabel || 'v9.0 10万专注实盘Alpha',
      initialCapital: result.config.initialCapital,
      updatedAt: recordedAtCst,
      lastSummarySentDate: base.lastSummarySentDate,
      dispatchedKeys: base.dispatchedKeys,
      trades: base.trades,
      dailySnapshots: nextSnapshots,
      runLogs: base.runLogs,
    },
    addedTrades,
    snapshotUpdated,
  };
}

export interface LiveAssetAttributionItem {
  code: string;
  name: string;
  assetType: 'stock' | 'etf';
  tradeCount: number;
  closedCount: number;
  winCount: number;
  realizedPnlRmb: number;
  totalTurnoverRmb: number;
  lastTradeDate: string;
}

export interface LivePerformanceSummary {
  totalTrades: number;
  buyCount: number;
  sellCount: number;
  closedCount: number;
  winCount: number;
  lossCount: number;
  winRatePct: number;
  totalRealizedPnlRmb: number;
  avgClosedPnlPct: number;
  totalTurnoverRmb: number;
  bestTrade: LiveRecordedTrade | null;
  worstTrade: LiveRecordedTrade | null;
  latestSnapshot: LiveDailySnapshot | null;
  ytdReturnPct: number;
  csi300YtdReturnPct: number;
  excessYtdPct: number;
  ytdMaxDrawdownPct: number;
  last7DaysReturnPct: number;
  assetAttribution: LiveAssetAttributionItem[];
}

export function computeLivePerformanceSummary(
  archive: V9LiveHistoryArchive
): LivePerformanceSummary {
  const trades = archive.trades ?? [];
  const snapshots = archive.dailySnapshots ?? [];

  let buyCount = 0;
  let sellCount = 0;
  let closedCount = 0;
  let winCount = 0;
  let lossCount = 0;
  let totalRealizedPnlRmb = 0;
  let sumClosedPct = 0;
  let totalTurnoverRmb = 0;
  let bestTrade: LiveRecordedTrade | null = null;
  let worstTrade: LiveRecordedTrade | null = null;

  const byAsset = new Map<string, LiveAssetAttributionItem>();

  for (const t of trades) {
    if (t.side === 'BUY' || t.side === 'ADD') buyCount++;
    else sellCount++;
    totalTurnoverRmb += t.amountRmb;

    const existing = byAsset.get(t.code) ?? {
      code: t.code,
      name: t.name,
      assetType: t.assetType,
      tradeCount: 0,
      closedCount: 0,
      winCount: 0,
      realizedPnlRmb: 0,
      totalTurnoverRmb: 0,
      lastTradeDate: t.date,
    };
    existing.tradeCount++;
    existing.totalTurnoverRmb += t.amountRmb;
    if (t.date > existing.lastTradeDate) existing.lastTradeDate = t.date;

    if (t.realizedPnlRmb !== null && Number.isFinite(t.realizedPnlRmb)) {
      closedCount++;
      existing.closedCount++;
      totalRealizedPnlRmb += t.realizedPnlRmb;
      existing.realizedPnlRmb += t.realizedPnlRmb;
      const pct = t.realizedPnlPct ?? 0;
      sumClosedPct += pct;
      if (t.realizedPnlRmb > 0) {
        winCount++;
        existing.winCount++;
      } else if (t.realizedPnlRmb < 0) {
        lossCount++;
      }
      if (!bestTrade || t.realizedPnlRmb > (bestTrade.realizedPnlRmb ?? -Infinity)) {
        bestTrade = t;
      }
      if (!worstTrade || t.realizedPnlRmb < (worstTrade.realizedPnlRmb ?? Infinity)) {
        worstTrade = t;
      }
    }
    byAsset.set(t.code, existing);
  }

  const latestSnapshot =
    snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
  const firstSnapshot = snapshots.length > 0 ? snapshots[0] : null;
  const ytdReturnPct =
    latestSnapshot && firstSnapshot && firstSnapshot.nav > 0
      ? Number(((latestSnapshot.nav / firstSnapshot.nav - 1) * 100).toFixed(2))
      : 0;
  const csi300YtdReturnPct =
    latestSnapshot && firstSnapshot && firstSnapshot.csi300Nav > 0
      ? Number(
          ((latestSnapshot.csi300Nav / firstSnapshot.csi300Nav - 1) * 100).toFixed(2)
        )
      : 0;

  let peakNav = 0;
  let ytdMaxDrawdownPct = 0;
  for (const s of snapshots) {
    if (s.nav > peakNav) peakNav = s.nav;
    if (peakNav > 0) {
      const dd = ((s.nav / peakNav) - 1) * 100;
      if (dd < ytdMaxDrawdownPct) ytdMaxDrawdownPct = dd;
    }
  }

  const idx7 = Math.max(0, snapshots.length - 8);
  const snap7 = snapshots[idx7];
  const last7DaysReturnPct =
    latestSnapshot && snap7 && snap7.nav > 0
      ? Number(((latestSnapshot.nav / snap7.nav - 1) * 100).toFixed(2))
      : 0;

  const assetAttribution = Array.from(byAsset.values()).sort(
    (a, b) => Math.abs(b.realizedPnlRmb) - Math.abs(a.realizedPnlRmb) || b.tradeCount - a.tradeCount
  );

  return {
    totalTrades: trades.length,
    buyCount,
    sellCount,
    closedCount,
    winCount,
    lossCount,
    winRatePct: closedCount > 0 ? Number(((winCount / closedCount) * 100).toFixed(1)) : 0,
    totalRealizedPnlRmb: Math.round(totalRealizedPnlRmb),
    avgClosedPnlPct:
      closedCount > 0 ? Number((sumClosedPct / closedCount).toFixed(2)) : 0,
    totalTurnoverRmb: Math.round(totalTurnoverRmb),
    bestTrade,
    worstTrade,
    latestSnapshot,
    ytdReturnPct,
    csi300YtdReturnPct,
    excessYtdPct: Number((ytdReturnPct - csi300YtdReturnPct).toFixed(2)),
    ytdMaxDrawdownPct: Number(ytdMaxDrawdownPct.toFixed(2)),
    last7DaysReturnPct,
    assetAttribution,
  };
}
