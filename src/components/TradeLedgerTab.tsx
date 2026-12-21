import React, { useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, Download, Search } from 'lucide-react';
import { EquityPoint, TradeLedgerSummary, TradeRecord } from '../quant/types';
import {
  scaleRealLotTradeToCompounded,
  scaleTradeRecordForPrincipal,
} from '../quant/livePrincipalSizing';

interface TradeLedgerTabProps {
  trades: TradeRecord[];
  summary: TradeLedgerSummary;
  totalEtfCount: number;
  totalStockCount?: number;
  embedded?: boolean;
  versionLabel?: string;
  initialCapital?: number;
  defaultFixedPrincipal?: boolean;
  realLotPrincipalMode?: boolean;
  navSeries?: EquityPoint[];
}

export const TradeLedgerTab: React.FC<TradeLedgerTabProps> = ({
  trades,
  summary,
  totalEtfCount,
  totalStockCount,
  embedded = false,
  versionLabel,
  initialCapital = 100_000,
  defaultFixedPrincipal,
  realLotPrincipalMode = false,
  navSeries,
}) => {
  const [query, setQuery] = useState('');
  const [sideFilter, setSideFilter] = useState<'all' | 'buy' | 'sell'>('all');
  const [pnlFilter, setPnlFilter] = useState<'all' | 'win' | 'loss'>('all');
  const [sessionFilter, setSessionFilter] = useState<'all' | 'sell_close' | 'buy_close' | 'intraday'>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [sortDesc, setSortDesc] = useState(true);
  const [page, setPage] = useState(1);
  const pageSize = embedded ? 15 : 40;

  const isV9Minute = useMemo(
    () =>
      Boolean(versionLabel?.includes('v10.0') || versionLabel?.includes('v9.0')) ||
      trades.slice(-10).some((t) => t.execWindow.includes('09:36–09:40')),
    [versionLabel, trades]
  );

  const shouldDefaultFixed = defaultFixedPrincipal ?? isV9Minute;
  const [useFixedPrincipal, setUseFixedPrincipal] = useState(shouldDefaultFixed);

  useEffect(() => {
    setUseFixedPrincipal(defaultFixedPrincipal ?? isV9Minute);
  }, [defaultFixedPrincipal, isV9Minute]);

  const navByDate = useMemo(() => {
    const map = new Map<string, number>();
    if (navSeries) {
      for (const pt of navSeries) {
        map.set(pt.date, pt.strategyNav);
      }
    }
    return map;
  }, [navSeries]);

  const effectiveTrades = useMemo(() => {
    const cleanTrades = trades.filter((t) => t.shares >= 100);
    if (realLotPrincipalMode) {
      if (useFixedPrincipal) return cleanTrades;
      return cleanTrades.map((t) =>
        scaleRealLotTradeToCompounded(t, navByDate.get(t.date) ?? 1)
      );
    }
    return useFixedPrincipal
      ? cleanTrades.map((t) => scaleTradeRecordForPrincipal(t, initialCapital))
      : cleanTrades;
  }, [realLotPrincipalMode, useFixedPrincipal, trades, initialCapital, navByDate]);

  const scaledTotals = useMemo(() => {
    if (
      (realLotPrincipalMode && useFixedPrincipal) ||
      (!realLotPrincipalMode && !useFixedPrincipal)
    ) {
      return {
        pnlRmb: summary.totalRealizedPnlRmb,
        feesRmb: summary.totalFeesRmb,
      };
    }
    let pnl = 0;
    let fees = 0;
    for (const t of effectiveTrades) {
      if (t.realizedPnlRmb !== null) pnl += t.realizedPnlRmb;
      fees += t.feeRmb + (t.stampDutyRmb ?? 0);
    }
    return { pnlRmb: Math.round(pnl), feesRmb: Math.round(fees) };
  }, [realLotPrincipalMode, useFixedPrincipal, effectiveTrades, summary]);

  const years = useMemo(() => {
    const set = new Set<string>();
    for (const t of effectiveTrades) set.add(t.date.slice(0, 4));
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [effectiveTrades]);

  const isV8Minute = useMemo(
    () =>
      !isV9Minute &&
      (Boolean(versionLabel?.includes('v8.0')) ||
        trades.slice(-10).some((t) => t.execWindow.includes('09:35–09:40') || t.execWindow.includes('实盘分钟级'))),
    [isV9Minute, versionLabel, trades]
  );

  const isTwapSchedule = useMemo(
    () =>
      Boolean(versionLabel?.includes('v10.0') || versionLabel?.includes('v9.0') || versionLabel?.includes('v8.0')) ||
      trades.slice(-10).some((t) => t.execWindow.includes('TWAP')),
    [versionLabel, trades]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = effectiveTrades.filter((t) => {
      if (sideFilter === 'buy' && t.side !== 'BUY' && t.side !== 'ADD') {
        return false;
      }
      if (sideFilter === 'sell' && t.side !== 'SELL' && t.side !== 'REDUCE') {
        return false;
      }
      if (pnlFilter === 'win' && (t.realizedPnlRmb === null || t.realizedPnlRmb < 0)) {
        return false;
      }
      if (pnlFilter === 'loss' && (t.realizedPnlRmb === null || t.realizedPnlRmb >= 0)) {
        return false;
      }
      if (
        sessionFilter === 'sell_close' &&
        !t.execWindow.includes('TWAP分批先卖') &&
        !t.execWindow.includes('开盘连续竞价优先卖出') &&
        !t.execWindow.includes('开盘优先卖出') &&
        !t.execWindow.includes('尾盘优先卖出')
      ) {
        return false;
      }
      if (
        sessionFilter === 'buy_close' &&
        !t.execWindow.includes('TWAP分批后买') &&
        !t.execWindow.includes('资金到位连续竞价买入') &&
        !t.execWindow.includes('开盘集合竞价') &&
        !t.execWindow.includes('收盘集合竞价')
      ) {
        return false;
      }
      if (sessionFilter === 'intraday' && !t.execWindow.includes('盘中')) {
        return false;
      }
      if (yearFilter !== 'all' && !t.date.startsWith(yearFilter)) {
        return false;
      }
      if (
        q &&
        !t.code.toLowerCase().includes(q) &&
        !t.name.toLowerCase().includes(q) &&
        !t.sector.toLowerCase().includes(q) &&
        !t.reason.toLowerCase().includes(q) &&
        !t.execTime.includes(q)
      ) {
        return false;
      }
      return true;
    });
    return sortDesc ? [...list].reverse() : list;
  }, [effectiveTrades, query, sideFilter, pnlFilter, sessionFilter, yearFilter, sortDesc]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedTrades = filtered.slice(
    (safePage - 1) * pageSize,
    safePage * pageSize
  );

  const handleExportCsv = () => {
    const header =
      '序号,成交日期,成交时间,执行时段与撮合方式,证券代码,资产类别,证券名称,行业板块,交割机制,方向,交易仓位变化(%),原仓位权重(%),目标仓位权重(%),股数,成交价,成交金额(元),手续费滑点(元),印花税(元),建仓日期,持仓天数,持仓成本价,已实现盈亏(元),收益率(%),调仓原因';
    const rows = filtered.map((t) => {
      const deltaPct = Number((t.targetWeightPct - t.prevWeightPct).toFixed(1));
      return [
        t.id,
        t.date,
        t.execTime,
        `"${t.execWindow}"`,
        t.code,
        t.assetType === 'stock' ? 'A股个股' : 'ETF',
        `"${t.name}"`,
        `"${t.sector}"`,
        t.isTZero ? 'T+0' : 'T+1',
        t.side,
        deltaPct,
        t.prevWeightPct,
        t.targetWeightPct,
        t.shares,
        t.execPrice,
        t.amountRmb,
        t.feeRmb,
        t.stampDutyRmb ?? 0,
        t.entryDate ?? '',
        t.holdingDays ?? '',
        t.avgCostPrice ?? '',
        t.realizedPnlRmb ?? '',
        t.realizedPnlPct ?? '',
        `"${t.reason}"`,
      ].join(',');
    });
    const csv = '\uFEFF' + [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const tag = versionLabel ? `${versionLabel.replace(/\s+/g, '_')}_` : '';
    a.download = `apexquant_${tag}trades_${filtered.length}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sideLabel = (side: TradeRecord['side']) => {
    switch (side) {
      case 'BUY':
        return '建仓买入';
      case 'ADD':
        return '加仓买入';
      case 'REDUCE':
        return '减仓卖出';
      case 'SELL':
        return '清仓卖出';
    }
  };

  return (
    <div className="space-y-6">
      {/* Ledger Summary KPIs */}
      <section
        className="grid grid-cols-2 lg:grid-cols-5 gap-4"
        data-testid="trade-ledger-summary"
      >
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">全部真实回测成交笔数</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {summary.totalTrades.toLocaleString()}
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums whitespace-nowrap">
            买 {summary.buyCount} · 卖 {summary.sellCount} · T+0 {summary.tZeroTradeCount} 笔
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">平仓 / 减仓单笔胜率</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-blue-700 mt-1">
            {summary.tradeWinRate.toFixed(1)}%
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            盈利 {summary.winTrades} 笔 · 亏损 {summary.lossTrades} 笔
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">单笔盈亏比 (Payoff Ratio)</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {summary.payoffRatio.toFixed(2)} : 1
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            动态止盈 {summary.dynamicTpCount} 笔 · 动态止损 {summary.dynamicSlCount} 笔
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">
            {useFixedPrincipal
              ? `按 ¥${(initialCapital / 10000).toFixed(0)}万 累加已实现净盈亏`
              : '累计已实现净盈亏'}
          </div>
          <div
            className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
              scaledTotals.pnlRmb >= 0
                ? 'text-emerald-700'
                : 'text-red-600'
            }`}
          >
            {scaledTotals.pnlRmb >= 0 ? '+' : '-'}¥
            {Math.abs(scaledTotals.pnlRmb).toLocaleString()}
          </div>
          <div className="text-xs text-slate-500 mt-1">
            {useFixedPrincipal
              ? realLotPrincipalMode
                ? '¥10万 实盘整手逐笔真实核算（已扣佣金与印花税）'
                : '按单次交易对应固定本金比例换算'
              : '已扣除佣金与双边滑点磨损'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">累计交易摩擦成本</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-700 mt-1">
            ¥{scaledTotals.feesRmb.toLocaleString()}
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            覆盖 {totalEtfCount} 只ETF
            {totalStockCount ? ` + ${totalStockCount} 只A股` : '全动态轮动'}
          </div>
        </div>
      </section>

      {/* Filter Toolbar & Full Trade Table */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {versionLabel ? `${versionLabel} · ` : ''}
              2015-2026 全部历史买卖成交明细与单笔盈亏流水
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              100% 基于真实日线前复权 ETF 与 A 股个股行情（含 T+0 零锁仓、个股 T+1 与卖出 0.05% 印花税），每笔卖出/减仓均精确核算持仓天数与已实现净盈亏。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200"
              role="group"
              aria-label="成交流水资金口径切换"
            >
              <button
                type="button"
                data-testid="ledger-mode-principal"
                onClick={() => setUseFixedPrincipal(true)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  useFixedPrincipal
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                按 ¥{(initialCapital / 10000).toFixed(0)}万 实盘
              </button>
              <button
                type="button"
                data-testid="ledger-mode-compound"
                onClick={() => setUseFixedPrincipal(false)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  !useFixedPrincipal
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                按历史复利
              </button>
            </div>

            <button
              type="button"
              onClick={handleExportCsv}
              className="px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              导出当前筛选明细 CSV ({filtered.length} 笔)
            </button>
          </div>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder="搜索代码 / 证券名称 / 行业 / 原因..."
                aria-label="搜索交易明细"
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white w-60 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200">
              {(
                [
                  { id: 'all', label: '全部方向' },
                  { id: 'buy', label: '仅买入/加仓' },
                  { id: 'sell', label: '仅卖出/减仓' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSideFilter(item.id);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    sideFilter === item.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200">
              {(
                [
                  { id: 'all', label: '全部盈亏' },
                  { id: 'win', label: '盈利平仓' },
                  { id: 'loss', label: '亏损止损' },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setPnlFilter(item.id);
                    setPage(1);
                  }}
                  className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                    pnlFilter === item.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <select
              value={sessionFilter}
              onChange={(e) => {
                setSessionFilter(e.target.value as typeof sessionFilter);
                setPage(1);
              }}
              aria-label="按执行时段筛选交易"
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700"
            >
              <option value="all">全部时段</option>
              <option value="sell_close">
                {isV9Minute
                  ? '09:35–09:37 早盘TWAP先卖 (避开09:30)'
                  : isV8Minute
                    ? '09:30 优先卖出 (含跌停顺延)'
                    : isTwapSchedule
                      ? '09:35–09:50 TWAP分批先卖'
                      : '09:30 连续竞价优先卖出'}
              </option>
              <option value="buy_close">
                {isV9Minute
                  ? '09:36–09:40 实盘TWAP后买 (避开14:50)'
                  : isV8Minute
                    ? '09:35–09:40 实盘TWAP后买'
                    : isTwapSchedule
                      ? '09:50–10:05 TWAP分批后买'
                      : '09:35 资金到位连续竞价买入'}
              </option>
              <option value="intraday">盘中限价条件单触发</option>
            </select>

            <select
              value={yearFilter}
              onChange={(e) => {
                setYearFilter(e.target.value);
                setPage(1);
              }}
              aria-label="按年份筛选交易"
              className="px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white text-slate-700"
            >
              <option value="all">全部年份 (2015-2026)</option>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y} 年
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            onClick={() => setSortDesc((s) => !s)}
            className="px-2.5 py-1.5 text-xs font-medium border border-slate-300 rounded-md bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <ArrowDownUp className="w-3.5 h-3.5" />
            {sortDesc ? '最新日期优先' : '最早日期优先'}
          </button>
        </div>

        <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 text-[11px] text-slate-600 flex flex-wrap gap-x-6 gap-y-1">
          {isV9Minute ? (
            <>
              <span>
                <strong className="text-slate-900 font-mono">09:35–09:37 早盘TWAP优先卖出 (严格避开 09:30)：</strong>
                基于 T-1 收盘信号按真实 5m/15m/30m 分钟线先卖释放现金，避开开盘前 5 分钟高点差冲击（早盘跌停开板顺延至 09:45+，全天封板停牌严格不成交）；
              </span>
              <span>
                <strong className="text-slate-900 font-mono">09:36–09:40 实盘TWAP分批后买 (严禁 14:50–15:00)：</strong>
                卖单资金回笼后按真实分钟均价买入，新开仓个股限价 ≤ 昨收×1.025 防追高 + 严格控盘 ≤ 10 只标的，涨停/停牌严格不买；
              </span>
            </>
          ) : isV8Minute ? (
            <>
              <span>
                <strong className="text-slate-900 font-mono">09:30 优先卖出 (含实盘分钟线急跌分流与跌停顺延)：</strong>
                基于 T-1 收盘信号开盘优先卖出释放现金（2015-01-05 至最新全周期按真实 5m/15m/30m 分钟线校验：低开≤-2.5%或系统急跌日≤-3.5%分流至 09:35 早盘 TWAP、早盘跌停开板顺延，全天封板停牌严格不成交）；
              </span>
              <span>
                <strong className="text-slate-900 font-mono">09:35–09:40 实盘TWAP分批后买：</strong>
                卖单现金回笼后按真实 5m/15m/30m 分钟线均价分批限价买入（新开仓个股限价 ≤ 昨收×1.025 防追高 + 14–15日锁持，涨停/停牌严格不买）；
              </span>
            </>
          ) : isTwapSchedule ? (
            <>
              <span>
                <strong className="text-slate-900 font-mono">09:35–09:50 TWAP分批先卖：</strong>
                基于 T-1 收盘信号在开盘后流动性充裕时段拆单先卖释放现金（彻底避开 09:25 集合竞价与 09:30 开盘点差冲击，跌停/停牌自动顺延）；
              </span>
              <span>
                <strong className="text-slate-900 font-mono">09:50–10:05 TWAP分批后买：</strong>
                卖单资金回笼后分批限价买入（新开仓个股限价 ≤ 昨收×1.025 防追高 + 15日锁持与权重死区降滑点，涨停/停牌不成交）；
              </span>
            </>
          ) : (
            <>
              <span>
                <strong className="text-slate-900 font-mono">09:30:00 连续竞价先卖：</strong>
                基于 T-1 收盘信号在 T 日开盘连续竞价流动性充裕时段先卖释放现金（避开 09:25 集合竞价难成交，跌停/停牌自动顺延）；
              </span>
              <span>
                <strong className="text-slate-900 font-mono">09:35:00 连续竞价买入：</strong>
                卖单资金回笼后连续竞价买入（新开仓个股盘前预埋限价 ≤ 昨收×1.025 防追高，涨停/停牌不成交）；
              </span>
            </>
          )}
          <span>
            <strong className="text-slate-900 font-mono">盘中限价条件单 (零偷价)：</strong>
            不窥视当日收盘价，触价卖出资金当日保留 0% 现金，严格执行 A 股 T+1 交割锁仓。
          </span>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table
            className="w-full text-xs text-left"
            data-testid="trade-ledger-table"
          >
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 whitespace-nowrap">
                <th className="py-2 pr-2 font-medium">#</th>
                <th className="py-2 px-2 font-medium">成交日期 / 时间</th>
                <th className="py-2 px-2 font-medium">证券代码</th>
                <th className="py-2 px-2 font-medium min-w-[150px]">证券名称 / 行业</th>
                <th className="py-2 px-2 font-medium">方向</th>
                <th className="py-2 px-2 font-medium text-right">交易仓位占比</th>
                <th className="py-2 px-2 font-medium text-right">股数</th>
                <th className="py-2 px-2 font-medium text-right">成交价</th>
                <th className="py-2 px-2 font-medium text-right">成交金额 / 摩擦</th>
                <th className="py-2 px-2 font-medium text-right">持仓均价</th>
                <th className="py-2 px-2 font-medium text-right">持仓周期</th>
                <th className="py-2 px-2 font-medium text-right">已实现盈亏</th>
                <th className="py-2 px-2 font-medium text-right">收益率</th>
                <th className="py-2 pl-3 font-medium min-w-[210px]">触发逻辑</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {pagedTrades.length === 0 ? (
                <tr>
                  <td
                    colSpan={14}
                    className="py-10 text-center font-sans text-slate-500"
                  >
                    当前筛选条件下暂无成交记录，请放宽过滤条件。
                  </td>
                </tr>
              ) : (
                pagedTrades.map((t) => {
                  const isBuy = t.side === 'BUY' || t.side === 'ADD';
                  const hasPnl = t.realizedPnlRmb !== null;
                  const isWin = (t.realizedPnlRmb ?? 0) >= 0;
                  const isIntraday = t.execWindow.includes('盘中');
                  const deltaPct = Number(
                    (t.targetWeightPct - t.prevWeightPct).toFixed(1)
                  );
                  const isIntradayTpLock =
                    t.execWindow.includes('盘中冲高止盈') &&
                    Math.abs(deltaPct) < 0.05;
                  return (
                    <tr key={t.id} className="hover:bg-slate-50">
                      <td className="py-2 pr-2 text-slate-400">{t.id}</td>
                      <td className="py-2 px-2 whitespace-nowrap">
                        <div className="text-slate-800 font-medium">
                          {t.date} <span className="text-blue-700">{t.execTime}</span>
                        </div>
                        <div
                          className={`text-[11px] font-sans ${
                            isIntraday ? 'text-amber-700' : 'text-slate-500'
                          }`}
                        >
                          {t.execWindow}
                        </div>
                      </td>
                      <td className="py-2 px-2 font-semibold text-slate-900 whitespace-nowrap">
                        <span
                          className={`mr-1 font-sans text-[11px] font-semibold ${
                            t.assetType === 'stock' ? 'text-indigo-700' : 'text-slate-500'
                          }`}
                        >
                          {t.assetType === 'stock' ? '[个股]' : '[ETF]'}
                        </span>
                        {t.code}
                      </td>
                      <td className="py-2 px-2 font-sans min-w-[150px] whitespace-nowrap">
                        <div className="font-medium text-slate-900">{t.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {t.sector} · {t.isTZero ? 'T+0' : 'T+1'}
                        </div>
                      </td>
                      <td
                        className={`py-2 px-2 font-sans font-semibold whitespace-nowrap ${
                          isBuy ? 'text-blue-700' : 'text-amber-700'
                        }`}
                      >
                        {sideLabel(t.side)}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        <div
                          className={`font-semibold ${
                            isIntradayTpLock
                              ? 'text-amber-700'
                              : isBuy
                                ? 'text-blue-700'
                                : 'text-amber-700'
                          }`}
                        >
                          {isIntradayTpLock
                            ? '锁利 25%'
                            : `${deltaPct > 0 ? '+' : ''}${deltaPct.toFixed(1)}%`}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {isIntradayTpLock
                            ? `维持 ${t.targetWeightPct.toFixed(1)}%`
                            : `${t.prevWeightPct.toFixed(1)}% → ${t.targetWeightPct.toFixed(1)}%`}
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right text-slate-800 whitespace-nowrap">
                        {t.shares.toLocaleString()}
                      </td>
                      <td className="py-2 px-2 text-right text-slate-700 whitespace-nowrap">
                        ¥{t.execPrice.toFixed(3)}
                      </td>
                      <td className="py-2 px-2 text-right whitespace-nowrap">
                        <div className="text-slate-800">¥{t.amountRmb.toLocaleString()}</div>
                        <div className="text-[11px] text-slate-400">
                          摩擦 ¥{t.feeRmb.toLocaleString()}
                          {(t.stampDutyRmb ?? 0) > 0
                            ? ` · 印花税 ¥${t.stampDutyRmb!.toLocaleString()}`
                            : ''}
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right text-slate-500 whitespace-nowrap">
                        {t.avgCostPrice ? `¥${t.avgCostPrice.toFixed(3)}` : '—'}
                      </td>
                      <td className="py-2 px-2 text-right text-slate-600 whitespace-nowrap">
                        {t.holdingDays !== null ? `${t.holdingDays}天` : '—'}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-semibold whitespace-nowrap ${
                          !hasPnl
                            ? 'text-slate-400'
                            : isWin
                              ? 'text-emerald-700'
                              : 'text-red-600'
                        }`}
                      >
                        {!hasPnl
                          ? '持仓建账'
                          : `${t.realizedPnlRmb! >= 0 ? '+' : '-'}¥${Math.abs(
                              t.realizedPnlRmb!
                            ).toLocaleString()}`}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-semibold whitespace-nowrap ${
                          t.realizedPnlPct === null
                            ? 'text-slate-400'
                            : t.realizedPnlPct >= 0
                              ? 'text-emerald-700'
                              : 'text-red-600'
                        }`}
                      >
                        {t.realizedPnlPct === null
                          ? '—'
                          : `${t.realizedPnlPct >= 0 ? '+' : ''}${t.realizedPnlPct.toFixed(2)}%`}
                      </td>
                      <td className="py-2 pl-3 font-sans text-slate-600 max-w-xs truncate">
                        {t.reason}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex items-center justify-between text-xs text-slate-500 pt-2 border-t border-slate-100">
          <span className="font-mono tabular-nums">
            显示 {filtered.length} 笔成交 · 第 {safePage} / {totalPages} 页
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 border border-slate-300 rounded bg-white text-slate-700 disabled:opacity-40"
            >
              上一页
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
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
