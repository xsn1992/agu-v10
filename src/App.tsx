import { useEffect, useRef, useState } from 'react';
import { Play, RefreshCw } from 'lucide-react';
import { DEFAULT_BACKTEST_CONFIG, getChinaTodayDate } from './quant/constants';
import {
  appendLearningVersion,
  computeVersionDelta,
  deleteVersionSnapshot,
  ensureBaselineVersion,
  getRollbackTargets,
  loadMlVersionState,
  MlVersionStoreState,
  resolveStrategyDisplayName,
  resolveStrategyPresetKey,
  saveMlVersionState,
  setActiveVersion,
} from './quant/mlVersionStore';
import { BacktestConfig, BacktestResult, MlFactorVersion } from './quant/types';
import { OverviewTab } from './components/OverviewTab';
import { FactorsMlTab } from './components/FactorsMlTab';
import { RiskControlTab } from './components/RiskControlTab';
import { TradeLedgerTab } from './components/TradeLedgerTab';
import {
  DailyRunLogItem,
  ExecutionReviewTab,
} from './components/ExecutionReviewTab';
import { StrategyFilesTab } from './components/StrategyFilesTab';
import { LivePerformanceTab } from './components/LivePerformanceTab';

type TabId =
  | 'overview'
  | 'live_performance'
  | 'factors_ml'
  | 'risk_control'
  | 'trades'
  | 'execution'
  | 'strategy_files';

