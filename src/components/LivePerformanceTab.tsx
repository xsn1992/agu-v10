import React, { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  computeLivePerformanceSummary,
  DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
  normalizeLiveHeldPositions,
  upsertArchiveFromBacktest,
} from '../quant/liveHistoryStore';
import {
  BacktestResult,
  LiveDailySnapshot,
  LiveHistoryHeldPosition,
  V9LiveHistoryArchive,
} from '../quant/types';

interface LivePerformanceApiResponse {
  ok: boolean;
  archive: V9LiveHistoryArchive;
  currentHoldings: LiveHistoryHeldPosition[];
  session?: {
    dateStr: string;
    clockText: string;
    phaseLabel: string;
  };
}

interface LivePerformanceTabProps {
  result: BacktestResult;
}

function formatPnlRmb(val: number): string {
  const rounded = Math.round(val);
  return `${rounded >= 0 ? '+' : '-'}¥${Math.abs(rounded).toLocaleString()}`;
}

export const LivePerformanceTab: React.FC<LivePerformanceTabProps> = ({
  result,
}) => {
  const [apiData, setApiData] = useState<LivePerformanceApiResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [tradeQuery, setTradeQuery] = useState('');
  const [sideFilter, setSideFilter] = useState<'all' | 'buy' | 'sell'>('all');
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | 'win' | 'loss'>('all');
  const [tradePage, setTradePage] = useState(1);
  const [auditView, setAuditView] = useState<'daily' | 'runs'>('daily');

  const fetchLivePerformance = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const resp = await fetch('/api/live-performance');
      const json = (await resp.json()) as LivePerformanceApiResponse & { error?: string };
      if (!resp.ok || !json.ok || !json.archive) {
        throw new Error(json?.error || '无法加载实盘绩效记录');
      }
      setApiData(json);
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : '加载实盘绩效档案失败，已切换本地策略计算结果'
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void fetchLivePerformance();
  }, []);

  // Always keep archive seamlessly populated from live V10 backtest if server endpoint is refreshing
  const effectiveArchive = useMemo<V9LiveHistoryArchive>(() => {
    if (apiData?.archive) return apiData.archive;
    return upsertArchiveFromBacktest(null, {
      result,
      sinceDate: DEFAULT_LIVE_ARCHIVE_SINCE_DATE,
      recordedAtCst: `${result.dailyReview.date} 15:00:00`,
    }).archive;
  }, [apiData, result]);

  const summary = useMemo(
    () => computeLivePerformanceSummary(effectiveArchive),
    [effectiveArchive]
  );

  const currentHoldings = useMemo<LiveHistoryHeldPosition[]>(() => {
    if (apiData?.currentHoldings && apiData.currentHoldings.length > 0) {
      return apiData.currentHoldings.filter((p) => p.shares >= 100);
    }
    return normalizeLiveHeldPositions(result.todayOverview.heldPositions);
  }, [apiData, result.todayOverview.heldPositions]);

  const holdingsTotalMv = useMemo(
    () => currentHoldings.reduce((acc, p) => acc + p.marketValueRmb, 0),
    [currentHoldings]
  );
  const holdingsTotalPnl = useMemo(
    () => currentHoldings.reduce((acc, p) => acc + p.unrealizedPnlRmb, 0),
    [currentHoldings]
  );
  const latestSnap = summary.latestSnapshot;

  const chartData = useMemo(() => {
    const snaps = effectiveArchive.dailySnapshots;
    if (snaps.length === 0) return [];
    const baseNav = snaps[0].nav || 1;
    const baseCsi = snaps[0].csi300Nav || 1;
    return snaps.map((s) => ({
      date: s.date.slice(5),
      fullDate: s.date,
      strategyPct: Number(((s.nav / baseNav - 1) * 100).toFixed(2)),
      csi300Pct: Number(((s.csi300Nav / baseCsi - 1) * 100).toFixed(2)),
      dailyReturnPct: s.dailyReturnPct,
      drawdownPct: s.maxDrawdownPct,
    }));
  }, [effectiveArchive.dailySnapshots]);

  const filteredTrades = useMemo(() => {
    const q = tradeQuery.trim().toLowerCase();
    const list = [...effectiveArchive.trades]
      .filter((t) => t.shares >= 100)
      .reverse()
      .filter((t) => {
        if (sideFilter === 'buy' && t.side !== 'BUY' && t.side !== 'ADD') {
          return false;
        }
        if (
          sideFilter === 'sell' &&
          t.side !== 'SELL' &&
          t.side !== 'REDUCE'
        ) {
          return false;
        }
        if (outcomeFilter === 'win') {
          if (t.realizedPnlRmb === null || t.realizedPnlRmb <= 0) return false;
        }
        if (outcomeFilter === 'loss') {
          if (t.realizedPnlRmb === null || t.realizedPnlRmb >= 0) return false;
        }
        if (q) {
          const hay = `${t.code} ${t.name} ${t.reason} ${t.date}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    return list;
  }, [effectiveArchive.trades, tradeQuery, sideFilter, outcomeFilter]);

  const pageSize = 20;
  const totalPages = Math.max(1, Math.ceil(filteredTrades.length / pageSize));
  const safePage = Math.min(tradePage, totalPages);
  const pageTrades = filteredTrades.slice(
    (safePage - 1) * pageSize,
    safePage * pageSize
  );

  const recentSnapshotsDesc = useMemo<LiveDailySnapshot[]>(
    () => [...effectiveArchive.dailySnapshots].reverse().slice(0, 45),
    [effectiveArchive.dailySnapshots]
  );

  return (
    <div className="space-y-6" data-testid="live-performance-page">
      {/* Header Bar */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-display font-bold text-slate-900 text-balance">
            {effectiveArchive.strategyVersion === 'v9' ? 'V9' : 'V10'} 实盘绩效档案与历史交易清单
          </h2>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            <span>实盘本金 ¥{effectiveArchive.initialCapital.toLocaleString()}</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>严格 100 股整手执行</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>已归档交易 {summary.totalTrades} 笔</span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>
              最新更新{' '}
              {effectiveArchive.updatedAt || `${latestSnap?.date ?? result.dailyReview.date}`}
            </span>
          </p>
        </div>

        <button
          type="button"
          onClick={fetchLivePerformance}
          disabled={isLoading}
          className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>{isLoading ? '同步档案中...' : '刷新实盘档案'}</span>
        </button>
      </section>

      {loadError && (
        <div
          role="status"
          className="bg-amber-50 border border-amber-200 text-amber-900 text-xs px-4 py-2.5 rounded-lg"
        >
          {loadError}
        </div>
      )}

      {/* 4-Column KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">2026 实盘区间累计收益</div>
          <div
            className={`mt-1.5 text-2xl font-mono font-bold tabular-nums ${
              summary.ytdReturnPct >= 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {summary.ytdReturnPct >= 0 ? '+' : ''}
            {summary.ytdReturnPct.toFixed(2)}%
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            沪深300 {summary.csi300YtdReturnPct >= 0 ? '+' : ''}
            {summary.csi300YtdReturnPct.toFixed(2)}% · 超额{' '}
            {summary.excessYtdPct >= 0 ? '+' : ''}
            {summary.excessYtdPct.toFixed(2)}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">近期走势与最大回撤</div>
          <div
            className={`mt-1.5 text-2xl font-mono font-bold tabular-nums ${
              summary.last7DaysReturnPct >= 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            近7日 {summary.last7DaysReturnPct >= 0 ? '+' : ''}
            {summary.last7DaysReturnPct.toFixed(2)}%
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            当日 {latestSnap ? `${latestSnap.dailyReturnPct >= 0 ? '+' : ''}${latestSnap.dailyReturnPct.toFixed(2)}%` : '0.00%'} · 区间最大回撤{' '}
            {summary.ytdMaxDrawdownPct.toFixed(2)}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">已平仓交易胜率与实现盈亏</div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-slate-900 tabular-nums">
            {summary.winRatePct.toFixed(1)}%
            <span className="text-sm font-semibold ml-2 text-slate-600">
              ({summary.winCount}胜 / {summary.lossCount}负)
            </span>
          </div>
          <div
            className={`mt-1 text-xs font-mono tabular-nums ${
              summary.totalRealizedPnlRmb >= 0 ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            已实现 {formatPnlRmb(summary.totalRealizedPnlRmb)} · 均笔{' '}
            {summary.avgClosedPnlPct >= 0 ? '+' : ''}
            {summary.avgClosedPnlPct.toFixed(2)}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">当前持仓市值与浮盈亏</div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-slate-900 tabular-nums">
            ¥{holdingsTotalMv.toLocaleString()}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            持仓 {currentHoldings.length} 只 · 现金 ¥
            {(latestSnap?.cashRmb ?? 0).toLocaleString()} · 浮盈亏{' '}
            <span
              className={
                holdingsTotalPnl >= 0 ? 'text-red-600 font-medium' : 'text-emerald-700 font-medium'
              }
            >
              {formatPnlRmb(holdingsTotalPnl)}
            </span>
          </div>
        </div>
      </section>

      {/* 2-Column Analytical Band: Equity Curve + Symbol Attribution */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex flex-wrap items-baseline justify-between gap-2 mb-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                2026 实盘净值累计收益率对比曲线 (%)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {effectiveArchive.strategyVersion === 'v9' ? 'V9' : 'V10'} 策略累计收益率 vs 沪深300基准（基于历史每日归档快照）
              </p>
            </div>
            <div className="text-xs text-slate-500 font-mono tabular-nums">
              {effectiveArchive.dailySnapshots[0]?.date ?? ''} — {latestSnap?.date ?? ''}
            </div>
          </div>

          <div className="h-72 w-full min-h-[260px]">
            {chartData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: -12, bottom: 0 }}>
                  <defs>
                    <linearGradient id="livePerfGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#1d4ed8" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#1d4ed8" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    minTickGap={24}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v) => `${v}%`}
                  />
                  <Tooltip
                    formatter={(value, name) => {
                      const num = Number(value ?? 0);
                      return [
                        `${num >= 0 ? '+' : ''}${num.toFixed(2)}%`,
                        name === 'strategyPct'
                          ? `${effectiveArchive.strategyVersion === 'v9' ? 'V9' : 'V10'} 策略累计收益`
                          : '沪深300基准',
                      ];
                    }}
                    labelFormatter={(_, payload) =>
                      payload?.[0]?.payload?.fullDate
                        ? `交易日 ${payload[0].payload.fullDate}`
                        : ''
                    }
                    contentStyle={{
                      fontSize: '12px',
                      borderColor: '#e2e8f0',
                      borderRadius: '6px',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="strategyPct"
                    name="strategyPct"
                    stroke="#1d4ed8"
                    strokeWidth={2}
                    fill="url(#livePerfGrad)"
                  />
                  <Line
                    type="monotone"
                    dataKey="csi300Pct"
                    name="csi300Pct"
                    stroke="#94a3b8"
                    strokeWidth={1.6}
                    dot={false}
                  />
                </ComposedChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-slate-400">
                暂无历史净值曲线数据
              </div>
            )}
          </div>
        </div>

        {/* Symbol Attribution Summary */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="mb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              近期标的买卖盈亏归因（前10）
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              按历史交易已实现盈亏排序 · 查看策略买卖实效
            </p>
          </div>

          <div className="flex-1 overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 whitespace-nowrap">
                  <th className="py-2 text-left font-medium">标的</th>
                  <th className="py-2 text-right font-medium">成交</th>
                  <th className="py-2 text-right font-medium">已实现盈亏</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.assetAttribution.slice(0, 10).map((item) => (
                  <tr key={item.code} className="hover:bg-slate-50">
                    <td className="py-2 pr-2">
                      <div className="font-medium text-slate-900 truncate max-w-[140px]">
                        {item.name}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 whitespace-nowrap">
                        {item.code} · {item.assetType === 'stock' ? 'A股' : 'ETF'}
                      </div>
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {item.tradeCount}笔
                    </td>
                    <td
                      className={`py-2 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                        item.realizedPnlRmb > 0
                          ? 'text-red-600'
                          : item.realizedPnlRmb < 0
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                      }`}
                    >
                      {item.closedCount > 0 ? formatPnlRmb(item.realizedPnlRmb) : '持有中'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Current Live Holdings Section */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              当前实盘持仓情况（推送邮件同步明细）
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              共 {currentHoldings.length} 只持仓 · 总市值 ¥{holdingsTotalMv.toLocaleString()} · 现金 ¥{(latestSnap?.cashRmb ?? 0).toLocaleString()} · 每次交易与15:30收盘邮件均附完整持仓清单
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[740px] text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 whitespace-nowrap">
                <th className="py-2.5 px-3 text-left font-medium">标的</th>
                <th className="py-2.5 px-3 text-right font-medium">持仓股数</th>
                <th className="py-2.5 px-3 text-right font-medium">现价 / 成本</th>
                <th className="py-2.5 px-3 text-right font-medium">市值 (占比)</th>
                <th className="py-2.5 px-3 text-right font-medium">当日涨跌</th>
                <th className="py-2.5 px-3 text-right font-medium">累计浮盈亏</th>
                <th className="py-2.5 px-3 text-right font-medium">建仓日</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {currentHoldings.map((pos) => (
                <tr key={pos.code} className="hover:bg-slate-50">
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <div className="font-medium text-slate-900">
                      {pos.name}{' '}
                      <span className="text-[11px] text-slate-500 font-normal">
                        {pos.assetType === 'stock' ? 'A股' : 'ETF'}
                      </span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {pos.code} · {pos.sector}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                    {pos.shares.toLocaleString()}股
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    ¥{pos.currentPrice.toFixed(3)} / {pos.avgCostPrice.toFixed(3)}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                    ¥{pos.marketValueRmb.toLocaleString()} ({pos.weightPct.toFixed(1)}%)
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                      pos.dailyReturnPct >= 0 ? 'text-red-600' : 'text-emerald-700'
                    }`}
                  >
                    {pos.dailyReturnPct >= 0 ? '+' : ''}
                    {pos.dailyReturnPct.toFixed(2)}%
                  </td>
                  <td
                    className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                      pos.unrealizedPnlRmb >= 0 ? 'text-red-600' : 'text-emerald-700'
                    }`}
                  >
                    {formatPnlRmb(pos.unrealizedPnlRmb)} ({pos.unrealizedPnlPct >= 0 ? '+' : ''}
                    {pos.unrealizedPnlPct.toFixed(2)}%)
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {pos.entryDate}
                  </td>
                </tr>
              ))}
              {currentHoldings.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-slate-400">
                    当前空仓观望中
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Historical Trade Checklist */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Git 库持久化历史实盘交易清单
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              每次 GitHub Actions 自动运行产生的实盘买卖均去重归档至仓库 · 当前筛选 {filteredTrades.length} 笔成交
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="relative block">
              <span className="sr-only">搜索交易记录</span>
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tradeQuery}
                onChange={(e) => {
                  setTradeQuery(e.target.value);
                  setTradePage(1);
                }}
                placeholder="搜索代码 / 名称 / 逻辑"
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
              />
            </label>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {(
                [
                  { id: 'all', label: '全部方向' },
                  { id: 'buy', label: '买入/加仓' },
                  { id: 'sell', label: '卖出/止盈止损' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setSideFilter(opt.id);
                    setTradePage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    sideFilter === opt.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {(
                [
                  { id: 'all', label: '全部盈亏' },
                  { id: 'win', label: '已盈利' },
                  { id: 'loss', label: '已亏损' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setOutcomeFilter(opt.id);
                    setTradePage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    outcomeFilter === opt.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[880px] text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 whitespace-nowrap">
                <th className="py-2.5 px-3 text-left font-medium">成交时间</th>
                <th className="py-2.5 px-3 text-left font-medium">方向</th>
                <th className="py-2.5 px-3 text-left font-medium">标的</th>
                <th className="py-2.5 px-3 text-right font-medium">股数</th>
                <th className="py-2.5 px-3 text-right font-medium">成交价</th>
                <th className="py-2.5 px-3 text-right font-medium">成交额</th>
                <th className="py-2.5 px-3 text-right font-medium">仓位变化</th>
                <th className="py-2.5 px-3 text-right font-medium">已实现盈亏</th>
                <th className="py-2.5 px-3 text-left font-medium">触发原因</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageTrades.map((t) => {
                const isBuy = t.side === 'BUY' || t.side === 'ADD';
                return (
                  <tr key={t.tradeKey} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {t.date} {t.execTime}
                    </td>
                    <td
                      className={`py-2.5 px-3 font-mono font-semibold whitespace-nowrap ${
                        isBuy ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {t.side}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="font-medium text-slate-900">{t.name}</span>
                      <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                        {t.code}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      {t.shares.toLocaleString()}股
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      ¥{t.execPrice.toFixed(3)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                      ¥{t.amountRmb.toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {t.prevWeightPct.toFixed(1)}% → {t.targetWeightPct.toFixed(1)}%
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                        t.realizedPnlRmb === null
                          ? 'text-slate-400'
                          : t.realizedPnlRmb >= 0
                            ? 'text-red-600'
                            : 'text-emerald-700'
                      }`}
                    >
                      {t.realizedPnlRmb !== null
                        ? `${formatPnlRmb(t.realizedPnlRmb)} (${(t.realizedPnlPct ?? 0) >= 0 ? '+' : ''}${(t.realizedPnlPct ?? 0).toFixed(2)}%)`
                        : '建仓持仓'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-[280px] truncate" title={t.reason}>
                      {t.reason}
                    </td>
                  </tr>
                );
              })}
              {pageTrades.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400">
                    当前筛选条件下暂无成交记录
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-2 border-t border-slate-100 text-xs text-slate-600">
            <span className="tabular-nums">
              第 {safePage} / {totalPages} 页 · 共 {filteredTrades.length} 笔
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setTradePage((p) => Math.max(1, p - 1))}
                className="px-3 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                上一页
              </button>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setTradePage((p) => Math.min(totalPages, p + 1))}
                className="px-3 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap"
              >
                下一页
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Daily Performance Snapshots & GitHub Actions Audit Logs */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              每日实盘净值与自动任务记录
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              追踪每个交易日收盘收益、持仓数量与 GitHub Actions 5分钟自动监控日志
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              type="button"
              onClick={() => setAuditView('daily')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                auditView === 'daily'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              每日净值汇总 ({recentSnapshotsDesc.length}日)
            </button>
            <button
              type="button"
              onClick={() => setAuditView('runs')}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                auditView === 'runs'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              自动运行审计 ({effectiveArchive.runLogs.length}次)
            </button>
          </div>
        </div>

        {auditView === 'daily' ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 whitespace-nowrap">
                  <th className="py-2.5 px-3 text-left font-medium">交易日</th>
                  <th className="py-2.5 px-3 text-right font-medium">策略当日</th>
                  <th className="py-2.5 px-3 text-right font-medium">沪深300当日</th>
                  <th className="py-2.5 px-3 text-right font-medium">区间累计</th>
                  <th className="py-2.5 px-3 text-right font-medium">仓位 / 持仓数</th>
                  <th className="py-2.5 px-3 text-right font-medium">当日成交</th>
                  <th className="py-2.5 px-3 text-left font-medium">当日调仓摘要</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {recentSnapshotsDesc.map((s) => (
                  <tr key={s.date} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {s.date}
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                        s.dailyReturnPct >= 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {s.dailyReturnPct >= 0 ? '+' : ''}
                      {s.dailyReturnPct.toFixed(2)}%
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap ${
                        s.csi300DailyReturnPct >= 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {s.csi300DailyReturnPct >= 0 ? '+' : ''}
                      {s.csi300DailyReturnPct.toFixed(2)}%
                    </td>
                    <td
                      className={`py-2.5 px-3 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                        s.cumReturnPct >= 0 ? 'text-red-600' : 'text-emerald-700'
                      }`}
                    >
                      {s.cumReturnPct >= 0 ? '+' : ''}
                      {s.cumReturnPct.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {s.equityExposurePct.toFixed(1)}% / {s.holdingsCount}只
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {s.tradesCount}笔
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 max-w-[320px] truncate" title={s.executedTradesSummary}>
                      {s.executedTradesSummary}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 whitespace-nowrap">
                  <th className="py-2.5 px-3 text-left font-medium">运行时间 (CST)</th>
                  <th className="py-2.5 px-3 text-left font-medium">行情日</th>
                  <th className="py-2.5 px-3 text-left font-medium">来源</th>
                  <th className="py-2.5 px-3 text-right font-medium">成交推送</th>
                  <th className="py-2.5 px-3 text-right font-medium">15:30总结</th>
                  <th className="py-2.5 px-3 text-left font-medium">运行说明</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {effectiveArchive.runLogs.map((log) => (
                  <tr key={log.runId} className="hover:bg-slate-50">
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {log.runAtCst}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                      {log.marketDate}
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                      {log.source === 'github_actions'
                        ? 'GitHub Actions'
                        : log.source === 'manual_test'
                          ? '手动测试'
                          : '本地实盘'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {log.pushedTrades} 笔
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                      {log.dailySummarySent ? '已发送' : '未到点'}
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">{log.note}</td>
                  </tr>
                ))}
                {effectiveArchive.runLogs.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-400">
                      暂无 GitHub Actions 运行审计记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
