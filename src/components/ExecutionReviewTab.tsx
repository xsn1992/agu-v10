import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Download, Play, Send } from 'lucide-react';
import { BacktestResult } from '../quant/types';
import {
  scaleOrdersForPrincipal,
  scaleRealLotOrdersToCompounded,
  shouldDefaultFixedPrincipal,
} from '../quant/livePrincipalSizing';

export interface DailyRunLogItem {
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

interface ExecutionReviewTabProps {
  result: BacktestResult;
  runLogs: DailyRunLogItem[];
  onTriggerDailyRun: () => void;
  isDailyRunning: boolean;
}

export const ExecutionReviewTab: React.FC<ExecutionReviewTabProps> = ({
  result,
  runLogs,
  onTriggerDailyRun,
  isDailyRunning,
}) => {
  const [channel, setChannel] = useState<'wecom' | 'dingtalk' | 'feishu'>('wecom');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [pushStatus, setPushStatus] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [copiedReport, setCopiedReport] = useState(false);
  const [useFixedPrincipal, setUseFixedPrincipal] = useState(() =>
    shouldDefaultFixedPrincipal(result.config)
  );

  useEffect(() => {
    setUseFixedPrincipal(shouldDefaultFixedPrincipal(result.config));
  }, [result.config]);

  const isEngineRealLot = Boolean(result.todayOverview.realLotPrincipalMode);
  const displayedOrders = useMemo(() => {
    if (isEngineRealLot) {
      const baseOrders = result.latestOrders.filter((o) => o.shares >= 100);
      return useFixedPrincipal
        ? baseOrders
        : scaleRealLotOrdersToCompounded(
            baseOrders,
            result.todayOverview.strategyNav ?? 1
          );
    }
    return useFixedPrincipal
      ? scaleOrdersForPrincipal(result.latestOrders, result.config.initialCapital)
      : result.latestOrders.filter((o) => o.shares >= 100);
  }, [
    isEngineRealLot,
    useFixedPrincipal,
    result.latestOrders,
    result.config.initialCapital,
    result.todayOverview.strategyNav,
  ]);

  const activeCapitalDisplay = useFixedPrincipal
    ? result.config.initialCapital
    : result.dailyReview.dailyNav;

  const handleDownloadCsv = () => {
    const header =
      '日期,建议执行时间,执行时段与议价说明,证券代码,标的/板块,指令,目标权重(%),上期权重(%),目标股数(100股整手),参考价,预估金额,止损价,止盈价,原因';
    const rows = displayedOrders.map((o) =>
      [
        result.dailyReview.date,
        o.execTime,
        `"${o.execWindow}"`,
        o.code,
        `"${o.name}"`,
        o.action,
        o.targetWeight,
        o.prevWeight,
        o.shares,
        o.refPrice,
        o.estimatedAmount,
        o.stopLossPrice,
        o.takeProfitPrice,
        `"${o.reason}"`,
      ].join(',')
    );
    const csv = '\uFEFF' + [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `qmt_orders_${result.dailyReview.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDownloadMarkdown = () => {
    const blob = new Blob([result.dailyReview.markdown], {
      type: 'text/markdown;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `daily_review_${result.dailyReview.date}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(result.dailyReview.markdown);
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
    } catch {
      setCopiedReport(false);
    }
  };

  const handlePushWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setPushStatus(null);
    setPushError(null);

    if (!webhookUrl.trim()) {
      setPushError('请输入企业微信 / 钉钉 / 飞书机器人 Webhook 地址');
      return;
    }

    try {
      const resp = await fetch('/api/push-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl: webhookUrl.trim(),
          channel,
          title: `ApexQuant T+0/T+1 动态调仓指令 (${result.dailyReview.date})`,
          markdown: result.dailyReview.markdown,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setPushError(data.error || data.message || '推送失败，请检查Webhook地址');
      } else {
        setPushStatus(data.message || '指令推送成功');
      }
    } catch {
      setPushError('网络异常，无法连接推送网关');
    }
  };

