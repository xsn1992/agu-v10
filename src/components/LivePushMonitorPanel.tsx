import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  BookOpen,
  Check,
  Copy,
  Download,
  RefreshCw,
  Save,
  Send,
  X,
} from 'lucide-react';
import {
  ALTARE_DEPLOYMENT_MARKDOWN,
  CLOUD_RUN_DEPLOYMENT_MARKDOWN,
  GITHUB_CLOUDFLARE_DEPLOYMENT_MARKDOWN,
} from '../quant/altareGuide';
import {
  BacktestConfig,
  BacktestResult,
  PushChannelConfig,
  PushChannelType,
  PushDispatchRecord,
} from '../quant/types';

interface LiveSessionInfo {
  dateStr: string;
  clockText: string;
  inSession: boolean;
  isPreCloseAuction: boolean;
  phase: string;
  phaseLabel: string;
  recommendedIntervalSec: number;
}

interface LiveSyncInfo {
  ok: boolean;
  updated: boolean;
  marketDate: string;
  marketTime: string;
  totalQuotes: number;
  updatedEtfs: number;
  updatedStocks: number;
  source: string;
  elapsedMs: number;
  pushedTrades?: number;
  pushedOrders?: number;
  error?: string;
}

interface LivePushMonitorPanelProps {
  config: BacktestConfig;
  activeVersionLabel: string;
  onLiveBacktestUpdated: (nextResult: BacktestResult) => void;
}

const INITIAL_FORM: PushChannelConfig = {
  webhookEnabled: false,
  webhookUrl: '',
  dingtalkEnabled: false,
  dingtalkWebhook: '',
  dingtalkSecret: '',
  feishuEnabled: false,
  feishuWebhook: '',
  feishuSecret: '',
  emailEnabled: false,
  smtpHost: 'smtp.qq.com',
  smtpPort: 465,
  smtpSecure: true,
  smtpUser: '',
  smtpPass: '',
  emailTo: '',
  autoRefreshInSession: true,
};

