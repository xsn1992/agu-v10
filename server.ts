import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { runBacktest } from './src/quant/backtestEngine';
import {
  DEFAULT_BACKTEST_CONFIG,
  getChinaTodayDate,
  STRATEGY_V10_CONFIG,
} from './src/quant/constants';
import { getRealStockDataset, getStockShardFreshnessStats } from './src/quant/marketData';
import {
  resolveStrategyDisplayName,
  resolveStrategyPresetKey,
} from './src/quant/mlVersionStore';
import { runFullMarketDynamicScreen } from './src/quant/fullMarketScreener';
import { generatePythonStrategyBundle } from './src/quant/pythonTemplates';
import {
  fetchTodayIntradayOverview,
  getLastMarketSyncInfo,
  LiveTickRefreshSummary,
  RealDataSyncResult,
  syncLiveBatchQuotesForUniverse,
  syncRealMarketDataToLatest,
} from './src/quant/realDataUpdater';
import { getTradingSessionStatus, isAllowedOutboundUrl } from './src/quant/tradingSession';
import {
  buildScaledHoldingPnlMap,
  scaleOrdersForPrincipal,
  scaleTradeRecordForPrincipal,
  shouldDefaultFixedPrincipal,
} from './src/quant/livePrincipalSizing';
import {
  computeLivePerformanceSummary,
  createEmptyLiveArchive,
  DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
  normalizeLiveHeldPositions,
  upsertArchiveFromBacktest,
} from './src/quant/liveHistoryStore';
import {
  BacktestConfig,
  BacktestResult,
  FullMarketScreenOptions,
  StrategyPresetKey,
  V9LiveHistoryArchive,
} from './src/quant/types';
import {
  detectAndPushNewTradeSignals,
  dispatchToEnabledChannels,
  getInternalPushConfig,
  getPublicPushConfig,
  getPushDispatchHistory,
  savePushConfig,
} from './server/pushService';

const LIVE_ARCHIVE_PATH = path.resolve(
  process.cwd(),
  'src/quant/data/v10LiveHistory.json'
);

function readDiskLiveArchive(): V9LiveHistoryArchive {
  try {
    if (fs.existsSync(LIVE_ARCHIVE_PATH)) {
      const raw = JSON.parse(
        fs.readFileSync(LIVE_ARCHIVE_PATH, 'utf8')
      ) as V9LiveHistoryArchive;
      if (raw && Array.isArray(raw.trades) && Array.isArray(raw.dailySnapshots)) {
        return raw;
      }
    }
  } catch {
    // Fallback cleanly if file unreadable
  }
  return createEmptyLiveArchive();
}