  return (
    <div className="space-y-6">
      {/* T+1 Execution Orders Table */}
      <section className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {result.config.useV10Alpha || result.config.useV9Alpha
                ? '下一交易日 (09:35 先卖 / 09:40 后买 · 避开 09:30 与 14:50–15:00) 动态调仓指令清单'
                : '下一交易日 (09:30 先卖 / 09:35 后买 · 连续竞价) 动态调仓与交易指令清单'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
              {result.config.useV10Alpha || result.config.useV9Alpha
                ? `T 收盘 (${result.dailyReview.date}) 生成信号 → T+1 09:35–09:40 真实分钟线 TWAP 先卖后买（严禁 09:30 与 14:50–15:00 交易，新开仓限价 ≤ 昨收×1.025） · 计算本金 ¥${Math.round(activeCapitalDisplay).toLocaleString()} (复利净值 ¥${Math.round(result.dailyReview.dailyNav).toLocaleString()}) · 严格100股整手取整`
                : `T 收盘 (${result.dailyReview.date}) 生成信号 → T+1 09:30 连续竞价先卖 / 09:35 资金回笼后买入（新开仓个股限价 ≤ 昨收×1.025） · 计算资产 ¥${Math.round(activeCapitalDisplay).toLocaleString()} · 严格100股整手取整`}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div
              className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200"
              role="group"
              aria-label="下单资金口径切换"
            >
              <button
                type="button"
                onClick={() => setUseFixedPrincipal(true)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  useFixedPrincipal
                    ? 'bg-white text-blue-700 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                按 ¥{(result.config.initialCapital / 10000).toFixed(0)}万 实盘
              </button>
              <button
                type="button"
                onClick={() => setUseFixedPrincipal(false)}
                className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  !useFixedPrincipal
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                按复利累计
              </button>
            </div>
            <button
              type="button"
              onClick={onTriggerDailyRun}
              disabled={isDailyRunning}
              className="px-3.5 py-2 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              {isDailyRunning ? '运行闭环中...' : '模拟今日收盘自动运行'}
            </button>
            <button
              type="button"
              onClick={handleDownloadCsv}
              className="px-3.5 py-2 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              导出 QMT / Ptrade CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left" data-testid="orders-table">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium">证券代码</th>
                <th className="py-2 px-2 font-medium">标的 / 龙头映射</th>
                <th className="py-2 px-2 font-medium">交易方向</th>
                <th className="py-2 px-2 font-medium">建议执行时间</th>
                <th className="py-2 px-2 font-medium text-right">权重变化</th>
                <th className="py-2 px-2 font-medium text-right">目标股数</th>
                <th className="py-2 px-2 font-medium text-right">参考价 / 金额</th>
                <th className="py-2 px-2 font-medium text-right">止损 / 止盈</th>
                <th className="py-2 pl-3 font-medium">执行逻辑说明</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {displayedOrders.map((o) => (
                <tr key={o.code} className="hover:bg-slate-50">
                  <td className="py-2.5 pr-3 font-semibold text-slate-900">
                    {o.code}
                  </td>
                  <td className="py-2.5 px-2 font-sans font-medium text-slate-900">
                    {o.name}
                  </td>
                  <td className="py-2.5 px-2 font-semibold">
                    <span
                      className={
                        o.action === 'BUY'
                          ? 'text-emerald-700'
                          : o.action === 'SELL'
                            ? 'text-red-600'
                            : 'text-slate-600'
                      }
                    >
                      {o.action === 'BUY'
                        ? '买入 BUY'
                        : o.action === 'SELL'
                          ? '卖出 SELL'
                          : '持有 HOLD'}
                    </span>
                  </td>
                  <td className="py-2.5 px-2 whitespace-nowrap">
                    <div className="font-semibold text-blue-700">{o.execTime}</div>
                    <div className="text-[11px] font-sans text-slate-500">
                      {o.execWindow}
                    </div>
                  </td>
                  <td className="py-2.5 px-2 text-right text-slate-700">
                    {o.prevWeight.toFixed(1)}% →{' '}
                    <strong className="text-slate-900">
                      {o.targetWeight.toFixed(1)}%
                    </strong>
                  </td>
                  <td className="py-2.5 px-2 text-right text-slate-900">
                    {o.shares.toLocaleString()}
                  </td>
                  <td className="py-2.5 px-2 text-right text-slate-700">
                    ¥{o.refPrice.toFixed(3)} · ¥{o.estimatedAmount.toLocaleString()}
                  </td>
                  <td className="py-2.5 px-2 text-right text-slate-600">
                    <span className="text-red-600">¥{o.stopLossPrice}</span>
                    {' / '}
                    <span className="text-emerald-700">¥{o.takeProfitPrice}</span>
                  </td>
                  <td className="py-2.5 pl-3 font-sans text-slate-600">
                    {o.reason}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Automated Daily Review Report + Webhook Dispatcher */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                每日收盘自动复盘报告 (Markdown)
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                全链路自动化闭环归因：净值表现、风控状态、收益贡献与明日指令
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleCopyReport}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedReport ? '已复制' : '复制'}
              </button>
              <button
                type="button"
                onClick={handleDownloadMarkdown}
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                下载 .md
              </button>
            </div>
          </div>

          <pre className="bg-slate-50 border border-slate-200 rounded-md p-4 text-xs font-mono text-slate-800 whitespace-pre-wrap leading-relaxed overflow-x-auto max-h-96">
            {result.dailyReview.markdown}
          </pre>
        </div>

        <div className="xl:col-span-5 space-y-6">
          {/* Webhook Push Form */}
          <form
            onSubmit={handlePushWebhook}
            className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
          >
            <h3 className="text-sm font-semibold text-slate-900">
              实盘交易指令自动推送通道
            </h3>
            <p className="text-xs text-slate-500">
              配置企业微信、钉钉或飞书群机器人 Webhook，即时发送今日复盘与 T+0 / T+1 调仓清单。
            </p>

            <div className="flex items-center gap-2 pt-1">
              {(['wecom', 'dingtalk', 'feishu'] as const).map((ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setChannel(ch)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                    channel === ch
                      ? 'bg-blue-700 text-white border-blue-700'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  {ch === 'wecom' ? '企业微信' : ch === 'dingtalk' ? '钉钉' : '飞书'}
                </button>
              ))}
            </div>

            <div>
              <label
                htmlFor="webhook-url-input"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                机器人 Webhook URL
              </label>
              <input
                id="webhook-url-input"
                type="url"
                placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {pushError && (
              <div className="text-xs text-red-600 font-medium">{pushError}</div>
            )}
            {pushStatus && (
              <div className="text-xs text-emerald-700 font-medium">
                {pushStatus}
              </div>
            )}

            <button
              type="submit"
              className="w-full py-2 px-4 text-xs font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 transition-colors flex items-center justify-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              立即推送指令与复盘报告
            </button>
          </form>

          {/* Daily Pipeline Execution History */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-sm font-semibold text-slate-900 mb-2">
              每日自动闭环调度日志
            </h3>
            {runLogs.length === 0 ? (
              <div className="text-xs text-slate-500 py-6 text-center border border-dashed border-slate-200 rounded-md">
                暂无手动触发记录，点击上方「模拟今日收盘自动运行」执行一次闭环并记录日志。
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table
                  className="w-full text-xs text-left"
                  data-testid="daily-logs-table"
                >
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-1.5 pr-2 font-medium">执行时间</th>
                      <th className="py-1.5 px-2 font-medium">市场状态</th>
                      <th className="py-1.5 px-2 font-medium text-right">权益仓位</th>
                      <th className="py-1.5 pl-2 font-medium text-right">调仓数</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {runLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="py-2 pr-2 text-slate-700">
                          {log.timestamp}
                        </td>
                        <td className="py-2 px-2 font-sans text-slate-900">
                          {log.regime}
                        </td>
                        <td className="py-2 px-2 text-right text-blue-700 font-semibold">
                          {log.equityExposure.toFixed(1)}%
                        </td>
                        <td className="py-2 pl-2 text-right text-slate-700">
                          {log.orderCount} 笔
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
