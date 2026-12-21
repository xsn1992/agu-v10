import React, { useState } from 'react';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useEffect, useMemo } from 'react';
import { TodayOverviewSummary } from '../quant/types';
import {
  scaleHeldPositionsForPrincipal,
  scaleRealLotHoldingsToCompounded,
  shouldDefaultFixedPrincipal,
} from '../quant/livePrincipalSizing';

interface TodayOverviewCardProps {
  today: TodayOverviewSummary;
  isLoadingIntraday?: boolean;
  execModeLabel?: string;
  initialCapital?: number;
  useV9Alpha?: boolean;
}

export const TodayOverviewCard: React.FC<TodayOverviewCardProps> = ({
  today,
  isLoadingIntraday = false,
  execModeLabel = '09:35–09:50 分批先卖 / 09:50–10:05 分批后买 (TWAP低滑点 · 零前视)',
  initialCapital = 100_000,
  useV9Alpha = false,
}) => {
  const [showBenchmark, setShowBenchmark] = useState(true);
  const [useFixedPrincipal, setUseFixedPrincipal] = useState(() =>
    shouldDefaultFixedPrincipal({ useV9Alpha, initialCapital })
  );

  useEffect(() => {
    setUseFixedPrincipal(shouldDefaultFixedPrincipal({ useV9Alpha, initialCapital }));
  }, [useV9Alpha, initialCapital]);

  const isEngineRealLot = Boolean(today.realLotPrincipalMode);
  const enginePositionsClean = useMemo(
    () => today.heldPositions.filter((p) => p.shares >= 100),
    [today.heldPositions]
  );

  const scaledHoldings = useMemo(() => {
    if (isEngineRealLot) {
      if (useFixedPrincipal) return null;
      return scaleRealLotHoldingsToCompounded(
        enginePositionsClean,
        today.strategyNav ?? 1,
        initialCapital
      );
    }
    if (!useFixedPrincipal) return null;
    return scaleHeldPositionsForPrincipal(today.heldPositions, initialCapital);
  }, [isEngineRealLot, useFixedPrincipal, enginePositionsClean, today.heldPositions, today.strategyNav, initialCapital]);

  const displayedPositions = scaledHoldings ? scaledHoldings.positions : enginePositionsClean;
  const totalCompoundedMv = isEngineRealLot
    ? scaleRealLotHoldingsToCompounded(
        enginePositionsClean,
        today.strategyNav ?? 1,
        initialCapital
      ).totalMarketValueRmb
    : today.heldPositions.reduce((s, p) => s + (p.marketValueRmb ?? 0), 0);

  const dailyRetBps =
    today.dailyReturnBps ?? Number((today.dailyReturnPct * 100).toFixed(1));
  const factorSumBps = today.factorContributions.reduce(
    (s, f) => s + f.contributionBps,
    0
  );
  const ddValues = today.intradayDrawdownSeries.flatMap((pt) =>
    showBenchmark
      ? [pt.strategyDrawdownPct, pt.benchmarkDrawdownPct]
      : [pt.strategyDrawdownPct]
  );
  const minDd = ddValues.length > 0 ? Math.min(...ddValues) : -5;
  const maxDd = ddValues.length > 0 ? Math.max(...ddValues) : 0;
  const ddSpan = Math.max(0.15, maxDd - minDd);
  const yDomainMin = Number((minDd - ddSpan * 0.15).toFixed(2));
  const yDomainMax = Number(Math.min(0, maxDd + ddSpan * 0.12).toFixed(2));

  const bpsValues = today.factorContributions.map((f) => f.contributionBps);
  const maxAbsBps = Math.max(1.5, ...bpsValues.map((v) => Math.abs(v)));
  const xBpsBound = Number((maxAbsBps * 1.35).toFixed(1));

  return (
    <section
      className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      data-testid="today-overview-card"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-base font-semibold text-slate-900">
              今日实时概览
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {today.date} · {isLoadingIntraday ? '同步30分钟盘中实况...' : today.dataSourceLabel}
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            T-1 收盘 ({today.prevDate}) 生成信号 → T 日 {execModeLabel} · 实时跟踪盘中水下回撤与 T-1 多因子/避险收益拆解
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-xs font-mono tabular-nums">
          <div>
            <div className="text-slate-500 font-sans">今日净收益</div>
            <div
              className={`text-base font-bold mt-0.5 ${
                today.dailyReturnPct >= 0 ? 'text-emerald-700' : 'text-red-600'
              }`}
              data-testid="today-daily-return"
            >
              {today.dailyReturnPct >= 0 ? '+' : ''}
              {today.dailyReturnPct.toFixed(2)}%
              <span className="text-[11px] font-normal text-slate-400 ml-1">
                ({dailyRetBps >= 0 ? '+' : ''}
                {dailyRetBps.toFixed(1)} bps)
              </span>
            </div>
          </div>

          <div>
            <div className="text-slate-500 font-sans">当前实时回撤</div>
            <div className="text-base font-bold text-slate-900 mt-0.5">
              {today.currentDrawdownPct.toFixed(2)}%
              <span className="text-[11px] font-normal text-slate-400 ml-1">
                / 基准 {today.benchmarkDrawdownPct.toFixed(2)}%
              </span>
            </div>
          </div>

          <div>
            <div className="text-slate-500 font-sans">盘中最大回撤</div>
            <div className="text-base font-bold text-red-600 mt-0.5">
              {today.intradayMaxDrawdownPct.toFixed(2)}%
            </div>
          </div>

          <div>
            <div className="text-slate-500 font-sans">今日权益 / 避险</div>
            <div className="text-base font-bold text-blue-700 mt-0.5">
              {today.equityExposurePct.toFixed(1)}%
              <span className="text-slate-400 font-normal mx-1">/</span>
              <span className="text-slate-700">{today.hedgeExposurePct.toFixed(1)}%</span>
            </div>
          </div>
        </div>
      </div>

      {/* Dual Recharts Visualization */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* Left: Today Intraday Real-Time Drawdown */}
        <div className="xl:col-span-7 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-4">
              <h3 className="text-xs font-semibold text-slate-800">
                当天盘中实时回撤情况 (%)
              </h3>
              <div className="hidden sm:flex items-center gap-3 text-[11px] text-slate-500">
                <span className="flex items-center gap-1.5">
                  <span className="w-2.5 h-0.5 bg-red-600 inline-block" />
                  策略盘中回撤
                </span>
                {showBenchmark && (
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-0.5 bg-slate-400 inline-block" />
                    沪深300回撤
                  </span>
                )}
              </div>
            </div>

            <div
              className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200"
              role="group"
              aria-label="盘中回撤视角切换"
            >
              <button
                type="button"
                onClick={() => setShowBenchmark(true)}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  showBenchmark
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                对比基准
              </button>
              <button
                type="button"
                onClick={() => setShowBenchmark(false)}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  !showBenchmark
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                仅策略放大
              </button>
            </div>
          </div>

          <div className="h-[220px] w-full" data-testid="today-intraday-drawdown-chart">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={today.intradayDrawdownSeries}
                margin={{ top: 8, right: 16, left: 2, bottom: 2 }}
              >
                <defs>
                  <linearGradient id="todayDdFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#dc2626" stopOpacity={0.18} />
                    <stop offset="95%" stopColor="#dc2626" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="#e2e8f0"
                  vertical={false}
                />
                <XAxis
                  dataKey="time"
                  padding={{ left: 14, right: 10 }}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tickLine={false}
                />
                <YAxis
                  domain={[yDomainMin, yDomainMax]}
                  tickFormatter={(v: number) =>
                    `${v.toFixed(ddSpan < 1 ? 2 : 1)}%`
                  }
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  width={58}
                />
                <ReferenceLine y={0} stroke="#cbd5e1" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#ffffff',
                    borderColor: '#e2e8f0',
                    borderRadius: '6px',
                    fontSize: '12px',
                    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.08)',
                  }}
                  formatter={(value: unknown, name: unknown, item: { payload?: { strategyIntradayRetPct?: number; benchmarkIntradayRetPct?: number } }) => {
                    const num = Number(value ?? 0);
                    if (name === 'strategyDrawdownPct') {
                      const ret = item?.payload?.strategyIntradayRetPct ?? 0;
                      return [
                        `${num.toFixed(2)}% (日内 ${ret >= 0 ? '+' : ''}${ret.toFixed(2)}%)`,
                        '策略回撤',
                      ];
                    }
                    const bret = item?.payload?.benchmarkIntradayRetPct ?? 0;
                    return [
                      `${num.toFixed(2)}% (日内 ${bret >= 0 ? '+' : ''}${bret.toFixed(2)}%)`,
                      '沪深300回撤',
                    ];
                  }}
                />
                {showBenchmark && (
                  <Line
                    type="monotone"
                    dataKey="benchmarkDrawdownPct"
                    stroke="#94a3b8"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    dot={false}
                    isAnimationActive={false}
                  />
                )}
                <Area
                  type="monotone"
                  dataKey="strategyDrawdownPct"
                  stroke="#dc2626"
                  strokeWidth={2}
                  fill="url(#todayDdFill)"
                  dot={{ r: 2.5, fill: '#dc2626', strokeWidth: 0 }}
                  activeDot={{ r: 4, fill: '#dc2626' }}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Right: Today Multi-Factor Contribution Breakdown */}
        <div className="xl:col-span-5 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-2">
            <h3 className="text-xs font-semibold text-slate-800">
              今日多因子收益贡献度 (bps)
            </h3>
            <span className="text-[11px] font-mono tabular-nums text-slate-500">
              净贡献合计{' '}
              <strong
                className={
                  factorSumBps >= 0 ? 'text-emerald-700' : 'text-red-600'
                }
              >
                {factorSumBps >= 0 ? '+' : ''}
                {factorSumBps.toFixed(1)} bps
              </strong>
              {' · '}沪深300 {today.csi300DailyReturnPct >= 0 ? '+' : ''}
              {today.csi300DailyReturnPct.toFixed(2)}%
            </span>
          </div>

          <div className="h-[220px] w-full" data-testid="today-factor-contribution-chart">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={today.factorContributions}
                layout="vertical"
                margin={{ top: 4, right: 56, left: 6, bottom: 2 }}
              >
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="#e2e8f0"
                  horizontal={false}
                />
                <XAxis
                  type="number"
                  domain={[-xBpsBound, xBpsBound]}
                  tickFormatter={(v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={{ stroke: '#cbd5e1' }}
                  tickLine={false}
                />
                <YAxis
                  type="category"
                  dataKey="shortLabel"
                  width={92}
                  tick={{ fontSize: 11, fill: '#334155' }}
                  axisLine={false}
                  tickLine={false}
                />
                <ReferenceLine x={0} stroke="#94a3b8" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#ffffff',
                    borderColor: '#e2e8f0',
                    borderRadius: '6px',
                    fontSize: '12px',
                    boxShadow: '0 2px 8px rgba(15, 23, 42, 0.08)',
                  }}
                  formatter={(_val: unknown, _name: unknown, item: { payload?: { label?: string; contributionPct?: number; contributionBps?: number; factorWeightPct?: number } }) => {
                    const p = item?.payload;
                    const bps = p?.contributionBps ?? 0;
                    const pct = p?.contributionPct ?? 0;
                    const wt = p?.factorWeightPct ?? 0;
                    const wtText = wt > 0 ? ` · 因子权重 ${wt.toFixed(1)}%` : '';
                    return [
                      `${bps >= 0 ? '+' : ''}${bps.toFixed(1)} bps (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%)${wtText}`,
                      p?.label ?? '因子贡献',
                    ];
                  }}
                />
                <Bar
                  dataKey="contributionBps"
                  barSize={16}
                  radius={[3, 3, 3, 3]}
                  isAnimationActive={false}
                >
                  {today.factorContributions.map((entry) => (
                    <Cell
                      key={entry.key}
                      fill={
                        entry.contributionBps > 0.01
                          ? '#047857'
                          : entry.contributionBps < -0.01
                            ? '#dc2626'
                            : '#94a3b8'
                      }
                    />
                  ))}
                  <LabelList
                    dataKey="contributionBps"
                    content={(props) => {
                      const x = Number(props.x ?? 0);
                      const y = Number(props.y ?? 0);
                      const w = Number(props.width ?? 0);
                      const h = Number(props.height ?? 16);
                      const val = Number(props.value ?? 0);
                      const isNeg = val < -0.001;
                      const tx = isNeg ? x + Math.min(w, 0) - 6 : x + Math.max(w, 0) + 6;
                      return (
                        <text
                          x={tx}
                          y={y + h / 2 + 4}
                          textAnchor={isNeg ? 'end' : 'start'}
                          fontSize={11}
                          fill={isNeg ? '#dc2626' : val > 0.001 ? '#047857' : '#64748b'}
                          fontFamily="var(--font-mono)"
                        >
                          {val >= 0 ? '+' : ''}
                          {val.toFixed(1)}
                        </text>
                      );
                    }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Current Held Positions: Portfolio Weight % + Cost-Basis Unrealized PnL Table */}
      <div
        className="pt-4 border-t border-slate-200 space-y-3"
        data-testid="current-holdings-table"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h3 className="text-xs font-semibold text-slate-900">
              目前实盘持仓明细 · 占总仓位占比 · 买入以来盈亏
            </h3>
            <span className="text-[11px] font-mono text-slate-500">
              共 {displayedPositions.length} 只标的
            </span>
            <div
              className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200"
              role="group"
              aria-label="持仓金额口径切换"
            >
              <button
                type="button"
                data-testid="holdings-mode-principal"
                onClick={() => setUseFixedPrincipal(true)}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  useFixedPrincipal
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                按 ¥{(initialCapital / 10000).toFixed(0)}万 实盘本金
              </button>
              <button
                type="button"
                data-testid="holdings-mode-compound"
                onClick={() => setUseFixedPrincipal(false)}
                className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  !useFixedPrincipal
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                按复利累计 ({totalCompoundedMv >= 10000 ? `¥${(totalCompoundedMv / 10000).toFixed(0)}万` : '复利'})
              </button>
            </div>
          </div>

          {displayedPositions.length > 0 && (() => {
            const totalWeight = displayedPositions.reduce((s, p) => s + p.weightPct, 0);
            const totalMv = scaledHoldings
              ? scaledHoldings.totalMarketValueRmb
              : displayedPositions.reduce((s, p) => s + (p.marketValueRmb ?? 0), 0);
            const totalUnrealized = scaledHoldings
              ? scaledHoldings.totalUnrealizedPnlRmb
              : displayedPositions.reduce((s, p) => s + (p.unrealizedPnlRmb ?? 0), 0);
            const totalCostBase = totalMv - totalUnrealized;
            const totalUnrealizedPct = scaledHoldings
              ? scaledHoldings.totalUnrealizedPnlPct
              : totalCostBase > 0
                ? (totalUnrealized / totalCostBase) * 100
                : 0;
            const cashPct = scaledHoldings
              ? scaledHoldings.cashExposurePct
              : (today.cashExposurePct ?? 0);

            return (
              <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono tabular-nums text-slate-600">
                <span>
                  持仓总占比:{' '}
                  <strong className="text-slate-900">
                    {useFixedPrincipal && scaledHoldings
                      ? `${((totalMv / Math.max(10_000, initialCapital)) * 100).toFixed(1)}% (目标${totalWeight.toFixed(1)}%)`
                      : isEngineRealLot && useFixedPrincipal
                        ? `${((totalMv / Math.max(10_000, initialCapital)) * 100).toFixed(1)}%`
                        : `${totalWeight.toFixed(1)}%`}
                  </strong>
                </span>
                {cashPct >= 0.1 && (
                  <span>
                    现金保留:{' '}
                    <strong className="text-slate-700">
                      {cashPct.toFixed(1)}%
                    </strong>
                  </span>
                )}
                <span>
                  持仓市值:{' '}
                  <strong className="text-slate-900" data-testid="holdings-total-mv">
                    {totalMv >= 100000
                      ? `¥${(totalMv / 10000).toFixed(2)}万`
                      : `¥${totalMv.toLocaleString()} (${(totalMv / 10000).toFixed(2)}万)`}
                  </strong>
                </span>
                <span>
                  持仓买入以来总盈亏:{' '}
                  <strong
                    className={
                      totalUnrealized >= 0 ? 'text-emerald-700' : 'text-red-600'
                    }
                  >
                    {totalUnrealized >= 0 ? '+' : ''}¥
                    {Math.round(totalUnrealized).toLocaleString()} (
                    {totalUnrealizedPct >= 0 ? '+' : ''}
                    {totalUnrealizedPct.toFixed(2)}%)
                  </strong>
                </span>
              </div>
            );
          })()}
        </div>

        {displayedPositions.length === 0 ? (
          <div className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-4 text-center">
            当前组合空仓防御（100% 现金保留）。
          </div>
        ) : (
          <>
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pl-3 pr-2 font-medium">标的</th>
                    <th className="py-2 px-2 font-medium">板块 / 规则</th>
                    <th className="py-2 px-2 font-medium">买入日期</th>
                    <th className="py-2 px-2 font-medium text-right">
                      <div>占总仓位占比</div>
                      <div className="text-[10px] font-normal text-slate-400">
                        计息权重 / 收盘比
                      </div>
                    </th>
                    <th className="py-2 px-2 font-medium text-right">股数 / 市值</th>
                    <th className="py-2 px-2 font-medium text-right">买入均价 / 现价</th>
                    <th className="py-2 px-2 font-medium text-right">今日标的涨跌</th>
                    <th className="py-2 px-2 font-medium text-right">
                      <div>对组合贡献</div>
                      <div className="text-[10px] font-normal text-slate-400">
                        仓位 × 涨跌
                      </div>
                    </th>
                    <th className="py-2 pl-2 pr-3 font-medium text-right">买入以来盈亏</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {displayedPositions.map((pos) => {
                    const pnlRmb = pos.unrealizedPnlRmb ?? 0;
                    const pnlPct = pos.unrealizedPnlPct ?? 0;
                    const mv = pos.marketValueRmb ?? 0;
                    const contribBps =
                      pos.contributionBps ??
                      Number((pos.contributionPct * 100).toFixed(1));
                    const closingW = pos.closingWeightPct ?? pos.weightPct;
                    const showClosingDrift = Math.abs(closingW - pos.weightPct) >= 0.05;
                    const ruleText =
                      pos.assetType === 'stock'
                        ? '个股 T+1'
                        : pos.isTZero
                          ? 'ETF T+0'
                          : 'ETF T+1';

                    return (
                      <tr
                        key={pos.id}
                        data-testid={`holding-row-${pos.code}`}
                        className="hover:bg-slate-50/80"
                      >
                        <td className="py-2 pl-3 pr-2 whitespace-nowrap">
                          <div className="font-semibold text-slate-900">{pos.code}</div>
                          <div className="font-sans text-[11px] text-slate-600">
                            {pos.name}
                          </div>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap font-sans">
                          <div className="text-slate-700">{pos.sector || '行业ETF'}</div>
                          <div className="text-[11px] text-slate-500">{ruleText}</div>
                        </td>
                        <td className="py-2 px-2 whitespace-nowrap text-slate-700">
                          <div>{pos.entryDate || '--'}</div>
                          <div className="text-[11px] text-slate-400">
                            已持 {pos.holdingDays ?? 0} 交易日
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap">
                          <div className="font-semibold text-blue-700">
                            {pos.weightPct.toFixed(2)}%
                          </div>
                          {showClosingDrift ? (
                            <div className="text-[10px] text-slate-400">
                              收盘 {closingW.toFixed(2)}%
                            </div>
                          ) : (
                            <div className="w-20 ml-auto mt-1 h-1.5 bg-slate-100 rounded-xs overflow-hidden">
                              <div
                                className="h-full bg-blue-600"
                                style={{
                                  width: `${Math.min(100, Math.max(2, pos.weightPct))}%`,
                                }}
                              />
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap text-slate-700">
                          <div>{(pos.shares ?? 0).toLocaleString()} 股</div>
                          <div className="text-[11px] text-slate-500">
                            {mv >= 100000
                              ? `¥${(mv / 10000).toFixed(2)}万`
                              : `¥${mv.toLocaleString()}`}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap text-slate-700">
                          <div>¥{(pos.avgCostPrice ?? 0).toFixed(4)}</div>
                          <div className="text-[11px] text-slate-500">
                            现价 ¥{(pos.currentPrice ?? 0).toFixed(4)}
                          </div>
                        </td>
                        <td
                          className={`py-2 px-2 text-right whitespace-nowrap font-semibold ${
                            pos.dailyReturnPct >= 0 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          <div>
                            {pos.dailyReturnPct >= 0 ? '+' : ''}
                            {pos.dailyReturnPct.toFixed(2)}%
                          </div>
                          {pos.boughtTodayAtOpen && (
                            <div className="font-sans text-[10px] font-normal text-blue-700">
                              今日开盘买入
                            </div>
                          )}
                          {pos.intradayT0Locked && (
                            <div className="font-sans text-[10px] font-normal text-amber-700">
                              T+0 盘中锁盈
                            </div>
                          )}
                        </td>
                        <td
                          className={`py-2 px-2 text-right whitespace-nowrap font-semibold ${
                            pos.contributionPct >= 0 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          <div>
                            {pos.contributionPct >= 0 ? '+' : ''}
                            {pos.contributionPct.toFixed(3)}%
                          </div>
                          <div className="text-[11px] font-normal text-slate-500">
                            {contribBps >= 0 ? '+' : ''}
                            {contribBps.toFixed(1)} bps
                          </div>
                        </td>
                        <td
                          className={`py-2 pl-2 pr-3 text-right whitespace-nowrap font-semibold ${
                            pnlPct >= 0 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          <div>
                            {pnlPct >= 0 ? '+' : ''}
                            {pnlPct.toFixed(2)}%
                          </div>
                          <div className="text-[11px] font-normal">
                            {pnlRmb >= 0 ? '+' : ''}¥{Math.round(pnlRmb).toLocaleString()}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {(() => {
              const heldContribPct = today.heldPositions.reduce(
                (s, p) => s + p.contributionPct,
                0
              );
              const closedPct = today.closedTodayContributionPct ?? 0;
              const showClosed = Math.abs(closedPct) >= 0.0005;
              const sumContribPct = today.grossReturnPct ?? heldContribPct + closedPct;
              const costPct = today.dailyCostPct ?? 0;
              const netExactPct = sumContribPct - costPct;
              const heldContribBps = today.heldPositions.reduce(
                (s, p) => s + (p.contributionBps ?? p.contributionPct * 100),
                0
              );

              return (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-md px-3 py-2 text-[11px] font-mono tabular-nums text-slate-600"
                  data-testid="today-return-reconciliation"
                >
                  <span>
                    今日净收益核验：Σ(持仓贡献){' '}
                    <strong className="text-slate-900">
                      {heldContribPct >= 0 ? '+' : ''}
                      {heldContribPct.toFixed(3)}% ({heldContribBps >= 0 ? '+' : ''}
                      {heldContribBps.toFixed(1)} bps)
                    </strong>
                    {showClosed && (
                      <>
                        {' + '}今日平仓/卖出贡献{' '}
                        <strong className="text-slate-900">
                          {closedPct >= 0 ? '+' : ''}
                          {closedPct.toFixed(3)}%
                        </strong>
                      </>
                    )}
                    {' − '}交易摩擦{' '}
                    <strong className="text-slate-900">{costPct.toFixed(3)}%</strong>
                    {' = '}
                    <strong
                      className={
                        netExactPct >= 0 ? 'text-emerald-700' : 'text-red-600'
                      }
                    >
                      {netExactPct >= 0 ? '+' : ''}
                      {netExactPct.toFixed(3)}% ({dailyRetBps >= 0 ? '+' : ''}
                      {dailyRetBps.toFixed(1)} bps)
                    </strong>
                  </span>
                  <span className="font-sans text-slate-500">
                    每行「对组合贡献」= 该行「计息权重 × 今日标的涨跌」（含当日开盘新买按开盘价起算）
                  </span>
                </div>
              );
            })()}
          </>
        )}
      </div>
    </section>
  );
};
