import fs from 'node:fs';
import path from 'node:path';
import {
  STRATEGY_V8_CONFIG,
  STRATEGY_V9_CONFIG,
  STRATEGY_V10_CONFIG,
} from '../src/quant/constants';
import { runBacktest } from '../src/quant/backtestEngine';
import { getRealMarketDataset, getStockShardFreshnessStats } from '../src/quant/marketData';
import {
  syncLiveBatchQuotesForUniverse,
  syncRealMarketDataToLatest,
} from '../src/quant/realDataUpdater';
import {
  getChinaClockParts,
  getTradingSessionStatus,
  isWithinGithubCatchupWindow,
  resolveAShareTradingDayStatus,
} from '../src/quant/tradingSession';
import {
  buildScaledHoldingPnlMap,
  scaleOrdersForPrincipal,
  scaleTradeRecordForPrincipal,
  shouldDefaultFixedPrincipal,
} from '../src/quant/livePrincipalSizing';
import {
  createEmptyLiveArchive,
  DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
  normalizeLiveHeldPositions,
  upsertArchiveFromBacktest,
} from '../src/quant/liveHistoryStore';
import { LiveRunAuditEntry, V9LiveHistoryArchive } from '../src/quant/types';
import {
  detectAndPushNewTradeSignals,
  dispatchToEnabledChannels,
  exportDispatchedTradeKeys,
  getInternalPushConfig,
  importDispatchedTradeKeys,
  PushPortfolioStats,
} from '../server/pushService';

interface PushStateFile {
  dispatchedKeys: string[];
  lastSummaryDate?: string;
}

const DEFAULT_ARCHIVE_PATH = path.resolve(
  process.cwd(),
  'src/quant/data/v10LiveHistory.json'
);

function resolveStrategyTarget() {
  const raw = (process.env.STRATEGY_VERSION || 'v10').trim().toLowerCase();
  if (raw === 'v8') {
    return {
      shortTag: 'V8',
      label: 'v8.0 旗舰多引擎Alpha',
      config: STRATEGY_V8_CONFIG,
    };
  }
  if (raw === 'v9') {
    return {
      shortTag: 'V9',
      label: 'v9.0 10万专注实盘Alpha',
      config: STRATEGY_V9_CONFIG,
    };
  }
  return {
    shortTag: 'V10',
    label: 'V10无前视',
    config: STRATEGY_V10_CONFIG,
  };
}

function parseBoolEnv(val: string | undefined): boolean {
  if (!val) return false;
  return ['1', 'true', 'yes'].includes(val.trim().toLowerCase());
}

function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 1) return email ? '***' : '(unset)';
  return `${email.slice(0, 2)}***${email.slice(at)}`;
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

/**
 * Returns milliseconds until the next CST minute boundary (hh:mm:02) inside the target day.
 * If already at/past the target minute, returns 0.
 */
function msUntilCstMinute(targetMinutesOfDay: number, offsetSec = 2): number {
  const now = new Date();
  const { minutesOfDay, clockText } = getChinaClockParts(now);
  const currentSec = Number(clockText.slice(6, 8)) || 0;
  const currentTotalSec = minutesOfDay * 60 + currentSec;
  const targetTotalSec = targetMinutesOfDay * 60 + offsetSec;
  const diffSec = targetTotalSec - currentTotalSec;
  return diffSec > 0 ? diffSec * 1000 : 0;
}

/**
 * Computes the next exact 5-minute CST wall-clock tick (:00, :05, ..., :55 + 2s buffer).
 */
function msUntilNext5MinTick(): { waitMs: number; nextMinuteOfDay: number } {
  const now = new Date();
  const { minutesOfDay, clockText } = getChinaClockParts(now);
  const sec = Number(clockText.slice(6, 8)) || 0;
  const nextBucket = (Math.floor(minutesOfDay / 5) + 1) * 5;
  const waitSec = (nextBucket * 60 + 2) - (minutesOfDay * 60 + sec);
  return { waitMs: Math.max(1000, waitSec * 1000), nextMinuteOfDay: nextBucket };
}

