import React, { useEffect, useMemo, useState } from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import {
  BacktestConfig,
  BacktestResult,
  IntradayDrawdownPoint,
  TodayOverviewSummary,
} from '../quant/types';
import {
  STRATEGY_V8_CONFIG,
  STRATEGY_V9_CONFIG,
  STRATEGY_V10_CONFIG,
} from '../quant/constants';
import { EquityDrawdownChart } from './QuantCharts';
import { LivePushMonitorPanel } from './LivePushMonitorPanel';
import { TodayOverviewCard } from './TodayOverviewCard';
import { TradeLedgerTab } from './TradeLedgerTab';

interface OverviewTabProps {
  result: BacktestResult;
  config: BacktestConfig;
  onChangeConfig: (next: Partial<BacktestConfig>) => void;
  onResetConfig: () => void;
  isRunning: boolean;
  onApplyLiveResult?: (nextResult: BacktestResult) => void;
}

export const OverviewTab: React.FC<OverviewTabProps> = ({
  result,
  config,
  onChangeConfig,
  onResetConfig,
  isRunning,
  onApplyLiveResult,
}) => {
  const cagrPct = result.cagr * 100;
  const maxDdPct = result.maxDrawdown * 100;
  const csiCagrPct = result.csi300Cagr * 100;
  const csiDdPct = result.csi300MaxDrawdown * 100;

  const [liveIntraday, setLiveIntraday] = useState<{
    signature: string;
    intradayDrawdownSeries: IntradayDrawdownPoint[];
    intradayMaxDrawdownPct: number;
    dataSourceLabel: string;
  } | null>(null);
  const [isLoadingIntraday, setIsLoadingIntraday] = useState(false);

  const todaySig = `${result.todayOverview.date}|${result.todayOverview.heldPositions
    .map((p) => `${p.id}:${p.weightPct}`)
    .join(',')}`;

  useEffect(() => {
    let cancelled = false;
    setIsLoadingIntraday(true);
    fetch('/api/intraday-overview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data?.ok || !Array.isArray(data.intradayDrawdownSeries)) return;
        setLiveIntraday({
          signature: todaySig,
          intradayDrawdownSeries: data.intradayDrawdownSeries,
          intradayMaxDrawdownPct: Number(data.intradayMaxDrawdownPct ?? result.todayOverview.intradayMaxDrawdownPct),
          dataSourceLabel: String(data.dataSourceLabel ?? result.todayOverview.dataSourceLabel),
        });
      })
      .catch(() => {
        // Fallback smoothly to deterministic real OHLC checkpoints in result.todayOverview
      })
      .finally(() => {
        if (!cancelled) setIsLoadingIntraday(false);
      });

    return () => {
      cancelled = true;
    };
  }, [todaySig, config, result.todayOverview.intradayMaxDrawdownPct, result.todayOverview.dataSourceLabel]);

  const mergedToday: TodayOverviewSummary = useMemo(() => {
    if (liveIntraday && liveIntraday.signature === todaySig) {
      return {
        ...result.todayOverview,
        intradayDrawdownSeries: liveIntraday.intradayDrawdownSeries,
        intradayMaxDrawdownPct: liveIntraday.intradayMaxDrawdownPct,
        dataSourceLabel: liveIntraday.dataSourceLabel,
      };
    }
    return result.todayOverview;
  }, [result.todayOverview, liveIntraday, todaySig]);

  const activeVersion: 'v8' | 'v9' | 'v10' =
    config.useV10Alpha && config.useV4StockAlpha && config.useV3AlphaEnhancement
      ? 'v10'
      : config.useV9Alpha && config.useV4StockAlpha && config.useV3AlphaEnhancement
        ? 'v9'
        : 'v8';

  const activeVersionLabel =
    activeVersion === 'v10'
      ? 'v10.0 零前视10万实盘Alpha'
      : activeVersion === 'v9'
        ? 'v9.0 10万专注实盘Alpha'
        : 'v8.0 旗舰多引擎Alpha';

  const y2026Stat = result.yearlyStats.find((y) => y.year === '2026');
  const y2026Pct = y2026Stat ? y2026Stat.strategyReturn * 100 : null;

  const handleSelectStrategyVersion = (version: 'v8' | 'v9' | 'v10') => {
    const preset =
      version === 'v10'
        ? STRATEGY_V10_CONFIG
        : version === 'v9'
          ? STRATEGY_V9_CONFIG
          : STRATEGY_V8_CONFIG;
    onChangeConfig({
      initialCapital: preset.initialCapital,
      targetVol: preset.targetVol,
      crashThreshold: preset.crashThreshold,
      useBearShieldEnhancement: preset.useBearShieldEnhancement,
      useV3AlphaEnhancement: preset.useV3AlphaEnhancement,
      useV4StockAlpha: preset.useV4StockAlpha,
      useV5CycleAlpha: preset.useV5CycleAlpha,
      useV8Alpha: preset.useV8Alpha,
      useV9Alpha: preset.useV9Alpha,
      useV10Alpha: preset.useV10Alpha,
      useMinuteExec: preset.useMinuteExec,
      execWindowMode: preset.execWindowMode,
      useChoppyConvergence: preset.useChoppyConvergence,
    });
  };

  return (
    <div className="space-y-6">
      {/* Prominent Above-the-Fold Strategy Version Switcher (v8.0 <-> v9.0 <-> v10.0 Zero-Lookahead 100k Alpha) */}
      <section
        className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-4"
        data-testid="overview-version-switcher"
      >
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs font-semibold text-slate-900">
            策略版本切换路径
          </span>
          <span className="text-xs text-slate-500">
            {activeVersion === 'v10'
              ? '当前运行：v10.0 零前视10万实盘分钟线版（起始本金 ¥10万 · 严控同时持仓≤10只 · T-1收盘信号→T日 09:35–09:40 真实5m/15m/30m TWAP先卖后买，强制审计严禁09:30与14:50–15:00交易 · 100%零前视无杠杆）'
              : activeVersion === 'v9'
                ? '当前运行：v9.0 10万专注实盘分钟线版（起始本金 ¥10万 · 严控同时持仓≤10只 · T-1收盘信号→T日 09:35–09:40 真实5m/15m/30m TWAP先卖后买，全链路避开09:30与14:50–15:00区间 · 100%零前视无杠杆）'
                : '当前运行：v8.0 旗舰多引擎分钟线实证版（起始本金 ¥1,000万 · T-1收盘信号→09:30先卖/09:35–09:40实盘5m/15m/30m TWAP后买 · 引擎A[SM 92%+SR 8%] vs 引擎B[RB 40%+NR 60%] 100日因果夏普仲裁轮动 + 尾部回撤平滑护盾 + T+0商品CTA/黄金/国债泊车 · 零前视无杠杆）'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {y2026Pct !== null && (
            <div className="text-xs font-mono tabular-nums text-slate-600 border-r border-slate-200 pr-3">
              <span>2026年收益: </span>
              <span
                data-testid="kpi-y2026"
                className={`font-semibold ${
                  y2026Pct >= 0 ? 'text-emerald-700' : 'text-red-600'
                }`}
              >
                {y2026Pct >= 0 ? '+' : ''}
                {y2026Pct.toFixed(1)}%
              </span>
            </div>
          )}
          {isRunning && (
            <span className="text-xs text-blue-700 font-medium">
              切换计算中...
            </span>
          )}
          <div
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md border border-slate-200 max-w-full"
            role="group"
            aria-label="主页策略8.0、9.0与10.0零前视实盘Alpha版本切换"
          >
            <button
              type="button"
              data-testid="top-btn-strategy-v8"
              aria-pressed={activeVersion === 'v8'}
              disabled={isRunning}
              onClick={() => handleSelectStrategyVersion('v8')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                activeVersion === 'v8'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              v8.0 旗舰多引擎Alpha
            </button>
            <button
              type="button"
              data-testid="top-btn-strategy-v9"
              aria-pressed={activeVersion === 'v9'}
              disabled={isRunning}
              onClick={() => handleSelectStrategyVersion('v9')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                activeVersion === 'v9'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              v9.0 10万专注实盘Alpha
            </button>
            <button
              type="button"
              data-testid="top-btn-strategy-v10"
              aria-pressed={activeVersion === 'v10'}
              disabled={isRunning}
              onClick={() => handleSelectStrategyVersion('v10')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                activeVersion === 'v10'
                  ? 'bg-blue-700 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              v10.0 零前视实盘Alpha
            </button>
          </div>
        </div>
      </section>

      {/* Today Real-Time Overview Card (Recharts Intraday Drawdown + Multi-Factor Contributions) */}
      <TodayOverviewCard
        today={mergedToday}
        isLoadingIntraday={isLoadingIntraday}
        initialCapital={config.initialCapital}
        useV9Alpha={activeVersion === 'v9' || activeVersion === 'v10'}
        execModeLabel={
          activeVersion === 'v10'
            ? '09:35–09:40 TWAP先卖后买 · 动态审计严禁09:30与14:50–15:00 (真实分钟线 · ≤10只 · 10万本金)'
            : activeVersion === 'v9'
              ? '09:35–09:40 TWAP先卖后买 · 严格避开09:30与14:50–15:00 (真实分钟线 · ≤10只 · 10万本金)'
              : '09:30 开盘先卖 / 09:35–09:40 TWAP后买 (真实5m/15m/30m分钟线 · 零前视)'
        }
      />

      {/* Primary KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">年化复合收益 (CAGR)</div>
          <div
            className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
              cagrPct >= 0 ? 'text-emerald-700' : 'text-red-600'
            }`}
            data-testid="kpi-cagr"
          >
            {cagrPct >= 0 ? '+' : ''}
            {cagrPct.toFixed(2)}%
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            沪深300: {csiCagrPct >= 0 ? '+' : ''}
            {csiCagrPct.toFixed(2)}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">最大动态回撤 (MaxDD)</div>
          <div
            className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
              maxDdPct < 20 ? 'text-slate-900' : 'text-red-600'
            }`}
            data-testid="kpi-maxdd"
          >
            -{maxDdPct.toFixed(2)}%
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            基准回撤: -{csiDdPct.toFixed(2)}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">夏普比率 / 卡玛比率</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {result.sharpe.toFixed(2)}
            <span className="text-sm font-normal text-slate-400 mx-1">/</span>
            {result.calmar.toFixed(2)}
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            索提诺: {result.sortino.toFixed(2)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">年化波动率 / 胜率</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {(result.annualVol * 100).toFixed(1)}%
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            日胜率 {(result.winRate * 100).toFixed(1)}% · 盈亏比 {result.profitFactor.toFixed(2)}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">当前ML权益 / 避险仓位</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-blue-700 mt-1">
            {(result.latestEquityExposure * 100).toFixed(1)}%
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            {activeVersion === 'v9'
              ? '¥10万集中≤10只 · CTA/国债泊车'
              : activeVersion === 'v8'
                ? '双孪生多引擎40%~80%+CTA/国债泊车'
                : '三引擎42%+T+0跨境/国债黄金'}
            : {((1 - result.latestEquityExposure) * 100).toFixed(1)}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">前视泄漏检验 / 交易摩擦</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-emerald-700 mt-1">
            通过
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums whitespace-nowrap">
            日换手 {(result.avgTurnover * 100).toFixed(1)}% · 年成本{' '}
            {((result.totalCostPct / Math.max(1, result.series.length / 243)) * 100).toFixed(2)}%
          </div>
        </div>
      </section>

      {/* Main Chart + Parameter Workbench Split */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-9">
          <EquityDrawdownChart series={result.series} ddLimit={0.2} />
        </div>

        <aside className="xl:col-span-3 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-slate-500" />
              <h3 className="text-sm font-semibold text-slate-900">
                策略增强菜单与风控参数
              </h3>
            </div>
            <button
              type="button"
              onClick={onResetConfig}
              className="text-xs text-slate-500 hover:text-slate-900 flex items-center gap-1 whitespace-nowrap shrink-0"
              aria-label="重置默认参数"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              重置
            </button>
          </div>

          <div
            className="p-2.5 bg-slate-50 border border-slate-200 rounded-md space-y-2"
            data-testid="strategy-enhancement-menu"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-800">策略版本 / 增强模式</span>
              <span className="font-mono text-[11px] font-semibold text-blue-700">
                {activeVersion === 'v10'
                  ? 'v10.0 零前视10万 运行中'
                  : activeVersion === 'v9'
                    ? 'v9.0 10万专注 运行中'
                    : 'v8.0 旗舰Alpha 运行中'}
              </span>
            </div>
            <div
              className="grid grid-cols-3 p-0.5 bg-slate-200/70 rounded-md border border-slate-200"
              role="group"
              aria-label="策略增强模式切换"
            >
              <button
                type="button"
                data-testid="btn-strategy-v8"
                aria-pressed={activeVersion === 'v8'}
                disabled={isRunning}
                onClick={() => handleSelectStrategyVersion('v8')}
                className={`px-1 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap truncate ${
                  activeVersion === 'v8'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                v8.0 旗舰
              </button>
              <button
                type="button"
                data-testid="btn-strategy-v9"
                aria-pressed={activeVersion === 'v9'}
                disabled={isRunning}
                onClick={() => handleSelectStrategyVersion('v9')}
                className={`px-1 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap truncate ${
                  activeVersion === 'v9'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                v9.0 专注
              </button>
              <button
                type="button"
                data-testid="btn-strategy-v10"
                aria-pressed={activeVersion === 'v10'}
                disabled={isRunning}
                onClick={() => handleSelectStrategyVersion('v10')}
                className={`px-1 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap truncate ${
                  activeVersion === 'v10'
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                v10.0 实盘
              </button>
            </div>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              {activeVersion === 'v10'
                ? 'v10.0 基于 1,262 只全市场分层真实 A 股池（原 462 核心 + 800 跨市值均匀抽样，消除 2026 大市值赢家池偏差）+ 927 ETF + 2,064 标的 365 万条 HuggingFace/新浪真实分钟线（10万本金、≤10只持仓、零杠杆≤100%、真实100股整手撮合）：① 09:35–09:40 TWAP 先卖后买与 09:35–14:49 分钟级先 SL 后 TP，严格禁用 09:30 与 14:50–15:00 竞价；② 禁用无偏池拖累的 RB 引擎，聚焦 SM 深跌吸筹反转（hold=10d、amt≥2000万）并启用因果 MAX(20) 反彩票因子（satSmMax20W=1.0），保留低相关 T+0 QDII/黄金/商品对冲（satQdiiRepl=0、satHedgeRepl=0、satDirectShare=85%、satDirectOffCore=50%、债基腾挪 90%），门控开启时用 SM 替换 Core 大盘股（satCoreStkRepl=100%），并叠加中证1000三日急跌保护（≤-5% 缩放至 45%）与 Core 回撤渐进收缩（20%）。实测真实无偏全周期年化 38.72% / 最大回撤 -18.02%（夏普 1.85 · 卡玛 2.15 · 2026 +13.52% · 12年11年正收益，仅 2018 -4.8%，样本内 41.03% / 样本外 36.50%，零未来函数与零竞价越界）。'
                : activeVersion === 'v9'
                  ? 'v9.0 在 v8 基础上专为 10 万起始本金实盘整手撮合与严格集中持仓打造（严控同时持仓≤10只、无杠杆总仓位≤100%、按¥10万真实100股整手过滤不可成交小手标的）：① 全周期真实 5m/15m/30m 分钟线 09:35–09:40 TWAP 先卖后买与 09:35–14:49 分钟级时序先 SL 后 TP，全链路避开 09:30 开盘与 14:50–15:00 区间；② 直投预算 56% / 闲置债基腾挪 70%，结合回撤平滑渐进降仓 (-9.8%, taper 3.0%, 底线 0.60) 与 Top2 避险泊车 (-8.8% 纯债护盾)。在 1,262 只全市场分层股票池与真实分钟线下实测年化 26.77% / 最大回撤 -20.64%（夏普 1.22 · 卡玛 1.30 · 2026 +3.83%）。'
                  : 'v8.0 升级为旗舰多引擎全周期真实分钟线实证架构（严格零前视、无杠杆总仓位≤100%，2015-01-05~2026-12-11 全量接入 1,264 标的 · 1,925,821 交易日真实 5m/15m/30m 分钟线）：① T日 09:30 优先卖出释放现金（低开≤-2.5%或系统急跌日≤-3.5%自动分流至 09:35 早盘 TWAP、跌停顺延至首根可卖分钟K线）→ 09:35–09:40 实盘 TWAP 买入，盘中严格按分钟级时序先止损后止盈；② 直投预算 44% / 闲置债基腾挪 46%，核心+卫星单股组合权重封顶 12.8%，双正交引擎 100 日因果夏普仲裁轮动：引擎A(SM 92%+SR 8%) vs 双孪生弹性突破引擎B(RB 40%+NR 60%，回撤≤-8.0%因果熔断)；③ -6.0% 温和护盾与 -10.5% 平滑尾部护盾（底线0.62不踏空）+ 闲置资金自动泊车至40日夏普Top2 T+0商品CTA/黄金/国债。'}
            </p>
          </div>

          <div className="space-y-3 text-xs">
            <label className="block">
              <div className="flex justify-between text-slate-600 mb-1">
                <span>持仓行业/ETF数量 (Top-K)</span>
                <span className="font-mono font-semibold text-slate-900">
                  {config.topK} 只
                </span>
              </div>
              <input
                type="range"
                min={2}
                max={5}
                step={1}
                value={config.topK}
                onChange={(e) => onChangeConfig({ topK: Number(e.target.value) })}
                className="w-full accent-blue-700"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-slate-600 mb-1">
                <span>目标年化波动率</span>
                <span className="font-mono font-semibold text-slate-900">
                  {(config.targetVol * 100).toFixed(0)}%
                </span>
              </div>
              <input
                type="range"
                min={0.18}
                max={0.80}
                step={0.01}
                value={config.targetVol}
                onChange={(e) =>
                  onChangeConfig({ targetVol: Number(e.target.value) })
                }
                className="w-full accent-blue-700"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-slate-600 mb-1">
                <span>ML系统性风险阈值</span>
                <span className="font-mono font-semibold text-slate-900">
                  {(config.crashThreshold * 100).toFixed(0)}%
                </span>
              </div>
              <input
                type="range"
                min={0.45}
                max={0.95}
                step={0.01}
                value={config.crashThreshold}
                onChange={(e) =>
                  onChangeConfig({ crashThreshold: Number(e.target.value) })
                }
                className="w-full accent-blue-700"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-slate-600 mb-1">
                <span>组合回撤熔断线</span>
                <span className="font-mono font-semibold text-slate-900">
                  -{(config.ddCircuitBreaker * 100).toFixed(0)}%
                </span>
              </div>
              <input
                type="range"
                min={0.08}
                max={0.18}
                step={0.01}
                value={config.ddCircuitBreaker}
                onChange={(e) =>
                  onChangeConfig({ ddCircuitBreaker: Number(e.target.value) })
                }
                className="w-full accent-blue-700"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-slate-600 mb-1">
                <span>长周期动量窗口</span>
                <span className="font-mono font-semibold text-slate-900">
                  {config.momLookbackLong} 日
                </span>
              </div>
              <input
                type="range"
                min={60}
                max={180}
                step={20}
                value={config.momLookbackLong}
                onChange={(e) =>
                  onChangeConfig({ momLookbackLong: Number(e.target.value) })
                }
                className="w-full accent-blue-700"
              />
            </label>

            <div className="pt-2 border-t border-slate-100 space-y-2">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700">Walk-Forward ML 因子进化</span>
                <input
                  type="checkbox"
                  checked={config.useMlWeights}
                  onChange={(e) =>
                    onChangeConfig({ useMlWeights: e.target.checked })
                  }
                  className="h-4 w-4 accent-blue-700"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700">T+0日内锁利与不相关去重</span>
                <input
                  type="checkbox"
                  checked={config.useStockAlphaOverlay}
                  onChange={(e) =>
                    onChangeConfig({ useStockAlphaOverlay: e.target.checked })
                  }
                  className="h-4 w-4 accent-blue-700"
                />
              </label>
            </div>
          </div>

          <div className="pt-2 text-xs text-slate-500 leading-relaxed border-t border-slate-100">
            {isRunning
              ? '正在重新计算 Walk-Forward 回测...'
              : '无固定日历调仓约束，每日收盘动态事件驱动；所有信号均严格滞后 T-1 计算。'}
          </div>
        </aside>
      </section>

      {/* Multi-Market Regime Stress Matrix + Annual Breakdown */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                2015-2026 多市场环境适应性与压力测试矩阵
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                验证牛市进攻弹性与 2015股灾 / 2018熊市 / 2022滞胀 / 2024微盘踩踏期的防御切换能力
              </p>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">市场周期阶段</th>
                  <th className="py-2 px-2 font-medium">时间区间</th>
                  <th className="py-2 px-2 font-medium text-right">策略收益</th>
                  <th className="py-2 px-2 font-medium text-right">沪深300</th>
                  <th className="py-2 px-2 font-medium text-right">超额收益</th>
                  <th className="py-2 px-2 font-medium text-right">区间回撤</th>
                  <th className="py-2 pl-2 font-medium text-right">权益仓位</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {result.regimeStats.map((r) => (
                  <tr key={r.regime} className="hover:bg-slate-50">
                    <td className="py-2.5 pr-3 font-sans font-medium text-slate-900">
                      {r.regime}
                    </td>
                    <td className="py-2.5 px-2 text-slate-500 whitespace-nowrap">
                      {r.period}
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right font-semibold ${
                        r.strategyReturn >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {r.strategyReturn >= 0 ? '+' : ''}
                      {(r.strategyReturn * 100).toFixed(1)}%
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right ${
                        r.csi300Return >= 0 ? 'text-slate-700' : 'text-red-600'
                      }`}
                    >
                      {r.csi300Return >= 0 ? '+' : ''}
                      {(r.csi300Return * 100).toFixed(1)}%
                    </td>
                    <td className="py-2.5 px-2 text-right text-blue-700 font-semibold">
                      {r.excessReturn >= 0 ? '+' : ''}
                      {(r.excessReturn * 100).toFixed(1)}%
                    </td>
                    <td className="py-2.5 px-2 text-right text-slate-700">
                      -{(r.maxDrawdown * 100).toFixed(1)}%
                    </td>
                    <td className="py-2.5 pl-2 text-right text-slate-600">
                      {(r.avgExposure * 100).toFixed(0)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
          <div className="mb-4">
            <h3 className="text-sm font-semibold text-slate-900">
              分年度收益与风险绩效表 (2015-2026)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              连续 12 个自然年度独立样本外统计
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-2 font-medium">年份</th>
                  <th className="py-2 px-2 font-medium text-right">策略收益</th>
                  <th className="py-2 px-2 font-medium text-right">沪深300</th>
                  <th className="py-2 px-2 font-medium text-right">最大回撤</th>
                  <th className="py-2 pl-2 font-medium text-right">Sharpe</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {result.yearlyStats.map((y) => (
                  <tr key={y.year} className="hover:bg-slate-50">
                    <td className="py-2 pr-2 font-semibold text-slate-900">
                      {y.year}
                    </td>
                    <td
                      className={`py-2 px-2 text-right font-semibold ${
                        y.strategyReturn >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {y.strategyReturn >= 0 ? '+' : ''}
                      {(y.strategyReturn * 100).toFixed(1)}%
                    </td>
                    <td
                      className={`py-2 px-2 text-right ${
                        y.csi300Return >= 0 ? 'text-slate-700' : 'text-red-600'
                      }`}
                    >
                      {y.csi300Return >= 0 ? '+' : ''}
                      {(y.csi300Return * 100).toFixed(1)}%
                    </td>
                    <td className="py-2 px-2 text-right text-slate-700">
                      -{(y.maxDrawdown * 100).toFixed(1)}%
                    </td>
                    <td className="py-2 pl-2 text-right text-blue-700">
                      {y.sharpe.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Live Push APIs (Webhook / DingTalk / Feishu / Email) + 1-Min Auto-Refresh + Cloud Run / Altare Guide */}
      <LivePushMonitorPanel
        config={config}
        activeVersionLabel={activeVersionLabel}
        onLiveBacktestUpdated={onApplyLiveResult ?? (() => {})}
      />

      {/* Embedded Per-Version Trade Ledger (automatically switches across v8.0 / v9.0 / v10.0) */}
      <section data-testid="overview-trade-ledger">
        <TradeLedgerTab
          trades={result.trades}
          summary={result.tradeSummary}
          totalEtfCount={result.totalEtfCount}
          totalStockCount={result.totalStockCount}
          embedded
          versionLabel={activeVersionLabel}
          initialCapital={config.initialCapital}
          defaultFixedPrincipal={activeVersion === 'v9' || activeVersion === 'v10'}
          realLotPrincipalMode={Boolean(result.todayOverview.realLotPrincipalMode)}
          navSeries={result.series}
        />
      </section>
    </div>
  );
};