function writeDiskLiveArchive(archive: V9LiveHistoryArchive): void {
  const dir = path.dirname(LIVE_ARCHIVE_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${LIVE_ARCHIVE_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(archive, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, LIVE_ARCHIVE_PATH);
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface DailyPipelineLog {
  id: string;
  timestamp: string;
  marketDate: string;
  regime: string;
  crashProb: number;
  equityExposure: number;
  orderCount: number;
  cagrPct: number;
  maxDdPct: number;
  status: string;
  pushTarget: string;
}

const dailyRunHistory: DailyPipelineLog[] = [];
const resultCache = new Map<string, BacktestResult>();
const mlEpochsByStrategy: Record<StrategyPresetKey, number> = {
  v8: 1,
  v9: 1,
  v10: 1,
};
let lastLiveSyncInfo: (LiveTickRefreshSummary & { pushedTrades?: number; pushedOrders?: number }) | null = null;
let lastActiveConfig: Partial<BacktestConfig> = { ...STRATEGY_V10_CONFIG };
let lastPostCloseDiskSyncDate = '';
let lastAutoLiveQuoteAtMs = 0;
let inflightAutoLiveQuote: Promise<void> | null = null;
let inflightLiveCycle: Promise<{
  liveSync: LiveTickRefreshSummary & { pushedTrades: number; pushedOrders: number };
  result: BacktestResult;
}> | null = null;

function getStrategyKey(cfg?: Partial<BacktestConfig>): StrategyPresetKey {
  return resolveStrategyPresetKey({ ...DEFAULT_BACKTEST_CONFIG, ...(cfg ?? {}) });
}

function getEpochForConfig(cfg?: Partial<BacktestConfig>): number {
  const key = getStrategyKey(cfg);
  return Math.max(1, mlEpochsByStrategy[key] ?? 1);
}

function resolveStrategyLabel(cfg: Partial<BacktestConfig>): string {
  return resolveStrategyDisplayName(getStrategyKey(cfg));
}

function getCachedOrRunBacktest(
  cfg: Partial<BacktestConfig>,
  syncInfo?: RealDataSyncResult | null
): BacktestResult {
  const strategyEpoch = getEpochForConfig(cfg);
  const reqEpoch =
    typeof cfg.mlLearningEpoch === 'number' && Number.isFinite(cfg.mlLearningEpoch)
      ? Math.max(1, Math.round(cfg.mlLearningEpoch))
      : strategyEpoch;
  const merged: BacktestConfig = {
    ...DEFAULT_BACKTEST_CONFIG,
    ...cfg,
    endDate: getChinaTodayDate(),
    mlLearningEpoch: reqEpoch,
  };
  const key = JSON.stringify(merged);
  const hit = resultCache.get(key);
  if (hit) {
    return syncInfo ? { ...hit, dataSyncInfo: syncInfo } : hit;
  }

  const res = runBacktest(merged);
  if (resultCache.size >= 1) {
    const firstKey = resultCache.keys().next().value;
    if (firstKey) resultCache.delete(firstKey);
  }
  resultCache.set(key, res);
  return syncInfo ? { ...res, dataSyncInfo: syncInfo } : res;
}

async function ensureLatestMarketData(force = false): Promise<RealDataSyncResult> {
  const syncRes = await syncRealMarketDataToLatest({
    force,
    minCheckIntervalMs: force ? 0 : 5 * 60 * 1000,
  });
  if (syncRes.updated) {
    resultCache.clear();
  }
  return syncRes;
}

async function ensureFreshSessionLiveQuotes(latestDate: string): Promise<void> {
  const session = getTradingSessionStatus();
  const freshness = getStockShardFreshnessStats();
  const hasStaleStockShards = freshness.staleRecentStocks > 5;
  const isStaleWeekday =
    session.isWeekday &&
    session.clockText >= '09:00:00' &&
    latestDate < session.dateStr;
  if (!session.inSession && !isStaleWeekday && !hasStaleStockShards) return;

  const now = Date.now();
  if (!hasStaleStockShards && now - lastAutoLiveQuoteAtMs < 45 * 1000) return;
  if (inflightAutoLiveQuote) return inflightAutoLiveQuote;

  lastAutoLiveQuoteAtMs = now;
  inflightAutoLiveQuote = (async () => {
    try {
      const liveSync = await syncLiveBatchQuotesForUniverse([]);
      if (liveSync.updated) {
        resultCache.clear();
      }
      lastLiveSyncInfo = {
        ...liveSync,
        pushedTrades: lastLiveSyncInfo?.pushedTrades ?? 0,
        pushedOrders: lastLiveSyncInfo?.pushedOrders ?? 0,
      };
    } catch (err) {
      console.warn('[LiveQuoteAutoSync] non-fatal refresh error:', err);
    }
  })().finally(() => {
    inflightAutoLiveQuote = null;
  });

  return inflightAutoLiveQuote;
}

async function runLiveTickCycle(cfgOverride?: Partial<BacktestConfig>) {
  if (cfgOverride && typeof cfgOverride === 'object') {
    lastActiveConfig = { ...cfgOverride };
  }
  if (inflightLiveCycle) return inflightLiveCycle;

  inflightLiveCycle = (async () => {
    const activeCfg = {
      ...lastActiveConfig,
      mlLearningEpoch: lastActiveConfig.mlLearningEpoch ?? getEpochForConfig(lastActiveConfig),
    };
    const preRes = getCachedOrRunBacktest(activeCfg);
    const heldIds = preRes.todayOverview.heldPositions.map((p) => p.id);

    const liveSync = await syncLiveBatchQuotesForUniverse(heldIds);
    if (liveSync.updated) {
      resultCache.clear();
    }

    const result = getCachedOrRunBacktest(activeCfg, getLastMarketSyncInfo());
    const lastPt = result.series[result.series.length - 1];
    const useFixedPrincipal = shouldDefaultFixedPrincipal(result.config);
    const isEngineRealLot = Boolean(result.todayOverview.realLotPrincipalMode);
    const principalRmb = result.config.initialCapital;
    const compoundedEquityRmb =
      result.config.initialCapital * (lastPt?.strategyNav ?? 1);
    const scaledTrades = useFixedPrincipal
      ? isEngineRealLot
        ? result.trades
        : result.trades.map((t) => scaleTradeRecordForPrincipal(t, principalRmb))
      : result.trades;
    const scaledOrders = useFixedPrincipal
      ? isEngineRealLot
        ? result.latestOrders
        : scaleOrdersForPrincipal(result.latestOrders, principalRmb)
      : result.latestOrders;
    const holdingPnlByCode: Record<
      string,
      { unrealizedPnlRmb: number; unrealizedPnlPct: number }
    > = useFixedPrincipal && !isEngineRealLot
      ? buildScaledHoldingPnlMap(result.todayOverview.heldPositions, principalRmb)
      : Object.fromEntries(
          result.todayOverview.heldPositions.map((pos) => [
            pos.code,
            {
              unrealizedPnlRmb: pos.unrealizedPnlRmb,
              unrealizedPnlPct: pos.unrealizedPnlPct,
            },
          ])
        );
    const cleanHeldPositions = normalizeLiveHeldPositions(
      result.todayOverview.heldPositions
    );
    const totalMarketValueRmb = cleanHeldPositions.reduce(
      (sum, p) => sum + p.marketValueRmb,
      0
    );
    const cashRmb = Math.max(
      0,
      Math.round((principalRmb * (result.todayOverview.cashExposurePct ?? 0)) / 100)
    );
    const pushInfo = await detectAndPushNewTradeSignals({
      strategyLabel: resolveStrategyLabel(activeCfg),
      marketDate: result.dailyReview.date,
      trades: scaledTrades,
      orders: scaledOrders,
      portfolioStats: {
        totalEquityRmb: useFixedPrincipal ? principalRmb : compoundedEquityRmb,
        ...(useFixedPrincipal && Math.abs(compoundedEquityRmb - principalRmb) > 5000
          ? { compoundedEquityRmb }
          : {}),
        todayReturnPct: result.todayOverview.dailyReturnPct,
        totalReturnPct: result.totalReturn * 100,
        cashRmb,
        totalMarketValueRmb,
        holdingPnlByCode,
        heldPositions: cleanHeldPositions,
      },
    });

    if (
      (getStrategyKey(activeCfg) === 'v10' || getStrategyKey(activeCfg) === 'v9') &&
      pushInfo.pushedTrades > 0
    ) {
      const session = getTradingSessionStatus();
      const prevArch = readDiskLiveArchive();
      const upd = upsertArchiveFromBacktest(prevArch, {
        result,
        sinceDate: DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
        recordedAtCst: `${session.dateStr} ${session.clockText}`,
      });
      if (upd.addedTrades.length > 0 || upd.snapshotUpdated) {
        writeDiskLiveArchive(upd.archive);
      }
    }

    const summary = {
      ...liveSync,
      pushedTrades: pushInfo.pushedTrades,
      pushedOrders: pushInfo.pushedOrders,
    };
    lastLiveSyncInfo = summary;
    return { liveSync: summary, result };
  })().finally(() => {
    inflightLiveCycle = null;
  });

  return inflightLiveCycle;
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || process.env.SERVER_PORT || 3000);

  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      todayChina: getChinaTodayDate(),
      lastSync: getLastMarketSyncInfo(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/market-status', (_req, res) => {
    res.json({
      todayChina: getChinaTodayDate(),
      lastSync: getLastMarketSyncInfo(),
    });
  });

  app.get('/api/ml-state', (_req, res) => {
    res.json({
      mlLearningEpoch: getEpochForConfig(lastActiveConfig),
      mlEpochsByStrategy: { ...mlEpochsByStrategy },
    });
  });

  app.get('/api/backtest', async (_req, res) => {
    try {
      const syncInfo = await ensureLatestMarketData(false);
      await ensureFreshSessionLiveQuotes(syncInfo.latestDate);
      const result = getCachedOrRunBacktest(
        { mlLearningEpoch: mlEpochsByStrategy.v10 },
        getLastMarketSyncInfo() ?? syncInfo
      );
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Backtest execution failed',
      });
    }
  });

  app.post('/api/backtest', async (req, res) => {
    try {
      const cfg = (req.body || {}) as Partial<BacktestConfig>;
      const sKey = getStrategyKey(cfg);
      if (typeof cfg.mlLearningEpoch === 'number' && Number.isFinite(cfg.mlLearningEpoch)) {
        mlEpochsByStrategy[sKey] = Math.max(1, Math.round(cfg.mlLearningEpoch));
      }
      lastActiveConfig = { ...cfg, mlLearningEpoch: mlEpochsByStrategy[sKey] };
      const syncInfo = await ensureLatestMarketData(false);
      await ensureFreshSessionLiveQuotes(syncInfo.latestDate);
      const result = getCachedOrRunBacktest(lastActiveConfig, getLastMarketSyncInfo() ?? syncInfo);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Backtest execution failed',
      });
    }
  });

  app.get('/api/live-status', (_req, res) => {
    res.json({
      ok: true,
      session: getTradingSessionStatus(),
      lastLiveSync: lastLiveSyncInfo,
      history: getPushDispatchHistory(),
    });
  });

  app.all('/api/live-sync', async (req, res) => {
    try {
      const cfg = (
        req.method === 'POST' && req.body && typeof req.body === 'object'
          ? (req.body as { config?: Partial<BacktestConfig> }).config
          : undefined
      );
      const out = await runLiveTickCycle(cfg);
      res.json({
        ok: true,
        ...out,
        session: getTradingSessionStatus(),
        history: getPushDispatchHistory(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '实时行情检测失败',
      });
    }
  });

  app.get('/api/push/config', (_req, res) => {
    res.json({
      ok: true,
      config: getPublicPushConfig(),
      session: getTradingSessionStatus(),
      lastLiveSync: lastLiveSyncInfo,
    });
  });

  app.post('/api/push/config', (req, res) => {
    const saved = savePushConfig((req.body || {}) as Record<string, unknown>);
    if (!saved.ok) {
      res.status(400).json(saved);
      return;
    }
    res.json(saved);
  });

  app.get('/api/push/history', (_req, res) => {
    res.json({ ok: true, history: getPushDispatchHistory() });
  });

  app.post('/api/push/test', async (req, res) => {
    try {
      const cfg = (req.body?.config || lastActiveConfig) as Partial<BacktestConfig>;
      const result = getCachedOrRunBacktest({
        ...cfg,
        mlLearningEpoch: cfg.mlLearningEpoch ?? getEpochForConfig(cfg),
      });
      const rawSampleTrades = result.trades.slice(-2);
      const lastPt = result.series[result.series.length - 1];
      const useFixedPrincipal = shouldDefaultFixedPrincipal(result.config);
      const isEngineRealLot = Boolean(result.todayOverview.realLotPrincipalMode);
      const principalRmb = result.config.initialCapital;
      const compoundedEquityRmb =
        result.config.initialCapital * (lastPt?.strategyNav ?? 1);
      const sampleTrades = useFixedPrincipal
        ? isEngineRealLot
          ? rawSampleTrades
          : rawSampleTrades.map((t) => scaleTradeRecordForPrincipal(t, principalRmb))
        : rawSampleTrades;
      const scaledOrders = useFixedPrincipal
        ? isEngineRealLot
          ? result.latestOrders
          : scaleOrdersForPrincipal(result.latestOrders, principalRmb)
        : result.latestOrders;
      const holdingPnlByCode: Record<
        string,
        { unrealizedPnlRmb: number; unrealizedPnlPct: number }
      > = useFixedPrincipal && !isEngineRealLot
        ? buildScaledHoldingPnlMap(result.todayOverview.heldPositions, principalRmb)
        : Object.fromEntries(
            result.todayOverview.heldPositions.map((pos) => [
              pos.code,
              {
                unrealizedPnlRmb: pos.unrealizedPnlRmb,
                unrealizedPnlPct: pos.unrealizedPnlPct,
              },
            ])
          );
      const cleanHeldPositions = normalizeLiveHeldPositions(
        result.todayOverview.heldPositions
      );
      const totalMarketValueRmb = cleanHeldPositions.reduce(
        (sum, p) => sum + p.marketValueRmb,
        0
      );
      const cashRmb = Math.max(
        0,
        Math.round((principalRmb * (result.todayOverview.cashExposurePct ?? 0)) / 100)
      );
      const dispatched = await dispatchToEnabledChannels({
        strategyLabel: resolveStrategyLabel(cfg),
        marketDate: result.dailyReview.date,
        trades: sampleTrades,
        orders: scaledOrders,
        triggerSource: 'manual_test',
        summaryMode: 'manual_test',
        portfolioStats: {
          totalEquityRmb: useFixedPrincipal ? principalRmb : compoundedEquityRmb,
          ...(useFixedPrincipal && Math.abs(compoundedEquityRmb - principalRmb) > 5000
            ? { compoundedEquityRmb }
            : {}),
          todayReturnPct: result.todayOverview.dailyReturnPct,
          totalReturnPct: result.totalReturn * 100,
          cashRmb,
          totalMarketValueRmb,
          holdingPnlByCode,
          heldPositions: cleanHeldPositions,
        },
      });
      res.json({
        ok: true,
        ...dispatched,
        history: getPushDispatchHistory(),
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '测试推送失败',
      });
    }
  });

  app.get('/api/live-performance', (_req, res) => {
    try {
      const diskArchive = readDiskLiveArchive();
      const v10Result = getCachedOrRunBacktest(STRATEGY_V10_CONFIG, getLastMarketSyncInfo());
      const session = getTradingSessionStatus();
      const merged = upsertArchiveFromBacktest(diskArchive, {
        result: v10Result,
        sinceDate: DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
        recordedAtCst: diskArchive.updatedAt || `${session.dateStr} ${session.clockText}`,
      }).archive;
      const summary = computeLivePerformanceSummary(merged);
      const currentHoldings = normalizeLiveHeldPositions(
        v10Result.todayOverview.heldPositions
      );
      res.json({
        ok: true,
        archive: merged,
        summary,
        currentHoldings,
        session,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '加载实盘绩效记录失败',
      });
    }
  });

  app.all('/api/intraday-overview', async (req, res) => {
    try {
      const cfg = (
        req.method === 'POST' && req.body && typeof req.body === 'object'
          ? req.body
          : {}
      ) as Partial<BacktestConfig>;
      const result = getCachedOrRunBacktest({
        ...cfg,
        mlLearningEpoch: cfg.mlLearningEpoch ?? getEpochForConfig(cfg),
      });
      const lastIdx = result.series.length - 1;
      const prevPt = result.series[Math.max(0, lastIdx - 1)];
      const live = await fetchTodayIntradayOverview({
        todayOverview: result.todayOverview,
        prevNav: prevPt?.strategyNav ?? 1,
        prevDrawdown: prevPt?.drawdown ?? 0,
        csiPrevNav: prevPt?.csi300Nav ?? 1,
        csiPrevDrawdown: prevPt?.csi300Drawdown ?? 0,
      });
      res.json({
        ok: true,
        date: result.todayOverview.date,
        ...live,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error:
          err instanceof Error ? err.message : 'Intraday overview fetch failed',
      });
    }
  });

  app.post('/api/refresh-market-data', async (req, res) => {
    try {
      const cfg = (req.body?.config || {}) as Partial<BacktestConfig>;
      const syncInfo = await ensureLatestMarketData(true);
      const result = getCachedOrRunBacktest(
        { ...cfg, mlLearningEpoch: cfg.mlLearningEpoch ?? getEpochForConfig(cfg) },
        syncInfo
      );
      res.json({
        ok: !syncInfo.error,
        syncInfo,
        result,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '同步最新真实行情失败',
      });
    }
  });

  app.post('/api/ml-evolve', async (req, res) => {
    try {
      const cfg = (req.body?.config || DEFAULT_BACKTEST_CONFIG) as Partial<BacktestConfig>;
      const sKey = getStrategyKey(cfg);
      const baseEpoch =
        typeof cfg.mlLearningEpoch === 'number' && Number.isFinite(cfg.mlLearningEpoch)
          ? Math.max(1, Math.round(cfg.mlLearningEpoch))
          : mlEpochsByStrategy[sKey];
      const nextEpoch = baseEpoch + 1;
      const syncInfo = await ensureLatestMarketData(false);
      mlEpochsByStrategy[sKey] = nextEpoch;
      const nextCfg = { ...cfg, mlLearningEpoch: nextEpoch };
      lastActiveConfig = nextCfg;
      const result = getCachedOrRunBacktest(nextCfg, syncInfo);
      res.json({
        strategyKey: sKey,
        mlLearningEpoch: nextEpoch,
        mlEpochsByStrategy: { ...mlEpochsByStrategy },
        result,
        mlEvolution: result.mlEvolution,
        mlDimensionAttribution: result.mlDimensionAttribution,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'ML evolution failed',
      });
    }
  });

  app.post('/api/ml-rollback', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        config?: Partial<BacktestConfig>;
        targetEpoch?: number;
        useMlWeights?: boolean;
        useAntiDistressFilter?: boolean;
      };
      const cfg = (body.config || lastActiveConfig || DEFAULT_BACKTEST_CONFIG) as Partial<BacktestConfig>;
      const sKey = getStrategyKey(cfg);
      const targetEpoch =
        typeof body.targetEpoch === 'number' && Number.isFinite(body.targetEpoch)
          ? Math.max(1, Math.round(body.targetEpoch))
          : 1;
      mlEpochsByStrategy[sKey] = targetEpoch;
      const restoredCfg: Partial<BacktestConfig> = {
        ...cfg,
        mlLearningEpoch: targetEpoch,
        ...(typeof body.useMlWeights === 'boolean' ? { useMlWeights: body.useMlWeights } : {}),
        ...(typeof body.useAntiDistressFilter === 'boolean'
          ? { useAntiDistressFilter: body.useAntiDistressFilter }
          : {}),
      };
      lastActiveConfig = restoredCfg;
      const syncInfo = await ensureLatestMarketData(false);
      const result = getCachedOrRunBacktest(restoredCfg, getLastMarketSyncInfo() ?? syncInfo);
      res.json({
        ok: true,
        strategyKey: sKey,
        mlLearningEpoch: targetEpoch,
        mlEpochsByStrategy: { ...mlEpochsByStrategy },
        result,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'ML version rollback failed',
      });
    }
  });

  app.post('/api/screen-full-market', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        options?: Partial<FullMarketScreenOptions>;
        forceRefresh?: boolean;
      };
      const stockDs = getRealStockDataset();
      const localCodes = new Set<string>();
      for (const s of stockDs?.stocks ?? []) {
        localCodes.add(s.code);
        localCodes.add(s.id.toLowerCase());
      }
      const report = await runFullMarketDynamicScreen(
        body.options,
        localCodes,
        Boolean(body.forceRefresh)
      );
      res.json({ ok: true, report });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : '全市场A股动态筛选失败，请稍后重试',
      });
    }
  });

  app.get('/api/daily-logs', (_req, res) => {
    res.json({ logs: dailyRunHistory });
  });

  app.post('/api/daily-run', async (req, res) => {
    try {
      const cfg = (req.body?.config || DEFAULT_BACKTEST_CONFIG) as Partial<BacktestConfig>;
      const sKey = getStrategyKey(cfg);
      const pushTarget = String(req.body?.pushTarget || 'QMT/Ptrade 本地CSV + 控制台');
      const syncInfo = await ensureLatestMarketData(true);
      const baseEpoch =
        typeof cfg.mlLearningEpoch === 'number' && Number.isFinite(cfg.mlLearningEpoch)
          ? Math.max(1, Math.round(cfg.mlLearningEpoch))
          : mlEpochsByStrategy[sKey];
      const nextEpoch = baseEpoch + 1;
      mlEpochsByStrategy[sKey] = nextEpoch;
      const nextCfg = { ...cfg, mlLearningEpoch: nextEpoch };
      lastActiveConfig = nextCfg;
      const result = getCachedOrRunBacktest(nextCfg, syncInfo);

      const entry: DailyPipelineLog = {
        id: `run-${Date.now()}`,
        timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
        marketDate: result.dailyReview.date,
        regime: result.dailyReview.marketRegime,
        crashProb: Number((result.latestCrashProb * 100).toFixed(1)),
        equityExposure: Number((result.latestEquityExposure * 100).toFixed(1)),
        orderCount: result.latestOrders.filter((o) => o.action !== 'HOLD').length,
        cagrPct: Number((result.cagr * 100).toFixed(2)),
        maxDdPct: Number((result.maxDrawdown * 100).toFixed(2)),
        status: `已完成${syncInfo.updated ? '实时行情同步与' : ''}收盘自学习 Epoch ${nextEpoch}`,
        pushTarget,
      };
      dailyRunHistory.unshift(entry);
      if (dailyRunHistory.length > 20) dailyRunHistory.pop();

      res.json({
        entry,
        result,
        logs: dailyRunHistory,
        strategyKey: sKey,
        mlLearningEpoch: nextEpoch,
        mlEpochsByStrategy: { ...mlEpochsByStrategy },
        syncInfo,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Daily run failed',
      });
    }
  });

  app.post('/api/push-webhook', async (req, res) => {
    const { webhookUrl, channel, title, markdown } = req.body || {};
    if (!webhookUrl || typeof webhookUrl !== 'string') {
      res.status(400).json({ error: '请填写有效的 Webhook 推送地址' });
      return;
    }

    const urlChk = isAllowedOutboundUrl(webhookUrl);
    if (!urlChk.ok || !urlChk.url) {
      res.status(400).json({ error: urlChk.error || 'Webhook URL 格式无效，请以 https:// 开头' });
      return;
    }
    const parsedUrl = urlChk.url;

    const payload =
      channel === 'wecom'
        ? { msgtype: 'markdown', markdown: { content: markdown } }
        : channel === 'dingtalk'
          ? { msgtype: 'markdown', markdown: { title: title || 'ApexQuant交易指令', text: markdown } }
          : { msg_type: 'text', content: { text: `${title || 'ApexQuant'}\n${markdown}` } };

    try {
      const resp = await fetch(parsedUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
        body: JSON.stringify(payload),
      });
      res.json({
        ok: resp.ok,
        status: resp.status,
        message: resp.ok
          ? `已成功推送至 ${channel} 通道 (HTTP ${resp.status})`
          : `目标服务器返回 HTTP ${resp.status}`,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : '网络请求失败',
      });
    }
  });

  app.post('/api/strategy-files', (req, res) => {
    const cfg = {
      ...DEFAULT_BACKTEST_CONFIG,
      ...(req.body || {}),
      endDate: getChinaTodayDate(),
    };
    const files = generatePythonStrategyBundle(cfg);
    res.json({ files });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ApexQuant server listening on http://0.0.0.0:${PORT}`);
    // Defer market data & backtest computation to first request so startup binds immediately without blocking event loop or spiking memory.

    // 1-Minute Trading-Hours Auto-Refresh & Live Push Scheduler (09:00-11:35 & 12:55-15:35 CST Mon-Fri)
    setInterval(async () => {
      try {
        const session = getTradingSessionStatus();
        const pushCfg = getInternalPushConfig();

        if (session.inSession && pushCfg.autoRefreshInSession) {
          const out = await runLiveTickCycle();
          if (out.liveSync.pushedTrades > 0 || out.liveSync.pushedOrders > 0) {
            console.log(
              `[LivePush] ${session.dateStr} ${session.clockText} dispatched ${out.liveSync.pushedTrades} trades / ${out.liveSync.pushedOrders} orders`
            );
          }
        }

        // Persist full Tier-2 K-line dataset to disk once after close (15:05-15:15 CST)
        if (
          session.phase === 'post_close_sync' &&
          session.clockText >= '15:05:00' &&
          lastPostCloseDiskSyncDate !== session.dateStr
        ) {
          lastPostCloseDiskSyncDate = session.dateStr;
          const syncInfo = await ensureLatestMarketData(true);
          if (syncInfo.updated) {
            getCachedOrRunBacktest(
              { ...lastActiveConfig, mlLearningEpoch: getEpochForConfig(lastActiveConfig) },
              syncInfo
            );
            console.log(
              `[MarketSync] Post-close full persist updated data to ${syncInfo.latestDate} (+${syncInfo.addedDays} days)`
            );
          }
        }
      } catch (e) {
        console.error('1-minute trading-hours scheduler error:', e);
      }
    }, 60 * 1000);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