export const LivePushMonitorPanel: React.FC<LivePushMonitorPanelProps> = ({
  config,
  activeVersionLabel,
  onLiveBacktestUpdated,
}) => {
  const [activeChannel, setActiveChannel] = useState<PushChannelType>('dingtalk');
  const [form, setForm] = useState<PushChannelConfig>(INITIAL_FORM);
  const [session, setSession] = useState<LiveSessionInfo | null>(null);
  const [lastLiveSync, setLastLiveSync] = useState<LiveSyncInfo | null>(null);
  const [history, setHistory] = useState<PushDispatchRecord[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isSyncingNow, setIsSyncingNow] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showDeployModal, setShowDeployModal] = useState(false);
  const [deployGuideTab, setDeployGuideTab] = useState<'github_cf' | 'cloudrun' | 'altare'>('github_cf');
  const [copiedGuide, setCopiedGuide] = useState(false);

  const activeGuideMarkdown =
    deployGuideTab === 'github_cf'
      ? GITHUB_CLOUDFLARE_DEPLOYMENT_MARKDOWN
      : deployGuideTab === 'cloudrun'
        ? CLOUD_RUN_DEPLOYMENT_MARKDOWN
        : ALTARE_DEPLOYMENT_MARKDOWN;

  const loadPushState = useCallback(async () => {
    try {
      const [cfgRes, histRes] = await Promise.all([
        fetch('/api/push/config'),
        fetch('/api/push/history'),
      ]);
      if (cfgRes.ok) {
        const cfgData = await cfgRes.json();
        if (cfgData?.config) {
          setForm((prev) => ({ ...prev, ...cfgData.config }));
        }
        if (cfgData?.session) setSession(cfgData.session);
        if (cfgData?.lastLiveSync) setLastLiveSync(cfgData.lastLiveSync);
      }
      if (histRes.ok) {
        const histData = await histRes.json();
        if (Array.isArray(histData?.history)) setHistory(histData.history);
      }
    } catch {
      // Non-blocking background metadata read
    }
  }, []);

  useEffect(() => {
    void loadPushState();
  }, [loadPushState]);

  const handleLiveSyncNow = useCallback(
    async (silent = false) => {
      if (!silent) setIsSyncingNow(true);
      try {
        const resp = await fetch('/api/live-sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ config }),
        });
        const data = await resp.json();
        if (data?.session) setSession(data.session);
        if (data?.liveSync) setLastLiveSync(data.liveSync);
        if (Array.isArray(data?.history)) setHistory(data.history);
        if (data?.result) {
          onLiveBacktestUpdated(data.result as BacktestResult);
        }
        if (!silent) {
          const s = data?.liveSync as LiveSyncInfo | undefined;
          if (s?.error) {
            setFeedback({ type: 'err', text: `实时行情获取受限：${s.error}` });
          } else if (s) {
            const pushInfo =
              (s.pushedTrades ?? 0) > 0 || (s.pushedOrders ?? 0) > 0
                ? `，已自动触发推送 ${s.pushedTrades ?? 0} 笔成交 / ${s.pushedOrders ?? 0} 条调仓`
                : '，当前暂无新增买卖触发';
            setFeedback({
              type: 'ok',
              text: `已完成高速批量行情刷新 (${s.source} · ${s.totalQuotes} 只标的 · ${s.elapsedMs}ms · 最新 ${s.marketDate} ${s.marketTime})${pushInfo}`,
            });
          }
        }
      } catch {
        if (!silent) {
          setFeedback({ type: 'err', text: '实时刷新请求失败，请检查网络连接' });
        }
      } finally {
        if (!silent) setIsSyncingNow(false);
      }
    },
    [config, onLiveBacktestUpdated]
  );

  // Frontend 1-minute auto-refresh timer during A-share trading hours (09:00-11:35, 12:55-15:35 CST)
  useEffect(() => {
    if (!form.autoRefreshInSession) return;
    const timer = window.setInterval(async () => {
      try {
        const stRes = await fetch('/api/live-status');
        if (!stRes.ok) return;
        const stData = await stRes.json();
        if (stData?.session) setSession(stData.session);
        if (stData?.lastLiveSync) setLastLiveSync(stData.lastLiveSync);
        if (Array.isArray(stData?.history)) setHistory(stData.history);
        if (stData?.session?.inSession) {
          await handleLiveSyncNow(true);
        }
      } catch {
        // Ignore transient interval poll failure
      }
    }, 60 * 1000);
    return () => window.clearInterval(timer);
  }, [form.autoRefreshInSession, handleLiveSyncNow]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setFeedback(null);
    try {
      const resp = await fetch('/api/push/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await resp.json();
      if (!resp.ok || !data?.ok) {
        setFeedback({ type: 'err', text: data?.error || '推送配置校验失败' });
      } else {
        if (data.config) setForm((prev) => ({ ...prev, ...data.config }));
        setFeedback({
          type: 'ok',
          text: '推送通道与分钟级监控配置已保存，实盘买卖成交将自动触发即时通知。',
        });
      }
    } catch {
      setFeedback({ type: 'err', text: '保存配置失败，请检查服务连接' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestPush = async () => {
    setIsTesting(true);
    setFeedback(null);
    try {
      // Save current form state first so test reflects user's latest input
      const saveResp = await fetch('/api/push/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const saveData = await saveResp.json();
      if (!saveResp.ok || !saveData?.ok) {
        setFeedback({ type: 'err', text: saveData?.error || '配置校验失败，无法发送测试' });
        setIsTesting(false);
        return;
      }
      if (saveData.config) setForm((prev) => ({ ...prev, ...saveData.config }));

      const resp = await fetch('/api/push/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      const data = await resp.json();
      if (Array.isArray(data?.history)) setHistory(data.history);
      if (!resp.ok) {
        setFeedback({ type: 'err', text: data?.error || '测试推送失败' });
      } else if (data?.sentCount === 0 && (data?.results?.length ?? 0) === 0) {
        setFeedback({
          type: 'err',
          text: '请至少勾选启用一个推送通道（Webhook / 钉钉 / 飞书 / 邮箱）并填写地址后测试。',
        });
      } else {
        const summary = (data.results as Array<{ channel: string; ok: boolean; detail: string }>)
          .map((r) => `${r.channel}: ${r.ok ? '成功' : r.detail}`)
          .join('；');
        setFeedback({
          type: data.sentCount > 0 ? 'ok' : 'err',
          text: `测试推送回执 — ${summary}`,
        });
      }
    } catch {
      setFeedback({ type: 'err', text: '测试推送请求失败，请检查网络或配置' });
    } finally {
      setIsTesting(false);
    }
  };

  const handleCopyGuide = async () => {
    try {
      await navigator.clipboard.writeText(activeGuideMarkdown);
      setCopiedGuide(true);
      setTimeout(() => setCopiedGuide(false), 2000);
    } catch {
      setCopiedGuide(false);
    }
  };

  const handleDownloadGuide = () => {
    const blob = new Blob([activeGuideMarkdown], {
      type: 'text/markdown;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download =
      deployGuideTab === 'github_cf'
        ? 'DEPLOYMENT_GITHUB_CLOUDFLARE.md'
        : deployGuideTab === 'cloudrun'
          ? 'DEPLOYMENT_CLOUD_RUN.md'
          : 'DEPLOYMENT_ALTARE.md';
    a.click();
    URL.revokeObjectURL(url);
  };

  const enabledCount = [
    form.webhookEnabled,
    form.dingtalkEnabled,
    form.feishuEnabled,
    form.emailEnabled,
  ].filter(Boolean).length;

  return (
    <section
      className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
      data-testid="live-push-monitor-panel"
    >
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Bell className="w-4 h-4 text-blue-700" />
            <h3 className="text-sm font-semibold text-slate-900">
              实盘买卖自动推送接口与 1 分钟实时行情监控 ({activeVersionLabel})
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            交易日（周一至周五）北京时间 09:00–11:35 / 12:55–15:35（午休 11:36–12:54 自动暂停）通过腾讯/新浪分批容错行情接口刷新全池现价，覆盖开盘前 TWAP 信号（09:00–09:34）、盘中止损/止盈与尾盘/收盘调仓（14:48–15:35），每笔成交独立触发邮件/群通知。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="btn-live-sync-now"
            onClick={() => handleLiveSyncNow(false)}
            disabled={isSyncingNow}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isSyncingNow ? 'animate-spin text-blue-700' : ''}`} />
            {isSyncingNow ? '刷新中...' : '立即检测实时信号'}
          </button>

          <button
            type="button"
            data-testid="btn-open-altare-guide"
            onClick={() => setShowDeployModal(true)}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-slate-900 text-white hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5" />
            免费部署教程 (GitHub / Cloudflare / Cloud Run)
          </button>
        </div>
      </div>

      {/* Session & Polling Strip */}
      <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-4 font-mono tabular-nums">
          <span className="text-slate-700">
            北京时间: <strong className="text-slate-900">{session ? `${session.dateStr} ${session.clockText}` : '同步中...'}</strong>
          </span>
          <span className={`font-sans font-medium ${session?.inSession ? 'text-emerald-700' : 'text-slate-600'}`}>
            状态: {session?.phaseLabel ?? '09:00-11:35 / 12:55-15:35 自动监听'}
          </span>
          {lastLiveSync && (
            <span className="text-slate-500">
              最近轮询: {lastLiveSync.marketDate} {lastLiveSync.marketTime} ({lastLiveSync.source} · {lastLiveSync.totalQuotes}只 · {lastLiveSync.elapsedMs}ms)
            </span>
          )}
        </div>

        <label className="flex items-center gap-2 cursor-pointer select-none text-slate-700">
          <input
            type="checkbox"
            checked={form.autoRefreshInSession}
            onChange={(e) =>
              setForm((prev) => ({ ...prev, autoRefreshInSession: e.target.checked }))
            }
            className="h-4 w-4 accent-blue-700"
          />
          <span>交易时段每 1 分钟自动刷新推送（已启用 {enabledCount} 个通道）</span>
        </label>
      </div>

      {/* Config Form + Dispatch History Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <form onSubmit={handleSaveConfig} className="xl:col-span-7 space-y-4">
          <div
            className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3"
            role="tablist"
            aria-label="推送通道切换"
          >
            {(
              [
                { id: 'dingtalk', label: '钉钉机器人', enabled: form.dingtalkEnabled },
                { id: 'feishu', label: '飞书机器人', enabled: form.feishuEnabled },
                { id: 'webhook', label: '自定义 Webhook', enabled: form.webhookEnabled },
                { id: 'email', label: '邮箱推送 (SMTP)', enabled: form.emailEnabled },
              ] as const
            ).map((ch) => (
              <button
                key={ch.id}
                type="button"
                role="tab"
                aria-selected={activeChannel === ch.id}
                data-testid={`push-tab-${ch.id}`}
                onClick={() => setActiveChannel(ch.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                  activeChannel === ch.id
                    ? 'bg-blue-700 text-white border-blue-700'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {ch.label}
                {ch.enabled ? ' · 已开启' : ''}
              </button>
            ))}
          </div>

          {activeChannel === 'dingtalk' && (
            <div className="space-y-3 text-xs">
              <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={form.dingtalkEnabled}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, dingtalkEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 accent-blue-700"
                />
                启用钉钉群机器人自动推送（支持加签 HMAC-SHA256）
              </label>
              <div>
                <label htmlFor="dingtalk-webhook" className="block text-slate-600 mb-1">
                  钉钉 Webhook URL
                </label>
                <input
                  id="dingtalk-webhook"
                  type="url"
                  placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
                  value={form.dingtalkWebhook}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, dingtalkWebhook: e.target.value }))
                  }
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label htmlFor="dingtalk-secret" className="block text-slate-600 mb-1">
                  安全加签 Secret（可选，若机器人启用加签则必填）
                </label>
                <input
                  id="dingtalk-secret"
                  type="password"
                  placeholder="SEC..."
                  value={form.dingtalkSecret}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, dingtalkSecret: e.target.value }))
                  }
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          )}

          {activeChannel === 'feishu' && (
            <div className="space-y-3 text-xs">
              <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={form.feishuEnabled}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, feishuEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 accent-blue-700"
                />
                启用飞书自定义机器人自动推送（支持签名校验）
              </label>
              <div>
                <label htmlFor="feishu-webhook" className="block text-slate-600 mb-1">
                  飞书 Webhook URL
                </label>
                <input
                  id="feishu-webhook"
                  type="url"
                  placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                  value={form.feishuWebhook}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, feishuWebhook: e.target.value }))
                  }
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label htmlFor="feishu-secret" className="block text-slate-600 mb-1">
                  签名校验 Secret（可选）
                </label>
                <input
                  id="feishu-secret"
                  type="password"
                  placeholder="飞书机器人安全设置中的签名密钥"
                  value={form.feishuSecret}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, feishuSecret: e.target.value }))
                  }
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          )}

          {activeChannel === 'webhook' && (
            <div className="space-y-3 text-xs">
              <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={form.webhookEnabled}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, webhookEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 accent-blue-700"
                />
                启用标准 HTTP JSON Webhook（兼容企业微信 / 自建接收端 / 券商接口网关）
              </label>
              <div>
                <label htmlFor="custom-webhook-url" className="block text-slate-600 mb-1">
                  Webhook URL（POST JSON，含交易明细数组、仓位变化%与 Markdown）
                </label>
                <input
                  id="custom-webhook-url"
                  type="url"
                  placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                  value={form.webhookUrl}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, webhookUrl: e.target.value }))
                  }
                  className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          )}

          {activeChannel === 'email' && (
            <div className="space-y-3 text-xs">
              <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={form.emailEnabled}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, emailEnabled: e.target.checked }))
                  }
                  className="h-4 w-4 accent-blue-700"
                />
                启用 SMTP 邮件自动推送（QQ邮箱 / 163邮箱 / Gmail 授权码）
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="smtp-host" className="block text-slate-600 mb-1">
                    SMTP 服务器地址
                  </label>
                  <input
                    id="smtp-host"
                    type="text"
                    placeholder="smtp.gmail.com 或 smtp.qq.com"
                    value={form.smtpHost}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, smtpHost: e.target.value }))
                    }
                    className="w-full px-3 py-1.5 font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="smtp-port" className="block text-slate-600 mb-1">
                    端口 (SSL常用465)
                  </label>
                  <input
                    id="smtp-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={form.smtpPort}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        smtpPort: Number(e.target.value) || 465,
                        smtpSecure: Number(e.target.value) === 465,
                      }))
                    }
                    className="w-full px-3 py-1.5 font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="smtp-user" className="block text-slate-600 mb-1">
                    发件邮箱
                  </label>
                  <input
                    id="smtp-user"
                    type="email"
                    placeholder="sender@qq.com"
                    value={form.smtpUser}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, smtpUser: e.target.value }))
                    }
                    className="w-full px-3 py-1.5 font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="smtp-pass" className="block text-slate-600 mb-1">
                    SMTP 授权码/密码
                  </label>
                  <input
                    id="smtp-pass"
                    type="password"
                    placeholder="邮箱SMTP授权码"
                    value={form.smtpPass}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, smtpPass: e.target.value }))
                    }
                    className="w-full px-3 py-1.5 font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label htmlFor="email-to" className="block text-slate-600 mb-1">
                    接收告警邮箱
                  </label>
                  <input
                    id="email-to"
                    type="email"
                    placeholder="trader@example.com"
                    value={form.emailTo}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, emailTo: e.target.value }))
                    }
                    className="w-full px-3 py-1.5 font-mono border border-slate-300 rounded-md"
                  />
                </div>
              </div>
            </div>
          )}

          {feedback && (
            <div
              role="status"
              data-testid="push-feedback"
              className={`text-xs px-3 py-2 rounded-md border ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {feedback.text}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <button
              type="submit"
              data-testid="btn-save-push-config"
              disabled={isSaving}
              className="px-4 py-2 text-xs font-medium rounded-md bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              {isSaving ? '保存中...' : '保存推送配置'}
            </button>
            <button
              type="button"
              data-testid="btn-test-push"
              onClick={handleTestPush}
              disabled={isTesting}
              className="px-4 py-2 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 disabled:opacity-50 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              {isTesting ? '发送测试中...' : '发送测试推送'}
            </button>
          </div>
        </form>

        {/* Push History Log */}
        <div className="xl:col-span-5 bg-slate-50 border border-slate-200 rounded-md p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-slate-900">
              实时推送回执流水
            </h4>
            <span className="text-[11px] font-mono text-slate-500">
              最近 {history.length} 条
            </span>
          </div>
          {history.length === 0 ? (
            <div className="text-xs text-slate-500 py-8 text-center">
              暂未触发推送；启用上方任一通道并点击「发送测试推送」，或等待交易日产生新买卖成交。
            </div>
          ) : (
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              {history.map((item) => (
                <div
                  key={item.id}
                  className="bg-white border border-slate-200 rounded px-3 py-2 text-xs space-y-0.5"
                >
                  <div className="flex items-center justify-between font-mono tabular-nums">
                    <span className="font-sans font-semibold text-slate-900">
                      {item.channel} · {item.triggerSource === 'auto_live' ? '实盘自动' : '测试'}
                    </span>
                    <span className={item.ok ? 'text-emerald-700 font-semibold' : 'text-red-600 font-semibold'}>
                      {item.ok ? '已送达' : '失败'} · {item.timestamp}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-600 break-all">
                    {item.summary}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Cloud Run + Cloud Scheduler / Altare.gg Deployment Guide Modal */}
      {showDeployModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="altare-deploy-title"
        >
          <div className="bg-white border border-slate-200 rounded-lg max-w-4xl w-full max-h-[88vh] flex flex-col overflow-hidden shadow-xl">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-200 bg-slate-50">
              <div>
                <h3 id="altare-deploy-title" className="text-sm font-semibold text-slate-900">
                  免费云端全自动运行部署教程
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  支持 Google Cloud Run + Cloud Scheduler（零闲置费自动唤醒）与 Altare.gg / 免信用卡替代方案
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyGuide}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1"
                >
                  {copiedGuide ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedGuide ? '已复制' : '复制教程'}
                </button>
                <button
                  type="button"
                  onClick={handleDownloadGuide}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  下载 .md
                </button>
                <button
                  type="button"
                  aria-label="关闭部署教程弹窗"
                  onClick={() => setShowDeployModal(false)}
                  className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-200/70"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="px-5 pt-3 border-b border-slate-200 bg-white flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="deploy-tab-github-cf"
                onClick={() => setDeployGuideTab('github_cf')}
                className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                  deployGuideTab === 'github_cf'
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                GitHub Actions / Cloudflare (最简单 · 免信用卡)
              </button>
              <button
                type="button"
                data-testid="deploy-tab-cloudrun"
                onClick={() => setDeployGuideTab('cloudrun')}
                className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                  deployGuideTab === 'cloudrun'
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                Google Cloud Run + Scheduler
              </button>
              <button
                type="button"
                data-testid="deploy-tab-altare"
                onClick={() => setDeployGuideTab('altare')}
                className={`px-3 py-2 text-xs font-medium border-b-2 transition-colors whitespace-nowrap ${
                  deployGuideTab === 'altare'
                    ? 'border-blue-700 text-blue-700'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                Altare.gg 容器部署
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              <pre
                data-testid="deploy-guide-content"
                className="bg-slate-50 border border-slate-200 rounded-md p-4 text-xs font-mono text-slate-800 whitespace-pre-wrap leading-relaxed"
              >
                {activeGuideMarkdown}
              </pre>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