const NAV_ITEMS: Array<{ id: TabId; label: string }> = [
  { id: 'overview', label: '策略总览' },
  { id: 'live_performance', label: '绩效与记录' },
  { id: 'factors_ml', label: '因子与ML' },
  { id: 'risk_control', label: 'ML风控' },
  { id: 'trades', label: '交易明细' },
  { id: 'execution', label: '实盘复盘' },
  { id: 'strategy_files', label: '自动脚本' },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('overview');
  const [config, setConfig] = useState<BacktestConfig>(DEFAULT_BACKTEST_CONFIG);
  const [result, setResult] = useState<BacktestResult | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isUpdating, setIsUpdating] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isDailyRunning, setIsDailyRunning] = useState(false);
  const [isEvolving, setIsEvolving] = useState(false);
  const [isRollingBack, setIsRollingBack] = useState(false);
  const [isRefreshingData, setIsRefreshingData] = useState(false);
  const [runLogs, setRunLogs] = useState<DailyRunLogItem[]>([]);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [bannerTone, setBannerTone] = useState<'success' | 'warning'>('success');
  const [mlVersionState, setMlVersionState] = useState<MlVersionStoreState>(() =>
    loadMlVersionState()
  );
  const fetchSeqRef = useRef(0);
  const latestDataDateRef = useRef<string | null>(null);

  useEffect(() => {
    saveMlVersionState(mlVersionState);
  }, [mlVersionState]);

  const loadBacktest = async (cfg: BacktestConfig, usePost = false) => {
    const seq = ++fetchSeqRef.current;
    if (result) setIsUpdating(true);
    else setIsLoading(true);
    setLoadError(null);

    try {
      const resp = usePost
        ? await fetch('/api/backtest', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(cfg),
          })
        : await fetch('/api/backtest');
      const data = await resp.json();
      if (seq !== fetchSeqRef.current) return;
      if (!resp.ok) {
        throw new Error(data?.error || '无法加载真实行情回测数据');
      }
      const typed = data as BacktestResult;
      setResult(typed);
      latestDataDateRef.current = typed?.dailyReview?.date ?? null;
      setMlVersionState((prev) => ensureBaselineVersion(prev, typed, typed.config ?? cfg));
      if (data?.config) {
        setConfig((prev) => ({
          ...prev,
          endDate: data.config.endDate ?? prev.endDate,
          initialCapital: data.config.initialCapital ?? prev.initialCapital,
          targetVol: data.config.targetVol ?? prev.targetVol,
          crashThreshold: data.config.crashThreshold ?? prev.crashThreshold,
          useMlWeights: data.config.useMlWeights ?? prev.useMlWeights,
          mlLearningEpoch: data.config.mlLearningEpoch ?? prev.mlLearningEpoch,
          useBearShieldEnhancement:
            data.config.useBearShieldEnhancement ?? prev.useBearShieldEnhancement,
          useV3AlphaEnhancement:
            data.config.useV3AlphaEnhancement ?? prev.useV3AlphaEnhancement,
          useV4StockAlpha:
            data.config.useV4StockAlpha ?? prev.useV4StockAlpha,
          useV5CycleAlpha:
            data.config.useV5CycleAlpha ?? prev.useV5CycleAlpha,
          useV8Alpha:
            data.config.useV8Alpha ?? prev.useV8Alpha,
          useV9Alpha:
            data.config.useV9Alpha ?? prev.useV9Alpha,
          useV10Alpha:
            data.config.useV10Alpha ?? prev.useV10Alpha,
          execWindowMode:
            data.config.execWindowMode ?? prev.execWindowMode,
          useChoppyConvergence:
            data.config.useChoppyConvergence ?? prev.useChoppyConvergence,
          choppyAlertThreshold:
            data.config.choppyAlertThreshold ?? prev.choppyAlertThreshold,
          choppyConvergeCap:
            data.config.choppyConvergeCap ?? prev.choppyConvergeCap,
          useAntiDistressFilter:
            data.config.useAntiDistressFilter ?? prev.useAntiDistressFilter,
        }));
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setLoadError(
        err instanceof Error ? err.message : '回测服务暂时不可用，请重试'
      );
    } finally {
      if (seq === fetchSeqRef.current) {
        setIsLoading(false);
        setIsUpdating(false);
      }
    }
  };

  useEffect(() => {
    void loadBacktest(DEFAULT_BACKTEST_CONFIG, false);
    fetch('/api/daily-logs')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.logs) setRunLogs(data.logs);
      })
      .catch(() => {
        // Ignore non-critical log fetch failure
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [activeTab]);

  // Auto-sync real market data when tab regains focus or China trading date advances
  useEffect(() => {
    const checkAndSyncIfNeeded = async () => {
      const todayChina = getChinaTodayDate();
      const loadedDate = latestDataDateRef.current;
      if (loadedDate && loadedDate >= todayChina) return;
      try {
        const resp = await fetch('/api/refresh-market-data', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ config }),
        });
        if (!resp.ok) return;
        const data = await resp.json();
        if (data?.result && data.syncInfo?.updated) {
          setResult(data.result as BacktestResult);
          latestDataDateRef.current = data.result.dailyReview?.date ?? null;
          if (data.result.config?.endDate) {
            setConfig((prev) => ({ ...prev, endDate: data.result.config.endDate }));
          }
          setBannerMessage(
            `已自动同步最新真实日线行情至 ${data.syncInfo.latestDate}（+${data.syncInfo.addedDays} 个交易日）`
          );
        }
      } catch {
        // Ignore silent background sync network errors
      }
    };

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        void checkAndSyncIfNeeded();
      }
    };

    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    const timer = window.setInterval(checkAndSyncIfNeeded, 10 * 60 * 1000);
    return () => {
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.clearInterval(timer);
    };
  }, [config]);

  const handleChangeConfig = (next: Partial<BacktestConfig>) => {
    const prevKey = resolveStrategyPresetKey(config);
    const tentative = { ...config, ...next };
    const nextKey = resolveStrategyPresetKey(tentative);
    // Isolate ML learning epoch per strategy preset so switching v8 <-> v9 <-> v10 never leaks epochs
    if (prevKey !== nextKey && next.mlLearningEpoch === undefined) {
      const savedTarget = getRollbackTargets(mlVersionState, nextKey).active;
      tentative.mlLearningEpoch = savedTarget?.epoch ?? 1;
      if (savedTarget) {
        tentative.useMlWeights = savedTarget.useMlWeights;
        tentative.useAntiDistressFilter = savedTarget.useAntiDistressFilter;
      }
    }
    setConfig(tentative);
    void loadBacktest(tentative, true);
  };

  const handleResetConfig = async () => {
    const reset: BacktestConfig = {
      ...DEFAULT_BACKTEST_CONFIG,
      mlLearningEpoch: 1,
      useAntiDistressFilter: false,
    };
    setConfig(reset);
    setBannerTone('success');
    try {
      const resp = await fetch('/api/ml-rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config: reset,
          targetEpoch: 1,
          useMlWeights: reset.useMlWeights,
          useAntiDistressFilter: false,
        }),
      });
      const data = await resp.json();
      if (resp.ok && data?.result) {
        const typed = data.result as BacktestResult;
        setResult(typed);
        latestDataDateRef.current = typed.dailyReview?.date ?? null;
        setMlVersionState((prev) => ensureBaselineVersion(prev, typed, reset));
        setBannerMessage('已恢复默认 v10.0 出厂基准参数（Epoch 1 · V0 初始基准）');
        return;
      }
    } catch {
      // Fallback to standard backtest reload
    }
    void loadBacktest(reset, true);
  };

  const handleSelfLearnEpoch = async () => {
    setIsEvolving(true);
    setBannerMessage(null);
    try {
      const resp = await fetch('/api/ml-evolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      const data = await resp.json();
      if (resp.ok && data?.result) {
        const typed = data.result as BacktestResult;
        const nextCfg: BacktestConfig = {
          ...config,
          endDate: typed.config?.endDate ?? config.endDate,
          mlLearningEpoch: data.mlLearningEpoch,
        };
        setResult(typed);
        latestDataDateRef.current = typed.dailyReview?.date ?? null;
        setConfig(nextCfg);

        const seeded = result
          ? ensureBaselineVersion(mlVersionState, result, config)
          : mlVersionState;
        const sKey = resolveStrategyPresetKey(nextCfg);
        const { baseline } = getRollbackTargets(seeded, sKey);
        const { state: nextStore, created } = appendLearningVersion(
          seeded,
          typed,
          nextCfg,
          'self_learn'
        );
        const delta = computeVersionDelta(created, baseline);
        setMlVersionState(nextStore);
        if (delta.isDegraded && baseline) {
          setBannerTone('warning');
          setBannerMessage(
            `已生成学习版本 ${created.versionLabel} (Epoch ${created.epoch})：年化 ${created.cagrPct.toFixed(2)}% (${delta.cagrDiffPct >= 0 ? '+' : ''}${delta.cagrDiffPct.toFixed(2)}%) / 回撤 -${created.maxDdPct.toFixed(2)}%，弱于 ${baseline.versionLabel}，可一键撤回`
          );
        } else {
          setBannerTone('success');
          setBannerMessage(
            `已保存学习版本 ${created.versionLabel} (Epoch ${created.epoch}) · 年化 ${created.cagrPct.toFixed(2)}% · 回撤 -${created.maxDdPct.toFixed(2)}% · OOS IC ${created.oosIcAfter.toFixed(4)}`
          );
        }
      }
    } catch {
      setBannerTone('warning');
      setBannerMessage('自学习服务连接失败，请重试');
    } finally {
      setIsEvolving(false);
    }
  };

  const handleRollbackMlVersion = async (target: MlFactorVersion) => {
    setIsRollingBack(true);
    setBannerMessage(null);
    const nextCfg: BacktestConfig = {
      ...config,
      mlLearningEpoch: target.epoch,
      useMlWeights: target.useMlWeights,
      useAntiDistressFilter: target.useAntiDistressFilter,
    };
    try {
      const resp = await fetch('/api/ml-rollback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config: nextCfg,
          targetEpoch: target.epoch,
          useMlWeights: target.useMlWeights,
          useAntiDistressFilter: target.useAntiDistressFilter,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.result) {
        throw new Error(data?.error || '版本回撤失败');
      }
      const typed = data.result as BacktestResult;
      setResult(typed);
      latestDataDateRef.current = typed.dailyReview?.date ?? null;
      setConfig({
        ...nextCfg,
        endDate: typed.config?.endDate ?? nextCfg.endDate,
        mlLearningEpoch: typed.config?.mlLearningEpoch ?? target.epoch,
      });
      setMlVersionState((prev) =>
        setActiveVersion(prev, target.strategyKey, target.id)
      );
      setBannerTone('success');
      setBannerMessage(
        `已恢复 ${resolveStrategyDisplayName(target.strategyKey)} 至 ${target.versionLabel}（Epoch ${target.epoch} · 年化 ${(typed.cagr * 100).toFixed(2)}% · 回撤 -${(typed.maxDrawdown * 100).toFixed(2)}%）`
      );
    } catch (err) {
      setBannerTone('warning');
      setBannerMessage(
        err instanceof Error ? err.message : '版本回撤请求失败，请重试'
      );
    } finally {
      setIsRollingBack(false);
    }
  };

  const handleSaveManualMlVersion = (note?: string) => {
    if (!result) return;
    const seeded = ensureBaselineVersion(mlVersionState, result, config);
    const { state: nextStore, created } = appendLearningVersion(
      seeded,
      result,
      config,
      'manual',
      note
    );
    setMlVersionState(nextStore);
    setBannerTone('success');
    setBannerMessage(
      `已手动保存当前因子参数快照 ${created.versionLabel}（Epoch ${created.epoch} · 年化 ${created.cagrPct.toFixed(2)}%）`
    );
  };

  const handleDeleteMlVersion = (versionId: string) => {
    const sKey = resolveStrategyPresetKey(config);
    setMlVersionState((prev) => deleteVersionSnapshot(prev, sKey, versionId));
  };

  const handleRefreshMarketData = async () => {
    setIsRefreshingData(true);
    setBannerMessage(null);
    try {
      const resp = await fetch('/api/refresh-market-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      const data = await resp.json();
      if (resp.ok && data?.result) {
        setResult(data.result as BacktestResult);
        latestDataDateRef.current = data.result.dailyReview?.date ?? null;
        if (data.result.config?.endDate) {
          setConfig((prev) => ({
            ...prev,
            endDate: data.result.config.endDate,
          }));
        }
        const sync = data.syncInfo;
        if (sync?.error) {
          setBannerMessage(
            `行情源连接受限（${sync.error}），当前展示本地最新真实交易日 ${data.result.dailyReview.date}`
          );
        } else if (sync?.updated) {
          setBannerMessage(
            `已同步新浪财经最新真实行情至 ${sync.latestDate}（新增 ${sync.addedDays} 个交易日，更新 ${sync.updatedEtfs} 只ETF）`
          );
        } else {
          setBannerMessage(
            `当前已是最新真实行情交易日 ${data.result.dailyReview.date}（核验时间 ${getChinaTodayDate()}）`
          );
        }
      } else {
        setBannerMessage(data?.error || '同步最新行情失败，请稍后重试');
      }
    } catch {
      setBannerMessage('行情同步服务连接失败，请检查网络后重试');
    } finally {
      setIsRefreshingData(false);
    }
  };

  const handleTriggerDailyRun = async () => {
    setIsDailyRunning(true);
    setBannerMessage(null);
    try {
      const resp = await fetch('/api/daily-run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          config,
          pushTarget: 'QMT/Ptrade CSV + 复盘报告',
        }),
      });
      const data = await resp.json();
      if (resp.ok && data.logs && data.result) {
        const typed = data.result as BacktestResult;
        const nextCfg: BacktestConfig = {
          ...config,
          endDate: typed.config?.endDate ?? config.endDate,
          mlLearningEpoch:
            typeof data.mlLearningEpoch === 'number'
              ? data.mlLearningEpoch
              : config.mlLearningEpoch,
        };
        setRunLogs(data.logs);
        setResult(typed);
        latestDataDateRef.current = typed.dailyReview?.date ?? null;
        setConfig(nextCfg);
        setMlVersionState((prev) => {
          const seeded = result ? ensureBaselineVersion(prev, result, config) : prev;
          return appendLearningVersion(seeded, typed, nextCfg, 'daily_run').state;
        });
        setBannerTone('success');
        setBannerMessage(
          `已完成 ${data.entry.marketDate} 实时行情校准与收盘复盘，生成 ${data.entry.orderCount} 笔调仓指令（已自动存档学习版本）`
        );
        setActiveTab('execution');
      }
    } catch {
      setBannerMessage('每日收盘闭环执行失败，请重试');
    } finally {
      setIsDailyRunning(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: Single row, 3 zones */}
      <header className="sticky top-0 z-30 bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-3 sm:px-4 md:px-6 h-14 flex items-center justify-between gap-2 md:gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('overview');
            }}
            className="text-sm sm:text-base font-display font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            ApexQuant A股量化
          </a>

          <nav
            className="hidden md:flex items-center gap-4 lg:gap-6"
            aria-label="主功能导航"
          >
            {NAV_ITEMS.map((item) => {
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-4 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'border-blue-700 text-blue-700'
                      : 'border-transparent text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="shrink-0 flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={handleRefreshMarketData}
              disabled={isRefreshingData || isLoading}
              aria-label="同步最新实时行情"
              className="px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isRefreshingData ? 'animate-spin text-blue-700' : ''}`}
              />
              <span className="sm:hidden">{isRefreshingData ? '同步中' : '同步'}</span>
              <span className="hidden sm:inline">
                {isRefreshingData ? '同步行情中...' : '同步最新行情'}
              </span>
            </button>
            <button
              type="button"
              onClick={handleTriggerDailyRun}
              disabled={isDailyRunning || !result}
              className="px-2.5 sm:px-3.5 md:px-4 py-1.5 sm:py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              <span className="sm:hidden">{isDailyRunning ? '运行中' : '运行闭环'}</span>
              <span className="hidden sm:inline">
                {isDailyRunning ? '运行闭环中...' : '运行每日闭环'}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Navigation Strip */}
      <nav
        className="md:hidden bg-white border-b border-slate-200 px-4 flex items-center gap-4 overflow-x-auto"
        aria-label="移动端功能导航"
      >
        {NAV_ITEMS.map((item) => {
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                isActive
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Main Workspace Container */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-6 overflow-x-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h1 className="text-xl font-display font-bold text-slate-900 text-balance">
              2015-2026 A股全市场真实ETF与核心股票混合多因子量化系统
            </h1>
            <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
              {result
                ? `真实日线行情库 (${result.totalEtfCount} 只ETF${result.totalStockCount ? ` + ${result.totalStockCount} 只A股` : ''} · ${result.series.length ? 'T-1入池 ' + result.latestEligibleEtfCount + '只ETF' + (result.latestEligibleStockCount ? ' / ' + result.latestEligibleStockCount + '只个股' : '') : ''}) · 区间 ${config.startDate} 至 ${result.dailyReview.date} · 成交 ${result.tradeSummary.totalTrades} 笔 (T+0 ${result.tradeSummary.tZeroTradeCount} 笔) · 实时校准 ${result.dataGeneratedAt ? result.dataGeneratedAt.slice(0, 10) : getChinaTodayDate()}`
                : '正在自动同步并加载 2015-2026 A股全市场真实日线前复权回测数据...'}
            </p>
          </div>

          {bannerMessage && (
            <div
              role="status"
              className={`text-xs font-medium px-3 py-1.5 rounded-md border ${
                bannerTone === 'warning'
                  ? 'text-amber-900 bg-amber-50 border-amber-300'
                  : 'text-emerald-800 bg-emerald-50 border-emerald-200'
              }`}
            >
              {bannerMessage}
            </div>
          )}
        </div>

        {isLoading && !result ? (
          <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-3">
            <div className="text-sm font-medium text-slate-700">
              正在同步最新行情并运行 2015-2026 真实 A 股全市场 ETF 与核心股票 Walk-Forward 无前视回测...
            </div>
            <div className="text-xs text-slate-500">
              按 T-1 动态筛选全市场 A股股票、A股与 T+0 ETF，正在完成动态事件触发与逐笔成交记账
            </div>
          </div>
        ) : loadError && !result ? (
          <div className="bg-white border border-red-200 rounded-lg p-8 text-center space-y-3">
            <div className="text-sm font-semibold text-red-700">
              真实数据回测加载失败：{loadError}
            </div>
            <button
              type="button"
              onClick={() => loadBacktest(config, false)}
              className="px-4 py-2 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 inline-flex items-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              重新加载回测
            </button>
          </div>
        ) : result ? (
          <>
            {activeTab === 'overview' && (
              <OverviewTab
                result={result}
                config={config}
                onChangeConfig={handleChangeConfig}
                onResetConfig={handleResetConfig}
                isRunning={isUpdating}
                onApplyLiveResult={(nextResult) => {
                  setResult(nextResult);
                  latestDataDateRef.current = nextResult.dailyReview?.date ?? null;
                }}
              />
            )}

            {activeTab === 'live_performance' && (
              <LivePerformanceTab result={result} />
            )}

            {activeTab === 'factors_ml' && (
              <FactorsMlTab
                result={result}
                config={config}
                onChangeConfig={handleChangeConfig}
                onRefitMl={() => loadBacktest(config, true)}
                onSelfLearnEpoch={handleSelfLearnEpoch}
                isEvolving={isEvolving}
                isRollingBack={isRollingBack || isUpdating}
                mlVersionState={mlVersionState}
                onRollbackMlVersion={handleRollbackMlVersion}
                onSaveManualMlVersion={handleSaveManualMlVersion}
                onDeleteMlVersion={handleDeleteMlVersion}
              />
            )}

            {activeTab === 'risk_control' && (
              <RiskControlTab
                result={result}
                config={config}
                onChangeConfig={handleChangeConfig}
              />
            )}

            {activeTab === 'trades' && (
              <TradeLedgerTab
                trades={result.trades}
                summary={result.tradeSummary}
                totalEtfCount={result.totalEtfCount}
                totalStockCount={result.totalStockCount}
                initialCapital={config.initialCapital}
                defaultFixedPrincipal={Boolean(config.useV10Alpha || config.useV9Alpha)}
                realLotPrincipalMode={Boolean(result.todayOverview.realLotPrincipalMode)}
                navSeries={result.series}
                versionLabel={
                  config.useV10Alpha && config.useV4StockAlpha && config.useV3AlphaEnhancement
                    ? 'v10.0 零前视10万实盘Alpha'
                    : config.useV9Alpha && config.useV4StockAlpha && config.useV3AlphaEnhancement
                      ? 'v9.0 10万专注实盘Alpha'
                      : 'v8.0 旗舰多引擎Alpha'
                }
              />
            )}

            {activeTab === 'execution' && (
              <ExecutionReviewTab
                result={result}
                runLogs={runLogs}
                onTriggerDailyRun={handleTriggerDailyRun}
                isDailyRunning={isDailyRunning}
              />
            )}

            {activeTab === 'strategy_files' && (
              <StrategyFilesTab config={config} />
            )}
          </>
        ) : null}
      </main>

      <footer className="border-t border-slate-200 bg-white mt-8">
        <div className="max-w-[1440px] mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500">
          <span>
            ApexQuant 中国A股全市场真实ETF量化平台 · 严格 T-1 动态防前视筛选
          </span>
          {result && (
            <span className="font-mono tabular-nums">
              策略年化 {result.cagr >= 0 ? '+' : ''}
              {(result.cagr * 100).toFixed(2)}% (沪深300 {result.csi300Cagr >= 0 ? '+' : ''}
              {(result.csi300Cagr * 100).toFixed(2)}%) · 最大回撤 -
              {(result.maxDrawdown * 100).toFixed(2)}% · Calmar {result.calmar.toFixed(2)}
            </span>
          )}
        </div>
      </footer>
    </div>
  );
}