function loadPushState(statePath: string): PushStateFile {
  try {
    if (fs.existsSync(statePath)) {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Partial<PushStateFile>;
      return {
        dispatchedKeys: Array.isArray(raw.dispatchedKeys) ? raw.dispatchedKeys : [],
        lastSummaryDate: typeof raw.lastSummaryDate === 'string' ? raw.lastSummaryDate : undefined,
      };
    }
  } catch {
    // Ignore corrupted state file cleanly
  }
  return { dispatchedKeys: [] };
}

function savePushState(statePath: string, state: PushStateFile): void {
  const dir = path.dirname(statePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${statePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, statePath);
}

function loadLiveArchive(archivePath: string): V9LiveHistoryArchive {
  try {
    if (fs.existsSync(archivePath)) {
      const raw = JSON.parse(fs.readFileSync(archivePath, 'utf8')) as V9LiveHistoryArchive;
      if (raw && Array.isArray(raw.trades) && Array.isArray(raw.dailySnapshots)) {
        return raw;
      }
    }
  } catch {
    // Ignore corrupted archive cleanly
  }
  return createEmptyLiveArchive();
}

function saveLiveArchive(archivePath: string, archive: V9LiveHistoryArchive): void {
  const dir = path.dirname(archivePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmp = `${archivePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(archive, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, archivePath);
}

async function runSingleTick(opts: {
  forceRun: boolean;
  syncDailyHistory: boolean;
  pushDailySummary: boolean;
  dryRun: boolean;
  statePath: string;
  archivePath: string;
  strategy: ReturnType<typeof resolveStrategyTarget>;
}): Promise<{
  pushedTrades: number;
  pushedOrders: number;
  dailySummarySent: boolean;
  nonTradingDay?: boolean;
}> {
  const {
    forceRun,
    syncDailyHistory,
    pushDailySummary,
    dryRun,
    statePath,
    archivePath,
    strategy,
  } = opts;

  const session = getTradingSessionStatus();
  const inGithubWindow = isWithinGithubCatchupWindow();
  // Persist closing daily K-lines starting 15:05 CST (+ queue catch-up up to 18:30 CST)
  const isPostCloseSyncClockWindow =
    session.isWeekday &&
    session.clockText >= '15:05:00' &&
    session.clockText <= '18:30:00';
  // Dedicated 16:00 CST daily closing summary window (+ queue catch-up up to 18:30 CST)
  const isDailySummaryClockWindow =
    session.isWeekday &&
    session.clockText >= '15:58:00' &&
    session.clockText <= '18:30:00';
  const shouldSyncDailyHistory = syncDailyHistory || isPostCloseSyncClockWindow;
  const shouldPushDailySummary = pushDailySummary || isDailySummaryClockWindow;

  console.log(
    `[AV10] CST=${session.dateStr} ${session.clockText} | phase=${session.phase} | inCronWindow=${inGithubWindow} | strategy=${strategy.shortTag} | force=${forceRun}`
  );

  if (!inGithubWindow && !forceRun && !shouldSyncDailyHistory && !shouldPushDailySummary) {
    console.log('[AV10] Outside Mon-Fri 09:30-11:30 / 13:00-15:05 / 16:00 CST window; skipping.');
    return { pushedTrades: 0, pushedOrders: 0, dailySummarySent: false };
  }

  const pushCfg = getInternalPushConfig();
  const hasChannel =
    pushCfg.webhookEnabled ||
    pushCfg.dingtalkEnabled ||
    pushCfg.feishuEnabled ||
    pushCfg.emailEnabled;
  console.log(
    `[AV10] Channels: email=${pushCfg.emailEnabled} (${pushCfg.smtpHost}:${pushCfg.smtpPort} ${maskEmail(pushCfg.smtpUser)} -> ${maskEmail(pushCfg.emailTo)}), dingtalk=${pushCfg.dingtalkEnabled}, feishu=${pushCfg.feishuEnabled}, webhook=${pushCfg.webhookEnabled}`
  );
  if (!hasChannel && !dryRun) {
    console.log(
      '[AV10] Warning: No notification channel enabled in secrets. Computing signals without dispatching.'
    );
  }

  const state = loadPushState(statePath);
  const existingArchive = loadLiveArchive(archivePath);

  // Merge deduplication keys from both Actions cache and Git-committed ledger so cache misses never cause duplicates
  importDispatchedTradeKeys([
    ...state.dispatchedKeys,
    ...(existingArchive.dispatchedKeys ?? []),
  ]);
  const knownLastSummaryDate = state.lastSummaryDate || existingArchive.lastSummarySentDate;

  const dsMeta = getRealMarketDataset();
  const dsLatestDate = dsMeta.dates[dsMeta.dates.length - 1] || '';
  const stockFreshness = getStockShardFreshnessStats();
  const hasStaleStockShards = stockFreshness.staleRecentStocks > 5;
  const calendarGapDays =
    dsLatestDate && session.dateStr
      ? Math.round(
          (Date.parse(`${session.dateStr}T00:00:00Z`) -
            Date.parse(`${dsLatestDate}T00:00:00Z`)) /
            86400000
        )
      : 999;
  const maxAllowedGap = session.weekday === 1 ? 3 : 1;
  const needsAutoHeal =
    (session.isWeekday && calendarGapDays > maxAllowedGap) || hasStaleStockShards;
  const isPostCloseSyncWindow =
    isPostCloseSyncClockWindow && dsLatestDate < session.dateStr;

  if (shouldSyncDailyHistory || needsAutoHeal || isPostCloseSyncWindow) {
    if (hasStaleStockShards && !shouldSyncDailyHistory) {
      console.log(
        `[AV10] Stock shards lag behind ${dsLatestDate} (${stockFreshness.staleRecentStocks} active stocks missing); auto-healing all stock shards...`
      );
    } else if (needsAutoHeal && !shouldSyncDailyHistory) {
      console.log(
        `[AV10] Daily dataset (${dsLatestDate}) lags behind ${session.dateStr}; auto-healing missing historical daily K-lines...`
      );
    } else if (isPostCloseSyncWindow && !syncDailyHistory) {
      console.log(
        `[AV10] Post-close window (${session.clockText} CST) reached; persisting closing daily K-lines for ${session.dateStr}...`
      );
    }
    const histSync = await syncRealMarketDataToLatest({
      force: shouldSyncDailyHistory || isPostCloseSyncWindow,
      minCheckIntervalMs: 0,
    });
    console.log(
      `[AV10] Daily K-line sync: updated=${histSync.updated}, latestDate=${histSync.latestDate}, addedDays=${histSync.addedDays}`
    );
  }

  const liveQuote = await syncLiveBatchQuotesForUniverse([]);
  console.log(
    `[AV10] Live quotes (${liveQuote.source}): updated=${liveQuote.updated}, quotes=${liveQuote.totalQuotes}, marketTime=${liveQuote.marketDate} ${liveQuote.marketTime}, elapsed=${liveQuote.elapsedMs}ms`
  );

  // Second-layer trading-day guard: on an A-share holiday the live index quote date
  // remains the previous trading day. Skip the whole tick so no signals/summaries fire.
  if (
    session.isWeekday &&
    liveQuote.ok &&
    liveQuote.marketDate &&
    liveQuote.marketDate < session.dateStr
  ) {
    console.log(
      `[AV10] 实时行情最新交易日为 ${liveQuote.marketDate}，早于今日 ${session.dateStr} CST；判定今日非 A 股交易日，跳过本次任务。`
    );
    return {
      pushedTrades: 0,
      pushedOrders: 0,
      dailySummarySent: false,
      nonTradingDay: true,
    };
  }

  const result = runBacktest(strategy.config);
  const marketDate = result.dailyReview.date;
  const prevMarketDate =
    result.series.length >= 2
      ? result.series[result.series.length - 2].date
      : marketDate;
  const lookbackDates =
    (state.dispatchedKeys.length > 0 || (existingArchive.dispatchedKeys?.length ?? 0) > 0) &&
    prevMarketDate !== marketDate
      ? [prevMarketDate, marketDate]
      : [marketDate];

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
    Math.round(
      (principalRmb * (result.todayOverview.cashExposurePct ?? 0)) / 100
    )
  );

  const portfolioStats: PushPortfolioStats = {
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
  };

  console.log(
    `[AV10] ${strategy.shortTag} (${marketDate}): CAGR=${(result.cagr * 100).toFixed(2)}%, MaxDD=-${(result.maxDrawdown * 100).toFixed(2)}%, Equity=${(result.latestEquityExposure * 100).toFixed(1)}%, Principal=¥${Math.round(portfolioStats.totalEquityRmb ?? principalRmb).toLocaleString()}, Holdings=${cleanHeldPositions.map((p) => `${p.code}:${p.shares}股/${p.weightPct.toFixed(1)}%`).join(', ')}`
  );

  let pushedTrades = 0;
  let pushedOrders = 0;
  let dailySummarySent = false;

  if (!dryRun) {
    const pushRes = await detectAndPushNewTradeSignals({
      strategyLabel: strategy.label,
      marketDate,
      lookbackDates,
      trades: scaledTrades,
      orders: scaledOrders,
      portfolioStats,
    });
    pushedTrades = pushRes.pushedTrades;
    pushedOrders = pushRes.pushedOrders;
    console.log(
      `[AV10] Signal check: pushedTrades=${pushedTrades}, pushedOrders=${pushedOrders}, results=${JSON.stringify(pushRes.results)}`
    );

    const canSendDailySummary =
      shouldPushDailySummary &&
      (forceRun ||
        (knownLastSummaryDate !== marketDate && marketDate === session.dateStr));

    // Send 16:00 daily summary even if intraday trades already dispatched earlier that day
    if (canSendDailySummary) {
      const summaryRes = await dispatchToEnabledChannels({
        strategyLabel: strategy.label,
        marketDate,
        trades: scaledTrades.filter((t) => t.date === marketDate),
        orders: scaledOrders,
        triggerSource: forceRun && !isDailySummaryClockWindow ? 'manual_test' : 'auto_live',
        summaryMode: 'daily_1600_summary',
        portfolioStats,
      });
      console.log(
        `[AV10] 16:00 Daily summary dispatch: sentCount=${summaryRes.sentCount}, results=${JSON.stringify(summaryRes.results)}`
      );
      if (summaryRes.sentCount > 0) {
        dailySummarySent = true;
        state.lastSummaryDate = marketDate;
      }
    }
  } else {
    console.log('[AV10] DRY_RUN=1 set, skipping outbound channel dispatch.');
  }

  const todayTradesCount = scaledTrades.filter((t) => t.date === marketDate).length;
  const runStatus: LiveRunAuditEntry['status'] =
    pushedTrades > 0
      ? 'pushed_trade'
      : dailySummarySent
        ? 'pushed_summary'
        : pushedOrders > 0
          ? 'pushed_order'
          : 'checked_hold';

  const runLog: LiveRunAuditEntry = {
    runId: `run-${process.env.GITHUB_RUN_ID || Date.now()}`,
    runAtCst: `${session.dateStr} ${session.clockText}`,
    marketDate,
    clockText: session.clockText,
    source: process.env.GITHUB_ACTIONS ? 'github_actions' : 'server_live',
    status: runStatus,
    quotesUpdated: liveQuote.updated,
    tradesDetected: todayTradesCount,
    pushedTrades,
    pushedOrders,
    dailySummarySent,
    note:
      pushedTrades > 0
        ? `成交 ${pushedTrades} 笔并已即时推送邮箱（附 ${cleanHeldPositions.length} 只实盘持仓）`
        : dailySummarySent
          ? `16:00 每日持仓与交易汇总已发送（当日成交 ${todayTradesCount} 笔 · 持仓 ${cleanHeldPositions.length} 只）`
          : pushedOrders > 0
            ? `调仓指令已发送 ${pushedOrders} 笔`
            : `监控正常 · 当日暂持仓 ${cleanHeldPositions.length} 只，未触发新买卖`,
  };

  const nextDispatchedKeys = exportDispatchedTradeKeys(500);
  const archiveUpdate = upsertArchiveFromBacktest(existingArchive, {
    result,
    sinceDate: DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
    recordedAtCst: `${session.dateStr} ${session.clockText}`,
    runLog,
    lastSummarySentDate: dailySummarySent
      ? marketDate
      : existingArchive.lastSummarySentDate,
    dispatchedKeys: nextDispatchedKeys,
  });

  // Always commit/update archive when trades added, snapshot updated, summary sent, or explicit run
  const shouldPersistArchive =
    archiveUpdate.addedTrades.length > 0 ||
    archiveUpdate.snapshotUpdated ||
    dailySummarySent ||
    pushedTrades > 0 ||
    pushedOrders > 0 ||
    forceRun ||
    isPostCloseSyncClockWindow ||
    existingArchive.trades.length === 0;

  if (shouldPersistArchive) {
    saveLiveArchive(archivePath, archiveUpdate.archive);
    console.log(
      `[AV10] Saved trade archive (${archivePath}): trades=${archiveUpdate.archive.trades.length} (+${archiveUpdate.addedTrades.length}), snapshots=${archiveUpdate.archive.dailySnapshots.length}, runLogs=${archiveUpdate.archive.runLogs.length}`
    );
  }

  state.dispatchedKeys = nextDispatchedKeys;
  savePushState(statePath, state);
  return { pushedTrades, pushedOrders, dailySummarySent };
}

async function main() {
  const forceRun = parseBoolEnv(process.env.FORCE_RUN);
  const syncDailyHistory = parseBoolEnv(process.env.SYNC_DAILY_HISTORY);
  const pushDailySummary = parseBoolEnv(process.env.PUSH_DAILY_SUMMARY);
  const sessionLoop = parseBoolEnv(process.env.SESSION_LOOP);
  const waitUntil1600 = parseBoolEnv(process.env.WAIT_UNTIL_1600);
  const dryRun = parseBoolEnv(process.env.DRY_RUN);
  const strategy = resolveStrategyTarget();
  const statePath = path.resolve(
    process.cwd(),
    process.env.PUSH_STATE_FILE || '.apexquant-push-state.json'
  );
  const archivePath = path.resolve(
    process.cwd(),
    process.env.LIVE_HISTORY_FILE || DEFAULT_ARCHIVE_PATH
  );

  // Trading-day guard: skip weekends and A-share statutory holidays for every mode
  // (single / session / summary), regardless of how the workflow was triggered.
  const tradingDay = await resolveAShareTradingDayStatus();
  if (!tradingDay.isTradingDay) {
    console.log(
      `[AV10] ${tradingDay.dateStr} ${tradingDay.clockText} CST 非 A 股交易日（${tradingDay.detail}，来源=${tradingDay.source}）；跳过本次任务。`
    );
    return;
  }
  if (!tradingDay.confirmed) {
    console.warn(
      `[AV10] 交易日校验未确认（${tradingDay.detail}）；暂按工作日继续，盘中将以实时行情日期二次校验。`
    );
  } else {
    console.log(
      `[AV10] ${tradingDay.dateStr} 为 A 股交易日（来源=${tradingDay.source}，${tradingDay.detail}）。`
    );
  }

  // Pre-warmed 16:00 CST daily summary mode (absorbs GitHub cron startup delay)
  if (waitUntil1600) {
    const startClock = getChinaClockParts();
    if (!startClock.weekday || startClock.weekday > 5) {
      console.log('[AV10] Weekend; skipping 16:00 summary wait.');
      return;
    }
    const waitMs = msUntilCstMinute(16 * 60, 2);
    if (waitMs > 0) {
      console.log(
        `[AV10] Pre-warmed for 16:00 CST summary (current ${startClock.clockText}); sleeping ${(waitMs / 1000).toFixed(0)}s...`
      );
      await sleep(waitMs);
    }
    await runSingleTick({
      forceRun: false,
      syncDailyHistory: true,
      pushDailySummary: true,
      dryRun,
      statePath,
      archivePath,
      strategy,
    });
    return;
  }

  // Pre-warmed intra-session daemon loop (exact 5-min CST ticks: 09:30-11:30 / 13:00-15:05)
  if (sessionLoop) {
    const init = getChinaClockParts();
    if (init.weekday < 1 || init.weekday > 5) {
      console.log('[AV10] Weekend; skipping session loop.');
      return;
    }
    const isMorning = init.minutesOfDay < 12 * 60;
    const sessionStart = isMorning ? 9 * 60 + 30 : 13 * 60;
    const sessionEnd = isMorning ? 11 * 60 + 30 : 15 * 60 + 5;
    console.log(
      `[AV10] Session daemon started at ${init.dateStr} ${init.clockText} CST (target ${isMorning ? '09:30-11:30' : '13:00-15:05'}, exact 5-min wall-clock ticks).`
    );

    // Pre-warm dataset in memory before market open so first tick fires within ~1-2s!
    getRealMarketDataset();
    if (init.minutesOfDay < sessionStart) {
      const preWait = msUntilCstMinute(sessionStart, 2);
      console.log(`[AV10] Pre-warmed dataset; sleeping ${(preWait / 1000).toFixed(0)}s until open...`);
      await sleep(preWait);
    }

    let consecutiveNonTradingTicks = 0;
    while (true) {
      const nowParts = getChinaClockParts();
      if (nowParts.minutesOfDay > sessionEnd + 1) {
        console.log(`[AV10] Reached end of session (${nowParts.clockText} CST); exiting daemon cleanly.`);
        break;
      }
      try {
        const tickResult = await runSingleTick({
          forceRun: false,
          syncDailyHistory: !isMorning && nowParts.minutesOfDay >= 15 * 60 + 5,
          pushDailySummary: false,
          dryRun,
          statePath,
          archivePath,
          strategy,
        });
        if (tickResult.nonTradingDay) {
          consecutiveNonTradingTicks += 1;
          console.log(
            `[AV10] Live-quote guard flagged non-trading day (${consecutiveNonTradingTicks}/2).`
          );
          if (consecutiveNonTradingTicks >= 2) {
            console.log(
              `[AV10] Confirmed non-trading day after ${consecutiveNonTradingTicks} consecutive ticks; exiting session daemon cleanly.`
            );
            return;
          }
        } else {
          consecutiveNonTradingTicks = 0;
        }
      } catch (tickErr) {
        console.error(`[AV10] Tick error at ${nowParts.clockText} CST (will retry next 5-min mark):`, tickErr);
      }

      const afterParts = getChinaClockParts();
      if (afterParts.minutesOfDay >= sessionEnd) {
        console.log(`[AV10] Final session tick complete (${afterParts.clockText} CST); exiting cleanly.`);
        break;
      }
      const { waitMs, nextMinuteOfDay } = msUntilNext5MinTick();
      if (nextMinuteOfDay > sessionEnd) {
        const finalWait = msUntilCstMinute(sessionEnd, 2);
        if (finalWait <= 0) break;
        await sleep(finalWait);
      } else {
        console.log(`[AV10] Next exact 5-min tick in ${(waitMs / 1000).toFixed(1)}s...`);
        await sleep(waitMs);
      }
    }
    return;
  }

  // Single-shot mode (workflow_dispatch / watchdog failover)
  await runSingleTick({
    forceRun,
    syncDailyHistory,
    pushDailySummary,
    dryRun,
    statePath,
    archivePath,
    strategy,
  });
}

main().catch((err) => {
  console.error('[AV10] Fatal error:', err);
  process.exit(1);
});
