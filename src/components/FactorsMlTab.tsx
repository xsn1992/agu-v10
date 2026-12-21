import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Download,
  Globe,
  History,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { FACTOR_KEYS, FACTOR_LABELS } from '../quant/constants';
import {
  buildLiveTwapOrders,
  buildLiveTwapOrdersCsv,
  buildScreenerCsv,
  DEFAULT_FULL_MARKET_SCREEN_OPTIONS,
} from '../quant/fullMarketScreener';
import {
  computeVersionDelta,
  getRollbackTargets,
  MlVersionStoreState,
  resolveStrategyDisplayName,
  resolveStrategyPresetKey,
} from '../quant/mlVersionStore';
import {
  BacktestConfig,
  BacktestResult,
  FullMarketScreenOptions,
  FullMarketScreenReport,
  MlFactorVersion,
} from '../quant/types';
import {
  CumulativeAttributionChart,
  FactorEvolutionChart,
  OosIcEvolutionChart,
  QuintileBarChart,
} from './QuantCharts';

interface FactorsMlTabProps {
  result: BacktestResult;
  config: BacktestConfig;
  onChangeConfig: (next: Partial<BacktestConfig>) => void;
  onRefitMl: () => void;
  onSelfLearnEpoch: () => void;
  isEvolving: boolean;
  isRollingBack: boolean;
  mlVersionState: MlVersionStoreState;
  onRollbackMlVersion: (version: MlFactorVersion) => void;
  onSaveManualMlVersion: (note?: string) => void;
  onDeleteMlVersion: (versionId: string) => void;
}

const TRIGGER_LABELS: Record<MlFactorVersion['trigger'], string> = {
  baseline: '初始基准',
  self_learn: '增量自学习',
  daily_run: '每日收盘闭环',
  manual: '手动快照',
};

export const FactorsMlTab: React.FC<FactorsMlTabProps> = ({
  result,
  config,
  onChangeConfig,
  onRefitMl,
  onSelfLearnEpoch,
  isEvolving,
  isRollingBack,
  mlVersionState,
  onRollbackMlVersion,
  onSaveManualMlVersion,
  onDeleteMlVersion,
}) => {
  const attr = result.attribution;
  const mlDim = result.mlDimensionAttribution;
  const evo = result.mlEvolution;
  const strategyKey = resolveStrategyPresetKey(config);
  const strategyLabel = resolveStrategyDisplayName(strategyKey);
  const versionList = mlVersionState.byStrategy[strategyKey] ?? [];
  const { baseline, previous, active } = getRollbackTargets(
    mlVersionState,
    strategyKey
  );
  const activeDeltaVsBase = active ? computeVersionDelta(active, baseline) : null;
  const activeDeltaVsPrev = active ? computeVersionDelta(active, previous) : null;
  const showDegradationAlert = Boolean(
    active &&
      baseline &&
      active.id !== baseline.id &&
      (activeDeltaVsBase?.isDegraded || activeDeltaVsPrev?.isDegraded)
  );

  // Full-market live 5,200+ A-share screener local state
  const [screenOpts, setScreenOpts] = useState<FullMarketScreenOptions>(
    DEFAULT_FULL_MARKET_SCREEN_OPTIONS
  );
  const [screenReport, setScreenReport] =
    useState<FullMarketScreenReport | null>(null);
  const [screenBucket, setScreenBucket] = useState<'SM' | 'NH'>('SM');
  const [isScanningMarket, setIsScanningMarket] = useState(false);
  const [screenError, setScreenError] = useState<string | null>(null);
  const [showTwapOrders, setShowTwapOrders] = useState(false);
  const [twapBudgetPct, setTwapBudgetPct] = useState<number>(42);

  const liveTwapOrders = useMemo(() => {
    if (!screenReport) return [];
    const rows =
      screenBucket === 'SM' ? screenReport.smTop : screenReport.nhTop;
    const effectiveBudget =
      screenBucket === 'NH'
        ? Number((twapBudgetPct * 0.55).toFixed(1))
        : twapBudgetPct;
    return buildLiveTwapOrders(rows, {
      capitalRmb: config.initialCapital,
      targetStockBudgetPct: effectiveBudget,
      sleeve: screenBucket,
      topN: screenBucket === 'SM' ? 7 : 10,
      maxGapPct: 0.025,
      commissionRate: config.commissionRate,
      slippageRate: config.slippageRate,
    });
  }, [
    screenReport,
    screenBucket,
    twapBudgetPct,
    config.initialCapital,
    config.commissionRate,
    config.slippageRate,
  ]);

  const handleRunFullMarketScreen = async (forceRefresh = false) => {
    setIsScanningMarket(true);
    setScreenError(null);
    try {
      const resp = await fetch('/api/screen-full-market', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ options: screenOpts, forceRefresh }),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok || !data?.report) {
        throw new Error(data?.error || '全市场A股动态筛选失败，请稍后重试');
      }
      setScreenReport(data.report as FullMarketScreenReport);
    } catch (err) {
      setScreenError(
        err instanceof Error ? err.message : '全市场实时扫描请求失败'
      );
    } finally {
      setIsScanningMarket(false);
    }
  };

  const handleExportScreenerCsv = () => {
    if (!screenReport) return;
    const rows =
      screenBucket === 'SM' ? screenReport.smTop : screenReport.nhTop;
    const csv = buildScreenerCsv(rows, screenBucket);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `apexquant_full_market_${screenBucket.toLowerCase()}_${screenReport.scannedAt.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportLiveTwapCsv = () => {
    if (!screenReport || liveTwapOrders.length === 0) return;
    const csv = buildLiveTwapOrdersCsv(liveTwapOrders, screenReport.scannedAt);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `apexquant_${strategyKey}_twap_orders_${screenBucket.toLowerCase()}_${screenReport.scannedAt.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const attrBars = [
    {
      label: '行业轮动配置效应 (Allocation)',
      val: attr.allocationEffect,
      color: 'bg-blue-700',
    },
    {
      label: '板块内多因子选股 Alpha (Selection)',
      val: attr.selectionEffect,
      color: 'bg-emerald-600',
    },
    {
      label: 'ML择时与国债黄金切换 (Timing)',
      val: attr.timingDefenseEffect,
      color: 'bg-indigo-600',
    },
    {
      label: 'A股印花税/佣金/滑点摩擦 (Cost)',
      val: attr.transactionCostDrag,
      color: 'bg-red-600',
    },
  ];
  const maxAttr = Math.max(1, ...attrBars.map((b) => Math.abs(b.val)));

  const [etfQuery, setEtfQuery] = useState('');
  const [etfFilter, setEtfFilter] = useState<'all' | 'held' | 'eligible' | 'hedge'>('all');
  const [etfPage, setEtfPage] = useState(1);
  const pageSize = 25;

  const filteredEtfs = useMemo(() => {
    const q = etfQuery.trim().toLowerCase();
    return result.etfUniverse.filter((item) => {
      if (etfFilter === 'held' && item.latestTargetWeight <= 0) return false;
      if (etfFilter === 'eligible' && !item.isEligibleNow) return false;
      if (etfFilter === 'hedge' && !item.isHedge) return false;
      if (
        q &&
        !item.code.toLowerCase().includes(q) &&
        !item.name.toLowerCase().includes(q) &&
        !item.sector.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [result.etfUniverse, etfQuery, etfFilter]);

  const totalEtfPages = Math.max(1, Math.ceil(filteredEtfs.length / pageSize));
  const safeEtfPage = Math.min(etfPage, totalEtfPages);
  const pagedEtfs = filteredEtfs.slice(
    (safeEtfPage - 1) * pageSize,
    safeEtfPage * pageSize
  );

  return (
    <div className="space-y-6">
      {/* Header & Walk-forward Re-fit / Self-Learning Controls */}
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            动量与波动率多因子进化 · 在线机器学习自适应系统
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            无固定周期约束：仅使用 T-5 及之前已实现收益率无重叠拟合 L2 Ridge 权重并在线更新 Meta-Learner 与危机分类器梯度。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() =>
              onChangeConfig({ useMlWeights: !config.useMlWeights })
            }
            className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              config.useMlWeights
                ? 'bg-blue-50 border-blue-200 text-blue-800'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            模式: {config.useMlWeights ? 'ML自适应权重' : '固定先验权重'}
          </button>

          <button
            type="button"
            onClick={onRefitMl}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            触发滚动重训校验
          </button>

          <button
            type="button"
            onClick={onSelfLearnEpoch}
            disabled={isEvolving || isRollingBack}
            data-testid="ml-self-learn-btn"
            className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {isEvolving
              ? '增量学习进化中...'
              : `执行增量自学习 (Epoch ${evo.epoch})`}
          </button>
        </div>
      </div>

      {/* PANEL 0A: Factor & ML Learning Version History & One-Click Rollback */}
      <section
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        data-testid="ml-version-history-panel"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <History className="w-4 h-4 text-blue-700 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900">
                因子学习版本管理与一键回撤（V0 / V1 / V2 / V3 ...）
              </h3>
              <span className="text-[11px] font-mono font-medium text-blue-800 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-sm">
                {strategyLabel} · 独立版本库
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              每次执行增量自学习或每日收盘闭环自动存档新版本（本地持久化），v8 / v9 / v10 迭代轮次相互隔离；若学习后收益下降或回撤扩大，可随时一键恢复任意历史版本。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => previous && onRollbackMlVersion(previous)}
              disabled={!previous || isRollingBack || isEvolving}
              data-testid="ml-rollback-prev-btn"
              className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              撤回上一版{previous ? ` (${previous.versionLabel})` : ''}
            </button>

            <button
              type="button"
              onClick={() => baseline && onRollbackMlVersion(baseline)}
              disabled={
                !baseline ||
                active?.id === baseline.id ||
                isRollingBack ||
                isEvolving
              }
              data-testid="ml-rollback-v0-btn"
              className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 disabled:opacity-40 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              恢复 V0 基准
            </button>

            <button
              type="button"
              onClick={() => onSaveManualMlVersion()}
              disabled={isRollingBack || isEvolving}
              data-testid="ml-save-snapshot-btn"
              className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-40 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
              保存当前快照
            </button>
          </div>
        </div>

        {showDegradationAlert && active && baseline && activeDeltaVsBase && (
          <div
            data-testid="ml-degradation-alert"
            className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-md bg-amber-50 border border-amber-300 text-xs text-amber-950"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                <strong>检测到学习退化：</strong>
                当前 <strong>{active.versionLabel}</strong> (Epoch {active.epoch}) 较{' '}
                <strong>{baseline.versionLabel}</strong> 年化{' '}
                <strong className="font-mono tabular-nums text-red-700">
                  {activeDeltaVsBase.cagrDiffPct >= 0 ? '+' : ''}
                  {activeDeltaVsBase.cagrDiffPct.toFixed(2)}%
                </strong>
                ，最大回撤{' '}
                <strong className="font-mono tabular-nums text-red-700">
                  {activeDeltaVsBase.ddDiffPct >= 0 ? '+' : ''}
                  {activeDeltaVsBase.ddDiffPct.toFixed(2)}%
                </strong>
                （样本外 IC 变化 {activeDeltaVsBase.icDiff >= 0 ? '+' : ''}
                {activeDeltaVsBase.icDiff.toFixed(4)}）。建议撤回至更优版本。
              </span>
            </div>
            <button
              type="button"
              onClick={() => onRollbackMlVersion(baseline)}
              disabled={isRollingBack}
              className="px-3 py-1 text-xs font-semibold rounded bg-amber-700 text-white hover:bg-amber-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {isRollingBack ? '恢复中...' : '一键恢复 V0 基准'}
            </button>
          </div>
        )}

        <div className="overflow-x-auto">
          <table
            className="w-full text-xs text-left"
            data-testid="ml-version-history-table"
          >
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">版本</th>
                <th className="py-2 px-2 font-medium">来源 / 参数</th>
                <th className="py-2 px-2 font-medium text-right">年化收益</th>
                <th className="py-2 px-2 font-medium text-right">最大回撤</th>
                <th className="py-2 px-2 font-medium text-right">夏普</th>
                <th className="py-2 px-2 font-medium text-right">2026收益</th>
                <th className="py-2 px-2 font-medium text-right">OOS IC</th>
                <th className="py-2 px-2 font-medium">五因子权重 (动/低/流/高/防)</th>
                <th className="py-2 pl-2 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {[...versionList].reverse().map((v) => {
                const isCurrent = active?.id === v.id;
                const d = computeVersionDelta(v, baseline);
                const w = v.factorWeights;
                return (
                  <tr
                    key={v.id}
                    data-testid={`ml-version-row-${v.versionNum}`}
                    className={
                      isCurrent ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                    }
                  >
                    <td className="py-2.5 pr-3 font-sans whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-slate-900">
                          {v.versionLabel}
                        </span>
                        {isCurrent && (
                          <span className="text-[10px] font-medium text-blue-800 bg-blue-100 px-1.5 py-0.5 rounded-xs">
                            当前
                          </span>
                        )}
                        {v.versionNum > 0 && d.isDegraded && (
                          <span className="text-[10px] font-medium text-amber-900 bg-amber-100 px-1.5 py-0.5 rounded-xs">
                            退化
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                        {v.createdAt.slice(5, 16)}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 font-sans text-slate-600 whitespace-nowrap">
                      <div>
                        {TRIGGER_LABELS[v.trigger]} ·{' '}
                        <span className="font-mono text-slate-800">
                          Epoch {v.epoch}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        {v.useMlWeights ? 'ML权重' : '固定权重'}
                        {v.useAntiDistressFilter ? ' · 抗退市过滤' : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      <div className="font-semibold text-slate-900">
                        {v.cagrPct.toFixed(2)}%
                      </div>
                      {v.versionNum > 0 && baseline && (
                        <div
                          className={`text-[11px] ${
                            d.cagrDiffPct > 0.05
                              ? 'text-emerald-700'
                              : d.cagrDiffPct < -0.15
                                ? 'text-red-600'
                                : 'text-slate-400'
                          }`}
                        >
                          {d.cagrDiffPct >= 0 ? '+' : ''}
                          {d.cagrDiffPct.toFixed(2)}%
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right whitespace-nowrap">
                      <div className="font-semibold text-slate-900">
                        -{v.maxDdPct.toFixed(2)}%
                      </div>
                      {v.versionNum > 0 && baseline && (
                        <div
                          className={`text-[11px] ${
                            d.ddDiffPct < -0.05
                              ? 'text-emerald-700'
                              : d.ddDiffPct > 0.15
                                ? 'text-red-600'
                                : 'text-slate-400'
                          }`}
                        >
                          {d.ddDiffPct >= 0 ? '+' : ''}
                          {d.ddDiffPct.toFixed(2)}%
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-800">
                      {v.sharpe.toFixed(2)}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right font-semibold ${
                        v.y2026Pct >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {v.y2026Pct >= 0 ? '+' : ''}
                      {v.y2026Pct.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-2 text-right text-blue-700">
                      {v.oosIcAfter.toFixed(4)}
                    </td>
                    <td className="py-2.5 px-2 text-[11px] text-slate-600 whitespace-nowrap">
                      {(w.mom_sharpe * 100).toFixed(0)} /{' '}
                      {(w.low_vol * 100).toFixed(0)} /{' '}
                      {(w.flow_accel * 100).toFixed(0)} /{' '}
                      {(w.quality_roe * 100).toFixed(0)} /{' '}
                      {(w.reversal_guard * 100).toFixed(0)}%
                    </td>
                    <td className="py-2.5 pl-2 text-right font-sans whitespace-nowrap">
                      {isCurrent ? (
                        <span className="text-[11px] font-medium text-blue-700">
                          当前生效
                        </span>
                      ) : (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onRollbackMlVersion(v)}
                            disabled={isRollingBack || isEvolving}
                            data-testid={`ml-restore-v${v.versionNum}`}
                            className="px-2 py-1 text-[11px] font-medium rounded border border-blue-200 bg-white text-blue-700 hover:bg-blue-50 disabled:opacity-40"
                          >
                            恢复此版
                          </button>
                          {v.versionNum > 0 && (
                            <button
                              type="button"
                              onClick={() => onDeleteMlVersion(v.id)}
                              disabled={isRollingBack}
                              title={`删除 ${v.versionLabel}`}
                              aria-label={`删除 ${v.versionLabel}`}
                              className="p-1 text-slate-400 hover:text-red-600 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* PANEL 0B: Real-Time Full-Market 5,200+ A-Share Dynamic Screener & Causal Switches */}
      <section
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
        data-testid="full-market-screener-panel"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-3.5">
          <div className="flex-1 min-w-[280px]">
            <div className="flex flex-wrap items-center gap-2">
              <Globe className="w-4 h-4 text-emerald-700 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900">
                全市场 5,200+ 沪深 A 股动态优质股 T-1 实时筛选器
              </h3>
              <span className="text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-sm">
                打破固定462池 · 实时无前视
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              直连新浪财经全量沪深 A 股实时行情（约 5,223 只），按严格 T-1 规则剔除 ST/*ST、退市整理、停牌、低价面值风险与低流动性标的，拉取 260 日前复权 K 线按 V10/V9/V8 因果公式（SM_DD_W / RB / NH）实时打分，标注「全市场新发现」标的。
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handleRunFullMarketScreen(false)}
            disabled={isScanningMarket}
            data-testid="scan-full-market-btn"
            className="px-3.5 py-2 text-xs font-medium rounded-md bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isScanningMarket ? 'animate-spin' : ''}`}
            />
            {isScanningMarket ? '扫描 5,200+ 只A股中...' : '扫描全市场 A 股 (实时)'}
          </button>
        </div>

        {/* Built-in Strictly-Causal Backtest Quality Switch */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="flex items-center justify-between gap-3 border border-slate-200 rounded-md px-3.5 py-2.5 bg-slate-50/70 md:col-span-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                回测抗退市质量过滤（严格因果）
              </div>
              <div className="text-[11px] text-slate-500">
                剔除近60日跌停≥2次、60/90/120日均回撤&gt;90%及前复权价&lt;1.5元问题股（默认关以锁定基准；在含56只退市股样本中将清零踩雷降至0次）
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(config.useAntiDistressFilter)}
              data-testid="toggle-anti-distress-btn"
              onClick={() =>
                onChangeConfig({
                  useAntiDistressFilter: !config.useAntiDistressFilter,
                })
              }
              disabled={isRollingBack || isEvolving}
              className={`px-3 py-1.5 text-xs font-medium rounded-md border whitespace-nowrap shrink-0 transition-colors ${
                config.useAntiDistressFilter
                  ? 'bg-emerald-700 border-emerald-700 text-white'
                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {config.useAntiDistressFilter ? '已开启' : '已关闭'}
            </button>
          </div>
        </div>

        {/* Live Full-Market Screener Filter Inputs */}
        <div className="flex flex-wrap items-end gap-4 text-xs pt-1">
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-500">
              日成交额 ≥ (万元)
            </span>
            <input
              type="number"
              min={500}
              max={100000}
              step={500}
              value={screenOpts.minAmtWan}
              onChange={(e) =>
                setScreenOpts((prev) => ({
                  ...prev,
                  minAmtWan: Number(e.target.value) || 3000,
                }))
              }
              className="w-28 px-2.5 py-1.5 font-mono border border-slate-300 rounded-md bg-white"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-500">
              现价 ≥ (元 · 防面值退市)
            </span>
            <input
              type="number"
              min={1}
              max={50}
              step={0.5}
              value={screenOpts.minPrice}
              onChange={(e) =>
                setScreenOpts((prev) => ({
                  ...prev,
                  minPrice: Number(e.target.value) || 3.0,
                }))
              }
              className="w-28 px-2.5 py-1.5 font-mono border border-slate-300 rounded-md bg-white"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-slate-500">
              近60日跌停 ≤ (次)
            </span>
            <input
              type="number"
              min={0}
              max={5}
              step={1}
              value={screenOpts.maxLd60}
              onChange={(e) =>
                setScreenOpts((prev) => ({
                  ...prev,
                  maxLd60: Math.max(0, Math.round(Number(e.target.value) || 0)),
                }))
              }
              className="w-24 px-2.5 py-1.5 font-mono border border-slate-300 rounded-md bg-white"
            />
          </label>
          <label className="inline-flex items-center gap-2 py-1.5 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={screenOpts.requirePositivePe}
              onChange={(e) =>
                setScreenOpts((prev) => ({
                  ...prev,
                  requirePositivePe: e.target.checked,
                }))
              }
              className="rounded border-slate-300 text-blue-700"
            />
            <span className="text-slate-700">仅保留 PE &gt; 0 盈利股</span>
          </label>
        </div>

        {screenError && (
          <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
            {screenError}
          </div>
        )}

        {screenReport && (
          <div className="space-y-3 pt-2 border-t border-slate-100">
            {/* 6-Stage Funnel Readout */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border border-slate-200 rounded-md bg-slate-50 text-xs font-mono tabular-nums">
              <div className="p-2.5">
                <div className="text-[11px] font-sans text-slate-500">
                  全市场扫描
                </div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {screenReport.funnel.totalScanned.toLocaleString()} 只
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] font-sans text-slate-500">
                  剔除 ST/退市
                </div>
                <div className="text-sm font-semibold text-red-600 mt-0.5">
                  -{screenReport.funnel.excludedStOrDelist}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] font-sans text-slate-500">
                  剔除低价&lt;{screenReport.options.minPrice}元
                </div>
                <div className="text-sm font-semibold text-amber-700 mt-0.5">
                  -{screenReport.funnel.excludedLowPrice}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] font-sans text-slate-500">
                  剔除低流动/停牌
                </div>
                <div className="text-sm font-semibold text-slate-600 mt-0.5">
                  -
                  {screenReport.funnel.excludedIlliquid +
                    screenReport.funnel.excludedSuspended}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] font-sans text-slate-500">
                  快照达标入池
                </div>
                <div className="text-sm font-bold text-emerald-700 mt-0.5">
                  {screenReport.funnel.passedSnapshotCount.toLocaleString()} 只
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-[11px] font-sans text-slate-500">
                  K线体检打分
                </div>
                <div className="text-sm font-semibold text-blue-700 mt-0.5">
                  {screenReport.funnel.klineScoredCount} 只
                  <span className="text-[10px] text-slate-400 ml-1">
                    (剔{screenReport.funnel.excludedAntiDistressKline})
                  </span>
                </div>
              </div>
            </div>

            {/* Dual Bucket Tabs + Export CSV */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200">
                <button
                  type="button"
                  onClick={() => setScreenBucket('SM')}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                    screenBucket === 'SM'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  SM_DD_W 深跌下影精选 ({screenReport.smTop.length} · 新发现{' '}
                  {screenReport.newDiscoveryCountSm})
                </button>
                <button
                  type="button"
                  onClick={() => setScreenBucket('NH')}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors ${
                    screenBucket === 'NH'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  NH 新高突破精选 ({screenReport.nhTop.length} · 新发现{' '}
                  {screenReport.newDiscoveryCountNh})
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500 font-mono">
                <span>
                  扫描时间 {screenReport.scannedAt} ·{' '}
                  {(screenReport.elapsedMs / 1000).toFixed(1)}s
                  {screenReport.snapshotCached ? ' (缓存快照)' : ' (实时全量)'}
                </span>
                <button
                  type="button"
                  data-testid="toggle-twap-orders-btn"
                  onClick={() => setShowTwapOrders((prev) => !prev)}
                  className={`px-2.5 py-1 text-xs font-sans font-medium rounded border transition-colors ${
                    showTwapOrders
                      ? 'bg-blue-700 border-blue-700 text-white'
                      : 'bg-white border-blue-300 text-blue-700 hover:bg-blue-50'
                  }`}
                >
                  {showTwapOrders ? '收起实盘 TWAP 指令' : '生成实盘 TWAP 调仓指令'}
                </button>
                <button
                  type="button"
                  data-testid="export-twap-orders-csv-btn"
                  onClick={handleExportLiveTwapCsv}
                  disabled={liveTwapOrders.length === 0}
                  className="px-2.5 py-1 text-xs font-sans font-medium rounded border border-emerald-600 bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-40 inline-flex items-center gap-1"
                >
                  <Download className="w-3 h-3" />
                  导出 TWAP 调仓单
                </button>
                <button
                  type="button"
                  onClick={handleExportScreenerCsv}
                  className="px-2.5 py-1 text-xs font-sans font-medium rounded border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1"
                >
                  <Download className="w-3 h-3" />
                  导出候选 CSV
                </button>
              </div>
            </div>

            {showTwapOrders && (
              <div
                className="border border-blue-200 rounded-md bg-blue-50/40 p-3.5 space-y-2.5"
                data-testid="full-market-twap-orders"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-semibold text-slate-900">
                      全市场实盘 TWAP 调仓指令预览（
                      {screenBucket === 'SM'
                        ? '主引擎 SM_DD_W · Top 7 等权'
                        : '补位引擎 NH 突破 · Top 10 反波动^0.75 (55%门控折算)'}
                      ）
                    </div>
                    <div className="text-[11px] text-slate-600">
                      按账户总资金{' '}
                      <span className="font-mono font-semibold">
                        ¥{config.initialCapital.toLocaleString()}
                      </span>{' '}
                      整手(100股)测算；先在{' '}
                      <span className="font-mono">09:35–09:50</span>{' '}
                      分批卖出旧仓，再分 2 笔于{' '}
                      <span className="font-mono">09:50–10:05</span>{' '}
                      限价买入（高开超 +2.5% 自动跳过防追高）。
                    </div>
                  </div>
                  <label className="inline-flex items-center gap-2 text-[11px] text-slate-700 bg-white border border-slate-200 rounded px-2.5 py-1">
                    <span>卫星预算占比</span>
                    <input
                      type="number"
                      min={5}
                      max={100}
                      step={5}
                      value={twapBudgetPct}
                      onChange={(e) =>
                        setTwapBudgetPct(
                          Math.max(5, Math.min(100, Number(e.target.value) || 42))
                        )
                      }
                      className="w-14 font-mono text-right border border-slate-300 rounded px-1 py-0.5"
                    />
                    <span>%</span>
                  </label>
                </div>
                <div className="overflow-x-auto bg-white border border-slate-200 rounded">
                  <table className="w-full text-xs text-left">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 bg-slate-50">
                        <th className="py-1.5 px-2 font-medium">#</th>
                        <th className="py-1.5 px-2 font-medium">券商代码 / 名称</th>
                        <th className="py-1.5 px-2 font-medium text-right">目标权重</th>
                        <th className="py-1.5 px-2 font-medium text-right">T-1收盘</th>
                        <th className="py-1.5 px-2 font-medium text-right">最高限价(+2.5%)</th>
                        <th className="py-1.5 px-2 font-medium text-right">总股数(整手)</th>
                        <th className="py-1.5 px-2 font-medium text-right">09:50 / 09:57 分笔</th>
                        <th className="py-1.5 px-2 font-medium text-right">预计金额(元)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                      {liveTwapOrders.map((o) => (
                        <tr key={o.brokerCode} className="hover:bg-slate-50">
                          <td className="py-1.5 px-2 text-slate-400">{o.rank}</td>
                          <td className="py-1.5 px-2 whitespace-nowrap">
                            <span className="font-semibold text-slate-900">
                              {o.brokerCode}
                            </span>{' '}
                            <span className="font-sans text-slate-700">{o.name}</span>
                          </td>
                          <td className="py-1.5 px-2 text-right text-blue-700 font-semibold">
                            {o.targetWeightPct.toFixed(2)}%
                          </td>
                          <td className="py-1.5 px-2 text-right">{o.refClose.toFixed(2)}</td>
                          <td className="py-1.5 px-2 text-right text-amber-700 font-semibold">
                            {o.maxChasePrice.toFixed(2)}
                          </td>
                          <td className="py-1.5 px-2 text-right font-semibold text-slate-900">
                            {o.estShares.toLocaleString()}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-600">
                            {o.slice1Shares.toLocaleString()} / {o.slice2Shares.toLocaleString()}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-800">
                            ¥{o.estAmountRmb.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                      {liveTwapOrders.length === 0 && (
                        <tr>
                          <td
                            colSpan={8}
                            className="py-4 text-center font-sans text-slate-400"
                          >
                            当前桶暂无通过抗退市体检的可执行标的。
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="overflow-x-auto">
              <table
                className="w-full text-xs text-left"
                data-testid="full-market-screener-table"
              >
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 pr-2 font-medium">#</th>
                    <th className="py-2 px-2 font-medium">代码 / 名称</th>
                    <th className="py-2 px-2 font-medium">来源</th>
                    <th className="py-2 px-2 font-medium text-right">现价</th>
                    <th className="py-2 px-2 font-medium text-right">涨跌</th>
                    <th className="py-2 px-2 font-medium text-right">20日均额</th>
                    <th className="py-2 px-2 font-medium text-right">均回撤</th>
                    <th className="py-2 px-2 font-medium text-right">20d下影</th>
                    <th className="py-2 px-2 font-medium text-right">PE</th>
                    <th className="py-2 px-2 font-medium text-center">60d跌停</th>
                    <th className="py-2 pl-2 font-medium text-right">
                      {screenBucket === 'SM' ? 'SM_DD_W分' : 'NH新高分'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {(screenBucket === 'SM'
                    ? screenReport.smTop
                    : screenReport.nhTop
                  ).map((st, idx) => (
                    <tr key={st.symbol} className="hover:bg-slate-50">
                      <td className="py-2 pr-2 text-slate-400">{idx + 1}</td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <span className="font-semibold text-slate-900">
                          {st.code}
                        </span>{' '}
                        <span className="font-sans text-slate-800">
                          {st.name}
                        </span>
                      </td>
                      <td className="py-2 px-2 font-sans whitespace-nowrap">
                        <span
                          className={
                            st.inLocal462
                              ? 'text-slate-500'
                              : 'text-emerald-700 font-semibold'
                          }
                        >
                          {st.discoveryTag}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right text-slate-900">
                        {st.price.toFixed(2)}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-semibold ${
                          st.changePct >= 0
                            ? 'text-emerald-700'
                            : 'text-red-600'
                        }`}
                      >
                        {st.changePct >= 0 ? '+' : ''}
                        {st.changePct.toFixed(2)}%
                      </td>
                      <td className="py-2 px-2 text-right text-slate-700">
                        {st.amt20Wan >= 10000
                          ? `${(st.amt20Wan / 10000).toFixed(2)}亿`
                          : `${st.amt20Wan.toLocaleString()}万`}
                      </td>
                      <td className="py-2 px-2 text-right text-slate-700">
                        {st.avgDdPct.toFixed(1)}%
                      </td>
                      <td className="py-2 px-2 text-right text-slate-700">
                        {st.lowerWick20Pct.toFixed(1)}%
                      </td>
                      <td className="py-2 px-2 text-right text-slate-600">
                        {st.peTtm !== null ? st.peTtm.toFixed(1) : '—'}
                      </td>
                      <td className="py-2 px-2 text-center text-slate-600">
                        {st.limitDown60}
                      </td>
                      <td className="py-2 pl-2 text-right font-bold text-blue-700">
                        {screenBucket === 'SM'
                          ? st.smScore.toFixed(3)
                          : st.nhScore !== null
                            ? st.nhScore.toFixed(3)
                            : '—'}
                      </td>
                    </tr>
                  ))}
                  {(screenBucket === 'SM'
                    ? screenReport.smTop
                    : screenReport.nhTop
                  ).length === 0 && (
                    <tr>
                      <td
                        colSpan={11}
                        className="py-6 text-center font-sans text-slate-400"
                      >
                        当前过滤条件下暂无符合要求的候选股，可适当放宽成交额或 PE 阈值后重新扫描。
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Transparent Survivorship-Bias Audit Disclosure */}
        <div className="text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 leading-relaxed">
          <strong className="text-slate-800">幸存者偏差与无杠杆收益边界核验（旧 462 赢家池 vs 新 1,262 全市场分层真实分钟线池）：</strong>
          旧锁定 462 池取自 2026 当下大市值沪深300/创业板成分（等权年化 19.86%），存在显著后视选股偏差，曾使 V10 虚高至{' '}
          <span className="font-mono">58.37% / -16.50%</span>（夏普 2.66）。现 V10 已正式扩充至{' '}
          <strong>1,262 只全市场分层真实 A 股 + 927 ETF + 365 万条真实分钟线</strong>（新增 800 只跨市值均匀抽样且 800/800 配齐 HuggingFace 分钟线，全池等权 14.57%，新增样本等权 11.14%），在 ¥10万真实100股整手、≤10只持仓、零杠杆、严格禁用 09:30 与 14:50–15:00 交易下，优化前为 <span className="font-mono">27.27% / -20.90%</span>（夏普 1.25），现优化版（去RB纯SM + 因果 MAX(20) 反彩票因子 + 保留T+0 QDII/黄金/商品对冲 + 门控期替换Core大盘股 + 因果急跌与回撤护盾）实测{' '}
          <span className="font-mono font-semibold">38.72% / -18.02%</span>（夏普{' '}
          <span className="font-mono font-semibold">1.85</span> · 卡玛{' '}
          <span className="font-mono font-semibold">2.15</span> · 2026{' '}
          <span className="font-mono font-semibold">+13.52%</span> · 样本内 41.03% / 样本外 36.50% · 12年中11年正收益，仅 2018 -4.8%）。实盘仍须剔除 ST/*ST、退市预警与财务暴雷标的。
        </div>
      </section>

      {/* NEW PANEL 1: ML Prediction Multi-Dimensional Attribution Analysis */}
      <section
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-5"
        data-testid="ml-dimension-attribution-panel"
      >
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              基于机器学习预测的多维度收益归因分析
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              依据每日 T-1 机器学习预测评分与仓位权重，定量拆解策略收益中「行业风格」「动量因子」「波动率控制」各自贡献占比
            </p>
          </div>

          <div className="flex items-center gap-5 text-xs font-mono tabular-nums">
            <div>
              <span className="text-slate-500">ML方向预测胜率 </span>
              <strong className="text-emerald-700">
                {mlDim.directionalHitRate.toFixed(1)}%
              </strong>
            </div>
            <div>
              <span className="text-slate-500">样本外解释度 R² </span>
              <strong className="text-blue-700">
                {mlDim.mlPredictedAlphaR2.toFixed(1)}%
              </strong>
            </div>
          </div>
        </div>

        {/* 100% Stacked Contribution Share Bar */}
        <div>
          <div className="flex items-center justify-between text-xs mb-2">
            <span className="font-medium text-slate-700">
              ML预测收益三维占比结构 (合计 100.0%)
            </span>
            <span className="font-mono tabular-nums text-slate-500">
              行业风格 {mlDim.sectorStyleSharePct.toFixed(1)}% · 动量因子{' '}
              {mlDim.momentumFactorSharePct.toFixed(1)}% · 波动率控制{' '}
              {mlDim.volatilityControlSharePct.toFixed(1)}%
            </span>
          </div>
          <div className="h-4 w-full rounded-sm overflow-hidden flex bg-slate-100">
            <div
              className="bg-indigo-600 h-full transition-all"
              style={{ width: `${mlDim.sectorStyleSharePct}%` }}
              title={`行业风格 ${mlDim.sectorStyleSharePct}%`}
            />
            <div
              className="bg-blue-700 h-full transition-all"
              style={{ width: `${mlDim.momentumFactorSharePct}%` }}
              title={`动量因子 ${mlDim.momentumFactorSharePct}%`}
            />
            <div
              className="bg-emerald-600 h-full transition-all"
              style={{ width: `${mlDim.volatilityControlSharePct}%` }}
              title={`波动率控制 ${mlDim.volatilityControlSharePct}%`}
            />
          </div>
        </div>

        {/* 3-Pillar Hairline-Divided Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200 pt-2">
          {/* Pillar 1: Sector & Style */}
          <div className="pb-4 md:pb-0 md:pr-6 space-y-2.5">
            <div className="flex items-baseline justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-xs bg-indigo-600 inline-block" />
                <span className="text-sm font-semibold text-slate-900">
                  行业风格轮动贡献
                </span>
              </div>
              <span className="text-lg font-bold font-mono tabular-nums text-indigo-700">
                {mlDim.sectorStyleSharePct.toFixed(1)}%
              </span>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              年化收益贡献:{' '}
              <strong className="text-slate-900">
                +{mlDim.sectorStyleAnnualPct.toFixed(2)}%
              </strong>
            </div>
            <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs font-mono tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span className="font-sans">成长科技风格 (半导体/AI/新能源)</span>
                <span className="font-semibold text-slate-900">
                  {mlDim.styleBreakdown.growthSharePct.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span className="font-sans">顺周期资源 (有色/煤炭/券商)</span>
                <span className="font-semibold text-slate-900">
                  {mlDim.styleBreakdown.cyclicalSharePct.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span className="font-sans">红利防御风格 (高股息/核心消费)</span>
                <span className="font-semibold text-slate-900">
                  {mlDim.styleBreakdown.defensiveSharePct.toFixed(1)}%
                </span>
              </div>
            </div>
          </div>

          {/* Pillar 2: Momentum Factor */}
          <div className="py-4 md:py-0 md:px-6 space-y-2.5">
            <div className="flex items-baseline justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-xs bg-blue-700 inline-block" />
                <span className="text-sm font-semibold text-slate-900">
                  动量因子预测贡献
                </span>
              </div>
              <span className="text-lg font-bold font-mono tabular-nums text-blue-700">
                {mlDim.momentumFactorSharePct.toFixed(1)}%
              </span>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              年化收益贡献:{' '}
              <strong className="text-slate-900">
                +{mlDim.momentumFactorAnnualPct.toFixed(2)}%
              </strong>
            </div>
            <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs font-mono tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span className="font-sans">风险调整双周期动量 (60d/120d)</span>
                <span className="font-semibold text-slate-900">
                  {mlDim.momentumSubBreakdown.riskAdjMomSharePct.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span className="font-sans">25日量价斜率 R² 趋势加速因子</span>
                <span className="font-semibold text-slate-900">
                  {mlDim.momentumSubBreakdown.flowAccelSharePct.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span className="font-sans">驱动机制</span>
                <span>T-1截面动量排序超配</span>
              </div>
            </div>
          </div>

          {/* Pillar 3: Volatility Control */}
          <div className="pt-4 md:pt-0 md:pl-6 space-y-2.5">
            <div className="flex items-baseline justify-between">
              <div className="flex items-center gap-2">
                <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block" />
                <span className="text-sm font-semibold text-slate-900">
                  波动率控制与风控贡献
                </span>
              </div>
              <span className="text-lg font-bold font-mono tabular-nums text-emerald-700">
                {mlDim.volatilityControlSharePct.toFixed(1)}%
              </span>
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-600">
              年化净值保护与增益:{' '}
              <strong className="text-slate-900">
                +{mlDim.volatilityControlAnnualPct.toFixed(2)}%
              </strong>
            </div>
            <div className="space-y-1.5 pt-2 border-t border-slate-100 text-xs font-mono tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span className="font-sans">下行低波与防拥挤反转因子</span>
                <span className="font-semibold text-slate-900">
                  {mlDim.volSubBreakdown.lowVolFactorSharePct.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span className="font-sans">EWMA风险平价与ML国债黄金切换</span>
                <span className="font-semibold text-slate-900">
                  {mlDim.volSubBreakdown.volTargetDefenseSharePct.toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between text-slate-500">
                <span className="font-sans">保护效果</span>
                <span>回撤压降至 -{(result.maxDrawdown * 100).toFixed(1)}%</span>
              </div>
            </div>
          </div>
        </div>

        <CumulativeAttributionChart cumulativeSeries={mlDim.cumulativeSeries} />
      </section>

      {/* NEW PANEL 2: ML Self-Learning & Strategy Logic Evolution */}
      <section
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-5"
        data-testid="ml-self-learning-panel"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              机器学习自我更新迭代与策略逻辑演化轨迹
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              系统每期接收真实市场回报残差，通过在线梯度下降 (OGD) 与 Multi-Armed Meta-Learner 自动优化因子配置及崩盘风险权重
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-mono tabular-nums">
            <span>
              当前迭代:{' '}
              <strong className="text-blue-700" data-testid="ml-epoch-value">
                Epoch {evo.epoch}
              </strong>
            </span>
            <span>
              OOS IC 提升:{' '}
              <strong className="text-emerald-700">
                {evo.oosIcBefore.toFixed(4)} → {evo.oosIcAfter.toFixed(4)}
              </strong>
            </span>
            <span>
              Sharpe 增益:{' '}
              <strong className="text-emerald-700">
                +{evo.sharpeUplift.toFixed(2)}
              </strong>
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Factor Weight Evolution SVG */}
          <div className="xl:col-span-7 space-y-5">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <span className="text-xs font-medium text-slate-700">
                  2015-2026 Walk-Forward 因子权重自适应演化曲线
                </span>
                <div className="flex items-center gap-3 text-[11px] text-slate-600">
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-blue-700 inline-block" />
                    动量
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-emerald-600 inline-block" />
                    资金流
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-amber-600 inline-block" />
                    低波控制
                  </span>
                  <span className="flex items-center gap-1">
                    <span className="w-2.5 h-0.5 bg-indigo-500 inline-block" />
                    趋势稳定
                  </span>
                </div>
              </div>
              <FactorEvolutionChart timeline={evo.evolutionTimeline} />
            </div>

            <div className="pt-4 border-t border-slate-100">
              <OosIcEvolutionChart
                timeline={evo.evolutionTimeline}
                epochHistory={evo.epochHistory}
                currentEpoch={evo.epoch}
              />
            </div>
          </div>

          {/* Learned Meta-Strategy Logic & Crash Classifier Parameters */}
          <div className="xl:col-span-5 space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <div className="text-xs font-semibold text-slate-900 mb-2">
                Meta-Learner 策略子逻辑自学习混合比例
              </div>
              <div className="grid grid-cols-3 divide-x divide-slate-200 text-xs font-mono tabular-nums">
                <div className="pr-2">
                  <div className="text-[11px] text-slate-500 font-sans">
                    短周期强动量
                  </div>
                  <div className="text-sm font-semibold text-blue-700 mt-0.5">
                    {(evo.metaSubModelWeights.fastMomentum * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="px-3">
                  <div className="text-[11px] text-slate-500 font-sans">
                    均衡Ridge多因子
                  </div>
                  <div className="text-sm font-semibold text-slate-900 mt-0.5">
                    {(evo.metaSubModelWeights.balancedMultiFactor * 100).toFixed(
                      1
                    )}
                    %
                  </div>
                </div>
                <div className="pl-3">
                  <div className="text-[11px] text-slate-500 font-sans">
                    低波防守逻辑
                  </div>
                  <div className="text-sm font-semibold text-emerald-700 mt-0.5">
                    {(evo.metaSubModelWeights.lowVolDefensive * 100).toFixed(1)}%
                  </div>
                </div>
              </div>
            </div>

            <div className="border-b border-slate-100 pb-3">
              <div className="text-xs font-semibold text-slate-900 mb-2">
                在线逻辑回归危机分类器自学习参数 (OGD)
              </div>
              <div className="grid grid-cols-5 gap-2 text-xs font-mono tabular-nums">
                <div>
                  <div className="text-[11px] text-slate-500 font-sans">宽度</div>
                  <div className="font-semibold text-slate-900">
                    {evo.crashClassifierWeights.breadth.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 font-sans">趋势</div>
                  <div className="font-semibold text-slate-900">
                    {evo.crashClassifierWeights.trend.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 font-sans">波动</div>
                  <div className="font-semibold text-slate-900">
                    {evo.crashClassifierWeights.vol.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 font-sans">信用</div>
                  <div className="font-semibold text-slate-900">
                    {evo.crashClassifierWeights.credit.toFixed(2)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500 font-sans">资金</div>
                  <div className="font-semibold text-slate-900">
                    {evo.crashClassifierWeights.flow.toFixed(2)}
                  </div>
                </div>
              </div>
            </div>

            <div className="space-y-1 text-xs text-slate-600 leading-relaxed">
              {evo.adaptationNotes.map((note, idx) => (
                <div key={idx}>• {note}</div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Factor Diagnostics Table + Traditional Brinson Attribution */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">
            因子 IC / ICIR / 半衰期与当前ML权重
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">因子名称</th>
                  <th className="py-2 px-2 font-medium text-right">Mean IC</th>
                  <th className="py-2 px-2 font-medium text-right">Rank IC</th>
                  <th className="py-2 px-2 font-medium text-right">年化 ICIR</th>
                  <th className="py-2 px-2 font-medium text-right">信号半衰期</th>
                  <th className="py-2 pl-2 font-medium text-right">当前ML权重</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {result.factorDiagnostics.map((f) => (
                  <tr key={f.factor} className="hover:bg-slate-50">
                    <td className="py-2.5 pr-3 font-sans font-medium text-slate-900">
                      {f.label}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right font-semibold ${
                        f.meanIC >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {f.meanIC >= 0 ? '+' : ''}
                      {f.meanIC.toFixed(4)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-700">
                      {f.rankIC >= 0 ? '+' : ''}
                      {f.rankIC.toFixed(4)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-blue-700 font-semibold">
                      {f.icIR.toFixed(2)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-600">
                      {Math.round(f.halfLifeWeeks * 5)} 日
                    </td>
                    <td className="py-2.5 pl-2 text-right font-semibold text-slate-900">
                      {(f.currentWeight * 100).toFixed(1)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-200 grid grid-cols-5 divide-x divide-slate-200 text-xs">
            {FACTOR_KEYS.map((k, idx) => (
              <div key={k} className={`${idx === 0 ? 'pr-2' : 'px-2.5'}`}>
                <div className="text-[11px] text-slate-500 truncate">
                  {FACTOR_LABELS[k]}
                </div>
                <div className="text-sm font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                  {(result.latestFactorWeights[k] * 100).toFixed(1)}%
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Multi-Dimensional Brinson Attribution */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              累计超额收益 Brinson 归因总览
            </h3>
            <span className="text-xs font-mono tabular-nums text-blue-700 font-semibold">
              超额收益 +{attr.excessReturn.toFixed(1)}%
            </span>
          </div>
          <p className="text-xs text-slate-500 mb-4">
            将相对沪深300基准的累计超额收益拆解为行业配置、个股选股、ML择时防御与真实交易摩擦。
          </p>

          <div className="space-y-3.5">
            {attrBars.map((b) => {
              const pct = Math.min(100, (Math.abs(b.val) / maxAttr) * 100);
              return (
                <div key={b.label} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-700">{b.label}</span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        b.val >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {b.val >= 0 ? '+' : ''}
                      {b.val.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-2.5 bg-slate-100 rounded-xs overflow-hidden">
                    <div
                      className={`h-full ${b.color}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Factor Quintile Monotonicity Grid */}
      <section>
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-slate-900">
            五分位单调性检验 (Q1 最低分组 → Q5 最高分组年化收益)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            验证各因子在 2015-2026 A股行业与成分股截面上的长期单调分辨能力
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 xl:grid-cols-5 gap-4">
          {result.factorDiagnostics.map((diag) => (
            <QuintileBarChart key={diag.factor} diagnostic={diag} />
          ))}
        </div>
      </section>

      {/* Full Dynamic A-Share Real ETF Universe (927 ETFs) */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              A股全市场真实 ETF 动态筛选池（共 {result.totalEtfCount} 只 · 当前截面入池 {result.latestEligibleEtfCount} 只）
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              零前视视角：每日收盘动态事件扫描全市场 {result.totalEtfCount} 只真实 ETF（含 T+0 跨境/黄金/国债），仅从「当时已上市满 122 日且近 20 日日均成交额达标」标的中选股。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={etfQuery}
                onChange={(e) => {
                  setEtfQuery(e.target.value);
                  setEtfPage(1);
                }}
                placeholder="搜索代码 / 名称 / 行业..."
                aria-label="搜索全市场ETF"
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200">
              {(
                [
                  { id: 'all', label: `全部 (${result.etfUniverse.length})` },
                  { id: 'held', label: '当前持仓' },
                  { id: 'eligible', label: 'T-1达标入池' },
                  { id: 'hedge', label: '避险资产' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setEtfFilter(tab.id);
                    setEtfPage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    etfFilter === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left" data-testid="etf-universe-table">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">ETF代码</th>
                <th className="py-2 px-2 font-medium">ETF名称</th>
                <th className="py-2 px-2 font-medium">行业/风格 · 交割</th>
                <th className="py-2 px-2 font-medium">数据起始日</th>
                <th className="py-2 px-2 font-medium text-right">最新日成交额</th>
                <th className="py-2 px-2 font-medium text-right">近60日收益</th>
                <th className="py-2 px-2 font-medium text-center">T-1入池</th>
                <th className="py-2 pl-2 font-medium text-right">最新目标权重</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {pagedEtfs.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="py-2 pr-3 font-semibold text-slate-900">
                    {s.code}
                  </td>
                  <td className="py-2 px-2 font-sans font-medium text-slate-900">
                    {s.name}
                  </td>
                  <td className="py-2 px-2 font-sans text-slate-600">
                    {s.sector} · {s.isTZero ? 'T+0' : 'T+1'}
                  </td>
                  <td className="py-2 px-2 text-slate-500">{s.firstDate}</td>
                  <td className="py-2 px-2 text-right text-slate-700">
                    {s.lastDailyAmountWan >= 10000
                      ? `${(s.lastDailyAmountWan / 10000).toFixed(2)} 亿`
                      : `${s.lastDailyAmountWan.toLocaleString()} 万`}
                  </td>
                  <td
                    className={`py-2 px-2 text-right font-semibold ${
                      s.trailing12wReturn >= 0 ? 'text-emerald-700' : 'text-red-600'
                    }`}
                  >
                    {s.trailing12wReturn >= 0 ? '+' : ''}
                    {s.trailing12wReturn.toFixed(1)}%
                  </td>
                  <td className="py-2 px-2 text-center font-sans">
                    <span
                      className={
                        s.isEligibleNow
                          ? 'text-emerald-700 font-medium'
                          : 'text-slate-400'
                      }
                    >
                      {s.isEligibleNow ? '达标' : '过滤'}
                    </span>
                  </td>
                  <td
                    className={`py-2 pl-2 text-right font-semibold ${
                      s.latestTargetWeight > 0 ? 'text-blue-700' : 'text-slate-400'
                    }`}
                  >
                    {s.latestTargetWeight.toFixed(1)}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-xs text-slate-500 pt-2 border-t border-slate-100">
          <span className="font-mono tabular-nums">
            共筛选出 {filteredEtfs.length} 只ETF · 第 {safeEtfPage} / {totalEtfPages} 页
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safeEtfPage <= 1}
              onClick={() => setEtfPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 border border-slate-300 rounded bg-white text-slate-700 disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={safeEtfPage >= totalEtfPages}
              onClick={() => setEtfPage((p) => Math.min(totalEtfPages, p + 1))}
              className="px-2.5 py-1 border border-slate-300 rounded bg-white text-slate-700 disabled:opacity-40"
            >
              下一页
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
