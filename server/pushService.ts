import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import {
  formatTradeExecPushMarkdown,
  getTradingSessionStatus,
  isAllowedOutboundUrl,
  signDingTalkWebhookUrl,
  signFeishuPayload,
} from '../src/quant/tradingSession';
import {
  ExecutionOrder,
  LiveHistoryHeldPosition,
  PushChannelConfig,
  PushDispatchRecord,
  TradeRecord,
} from '../src/quant/types';

const CONFIG_PATH = path.resolve(process.cwd(), 'push-config.json');
const MASK_SENTINEL = '********';

function parseEnvBool(val: string | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  const norm = val.trim().toLowerCase();
  if (norm === 'true' || norm === '1' || norm === 'yes') return true;
  if (norm === 'false' || norm === '0' || norm === 'no') return false;
  return fallback;
}

const envSmtpHost = (
  process.env.PUSH_SMTP_HOST ||
  process.env.EMAIL_SMTP_SERVER ||
  'smtp.qq.com'
).trim();
const envSmtpPort =
  Number(process.env.PUSH_SMTP_PORT || process.env.EMAIL_SMTP_PORT || 465) || 465;
const envSmtpSecure = parseEnvBool(process.env.PUSH_SMTP_SECURE, envSmtpPort === 465);
const envSmtpUser = (
  process.env.PUSH_SMTP_USER ||
  process.env.EMAIL_SENDER ||
  ''
).trim();
const envSmtpPass = (
  process.env.PUSH_SMTP_PASS ||
  process.env.EMAIL_AUTH_CODE ||
  ''
).trim();
const envEmailTo = (
  process.env.PUSH_EMAIL_TO ||
  process.env.EMAIL_RECEIVER ||
  ''
).trim();
const hasCompleteEmailEnv = Boolean(
  envSmtpHost && envSmtpUser && envSmtpPass && envEmailTo
);

const DEFAULT_PUSH_CONFIG: PushChannelConfig = {
  webhookEnabled: parseEnvBool(process.env.PUSH_WEBHOOK_ENABLED, false),
  webhookUrl: (process.env.PUSH_WEBHOOK_URL || '').trim(),
  dingtalkEnabled: parseEnvBool(process.env.PUSH_DINGTALK_ENABLED, false),
  dingtalkWebhook: (process.env.PUSH_DINGTALK_WEBHOOK || '').trim(),
  dingtalkSecret: (process.env.PUSH_DINGTALK_SECRET || '').trim(),
  feishuEnabled: parseEnvBool(process.env.PUSH_FEISHU_ENABLED, false),
  feishuWebhook: (process.env.PUSH_FEISHU_WEBHOOK || '').trim(),
  feishuSecret: (process.env.PUSH_FEISHU_SECRET || '').trim(),
  emailEnabled: parseEnvBool(process.env.PUSH_EMAIL_ENABLED, hasCompleteEmailEnv),
  smtpHost: envSmtpHost,
  smtpPort: envSmtpPort,
  smtpSecure: envSmtpSecure,
  smtpUser: envSmtpUser,
  smtpPass: envSmtpPass,
  emailTo: envEmailTo,
  autoRefreshInSession: parseEnvBool(process.env.PUSH_AUTO_REFRESH, true),
};

let cachedPushConfig: PushChannelConfig | null = null;
const pushHistory: PushDispatchRecord[] = [];
const dispatchedTradeKeys = new Set<string>();

function loadPushConfig(): PushChannelConfig {
  if (cachedPushConfig) return cachedPushConfig;
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const parsed = JSON.parse(
        fs.readFileSync(CONFIG_PATH, 'utf8')
      ) as Partial<PushChannelConfig>;
      cachedPushConfig = { ...DEFAULT_PUSH_CONFIG, ...parsed };
      return cachedPushConfig;
    }
  } catch {
    // Fallback cleanly to defaults if config file is corrupted
  }
  cachedPushConfig = { ...DEFAULT_PUSH_CONFIG };
  return cachedPushConfig;
}

export function getPublicPushConfig(): PushChannelConfig & {
  hasDingtalkSecret: boolean;
  hasFeishuSecret: boolean;
  hasSmtpPass: boolean;
} {
  const cfg = loadPushConfig();
  return {
    ...cfg,
    dingtalkSecret: cfg.dingtalkSecret ? MASK_SENTINEL : '',
    feishuSecret: cfg.feishuSecret ? MASK_SENTINEL : '',
    smtpPass: cfg.smtpPass ? MASK_SENTINEL : '',
    hasDingtalkSecret: Boolean(cfg.dingtalkSecret),
    hasFeishuSecret: Boolean(cfg.feishuSecret),
    hasSmtpPass: Boolean(cfg.smtpPass),
  };
}

export function getInternalPushConfig(): PushChannelConfig {
  return loadPushConfig();
}

export function savePushConfig(
  incoming: Partial<PushChannelConfig>
): { ok: true; config: ReturnType<typeof getPublicPushConfig> } | { ok: false; error: string } {
  const prev = loadPushConfig();

  const cleanStr = (v: unknown, fallback = '') =>
    typeof v === 'string' ? v.trim() : fallback;

  const nextWebhookUrl = cleanStr(incoming.webhookUrl, prev.webhookUrl);
  const nextDingtalkUrl = cleanStr(incoming.dingtalkWebhook, prev.dingtalkWebhook);
  const nextFeishuUrl = cleanStr(incoming.feishuWebhook, prev.feishuWebhook);

  const webhookEnabled =
    incoming.webhookEnabled !== undefined
      ? Boolean(incoming.webhookEnabled)
      : prev.webhookEnabled;
  const dingtalkEnabled =
    incoming.dingtalkEnabled !== undefined
      ? Boolean(incoming.dingtalkEnabled)
      : prev.dingtalkEnabled;
  const feishuEnabled =
    incoming.feishuEnabled !== undefined
      ? Boolean(incoming.feishuEnabled)
      : prev.feishuEnabled;
  const emailEnabled =
    incoming.emailEnabled !== undefined
      ? Boolean(incoming.emailEnabled)
      : prev.emailEnabled;

  if (webhookEnabled || nextWebhookUrl) {
    if (nextWebhookUrl) {
      const chk = isAllowedOutboundUrl(nextWebhookUrl);
      if (!chk.ok) return { ok: false, error: `自定义 Webhook 地址无效: ${chk.error}` };
    } else if (webhookEnabled) {
      return { ok: false, error: '已开启自定义 Webhook，请填写完整 URL 地址' };
    }
  }

  if (dingtalkEnabled || nextDingtalkUrl) {
    if (nextDingtalkUrl) {
      const chk = isAllowedOutboundUrl(nextDingtalkUrl);
      if (!chk.ok) return { ok: false, error: `钉钉机器人地址无效: ${chk.error}` };
    } else if (dingtalkEnabled) {
      return { ok: false, error: '已开启钉钉机器人，请填写 Webhook 地址' };
    }
  }

  if (feishuEnabled || nextFeishuUrl) {
    if (nextFeishuUrl) {
      const chk = isAllowedOutboundUrl(nextFeishuUrl);
      if (!chk.ok) return { ok: false, error: `飞书机器人地址无效: ${chk.error}` };
    } else if (feishuEnabled) {
      return { ok: false, error: '已开启飞书机器人，请填写 Webhook 地址' };
    }
  }

  const smtpPort = Number(incoming.smtpPort ?? prev.smtpPort ?? 465);
  if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
    return { ok: false, error: 'SMTP 端口号无效（需在 1~65535 之间）' };
  }

  const smtpHost = cleanStr(incoming.smtpHost, prev.smtpHost);
  const smtpUser = cleanStr(incoming.smtpUser, prev.smtpUser);
  const emailTo = cleanStr(incoming.emailTo, prev.emailTo);
  if (smtpHost) {
    const smtpHostChk = isAllowedOutboundUrl(`https://${smtpHost}`);
    if (!smtpHostChk.ok) {
      return { ok: false, error: `SMTP 服务器地址无效: ${smtpHostChk.error}` };
    }
  }
  if (emailEnabled && (!smtpHost || !smtpUser || !emailTo)) {
    return { ok: false, error: '已开启邮箱推送，请填写 SMTP 服务器、发件账号与收件邮箱' };
  }

  const keepOrReplaceSecret = (val: unknown, oldVal: string) => {
    if (typeof val !== 'string') return oldVal;
    const trimmed = val.trim();
    if (trimmed === MASK_SENTINEL) return oldVal;
    return trimmed;
  };

  const merged: PushChannelConfig = {
    webhookEnabled,
    webhookUrl: nextWebhookUrl,
    dingtalkEnabled,
    dingtalkWebhook: nextDingtalkUrl,
    dingtalkSecret: keepOrReplaceSecret(incoming.dingtalkSecret, prev.dingtalkSecret),
    feishuEnabled,
    feishuWebhook: nextFeishuUrl,
    feishuSecret: keepOrReplaceSecret(incoming.feishuSecret, prev.feishuSecret),
    emailEnabled,
    smtpHost,
    smtpPort,
    smtpSecure:
      incoming.smtpSecure !== undefined
        ? Boolean(incoming.smtpSecure)
        : prev.smtpSecure,
    smtpUser,
    smtpPass: keepOrReplaceSecret(incoming.smtpPass, prev.smtpPass),
    emailTo,
    autoRefreshInSession:
      incoming.autoRefreshInSession !== undefined
        ? Boolean(incoming.autoRefreshInSession)
        : prev.autoRefreshInSession,
  };

  cachedPushConfig = merged;
  const tmp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_PATH);

  return { ok: true, config: getPublicPushConfig() };
}

export function getPushDispatchHistory(): PushDispatchRecord[] {
  return pushHistory;
}

function recordDispatch(entry: Omit<PushDispatchRecord, 'id' | 'timestamp'>) {
  const { dateStr, clockText } = getTradingSessionStatus();
  pushHistory.unshift({
    id: `push-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: `${dateStr} ${clockText}`,
    ...entry,
  });
  if (pushHistory.length > 40) pushHistory.pop();
}

export interface PushPortfolioStats {
  totalEquityRmb?: number;
  compoundedEquityRmb?: number;
  todayReturnPct?: number;
  totalReturnPct?: number;
  cashRmb?: number;
  totalMarketValueRmb?: number;
  holdingPnlByCode?: Record<string, { unrealizedPnlRmb: number; unrealizedPnlPct: number }>;
  heldPositions?: LiveHistoryHeldPosition[];
}

export async function dispatchToEnabledChannels(params: {
  strategyLabel: string;
  marketDate: string;
  trades?: TradeRecord[];
  orders?: ExecutionOrder[];
  triggerSource: 'auto_live' | 'manual_test';
  summaryMode?: 'trade_alert' | 'order_alert' | 'daily_1530_summary' | 'daily_1600_summary' | 'manual_test';
  configOverride?: Partial<PushChannelConfig>;
  portfolioStats?: PushPortfolioStats;
}): Promise<{
  sentCount: number;
  results: Array<{ channel: string; ok: boolean; detail: string }>;
}> {
  const baseCfg = loadPushConfig();
  const cfg: PushChannelConfig = {
    ...baseCfg,
    ...(params.configOverride ?? {}),
  };
  const { clockText } = getTradingSessionStatus();
  const msg = formatTradeExecPushMarkdown({
    strategyLabel: params.strategyLabel,
    marketDate: params.marketDate,
    clockText,
    trades: params.trades,
    orders: params.orders,
    triggerSource: params.triggerSource,
    summaryMode: params.summaryMode,
    portfolioStats: params.portfolioStats,
  });

  const results: Array<{ channel: string; ok: boolean; detail: string }> = [];

  if (cfg.webhookEnabled && cfg.webhookUrl) {
    const chk = isAllowedOutboundUrl(cfg.webhookUrl);
    if (!chk.ok || !chk.url) {
      const detail = chk.error || 'Webhook 地址不合法';
      results.push({ channel: '自定义Webhook', ok: false, detail });
      recordDispatch({
        triggerSource: params.triggerSource,
        channel: '自定义Webhook',
        ok: false,
        summary: detail,
      });
    } else {
      try {
        const resp = await fetch(chk.url.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(7000),
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: { title: msg.title, content: msg.markdown, text: msg.markdown },
            title: msg.title,
            text: msg.plainText,
            strategy: params.strategyLabel,
            date: params.marketDate,
            trades: params.trades ?? [],
            orders: params.orders ?? [],
          }),
        });
        const detail = resp.ok ? `HTTP ${resp.status} 发送成功` : `目标返回 HTTP ${resp.status}`;
        results.push({ channel: '自定义Webhook', ok: resp.ok, detail });
        recordDispatch({
          triggerSource: params.triggerSource,
          channel: '自定义Webhook',
          ok: resp.ok,
          summary: `${msg.title} · ${detail}`,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : '网络请求失败';
        results.push({ channel: '自定义Webhook', ok: false, detail });
        recordDispatch({
          triggerSource: params.triggerSource,
          channel: '自定义Webhook',
          ok: false,
          summary: detail,
        });
      }
    }
  }

  if (cfg.dingtalkEnabled && cfg.dingtalkWebhook) {
    const chk = isAllowedOutboundUrl(cfg.dingtalkWebhook);
    if (!chk.ok || !chk.url) {
      const detail = chk.error || '钉钉 Webhook 地址不合法';
      results.push({ channel: '钉钉机器人', ok: false, detail });
    } else {
      try {
        const targetUrl = cfg.dingtalkSecret
          ? signDingTalkWebhookUrl(chk.url.toString(), cfg.dingtalkSecret)
          : chk.url.toString();
        const kw = (process.env.PUSH_DINGTALK_KEYWORD || '').trim();
        const dtTitle = kw && !msg.title.includes(kw) ? `[${kw}] ${msg.title}` : msg.title;
        const dtText = kw && !msg.markdown.includes(kw) ? `**[${kw}]**\n\n${msg.markdown}` : msg.markdown;
        const resp = await fetch(targetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(7000),
          body: JSON.stringify({
            msgtype: 'markdown',
            markdown: { title: dtTitle, text: dtText },
          }),
        });
        let dtOk = resp.ok;
        let detail = resp.ok ? `HTTP ${resp.status} 发送成功` : `钉钉返回 HTTP ${resp.status}`;
        if (resp.ok) {
          try {
            const body = (await resp.json()) as { errcode?: number; errmsg?: string };
            if (typeof body?.errcode === 'number' && body.errcode !== 0) {
              dtOk = false;
              detail = `钉钉拒绝 (errcode=${body.errcode}): ${body.errmsg || 'unknown'}`;
            }
          } catch {
            // Non-JSON 2xx response treated as success
          }
        }
        results.push({ channel: '钉钉机器人', ok: dtOk, detail });
        recordDispatch({
          triggerSource: params.triggerSource,
          channel: '钉钉机器人',
          ok: dtOk,
          summary: `${dtTitle} · ${detail}`,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : '钉钉请求失败';
        results.push({ channel: '钉钉机器人', ok: false, detail });
        recordDispatch({
          triggerSource: params.triggerSource,
          channel: '钉钉机器人',
          ok: false,
          summary: detail,
        });
      }
    }
  }

  if (cfg.feishuEnabled && cfg.feishuWebhook) {
    const chk = isAllowedOutboundUrl(cfg.feishuWebhook);
    if (!chk.ok || !chk.url) {
      const detail = chk.error || '飞书 Webhook 地址不合法';
      results.push({ channel: '飞书机器人', ok: false, detail });
    } else {
      try {
        const signed = cfg.feishuSecret ? signFeishuPayload(cfg.feishuSecret) : null;
        const resp = await fetch(chk.url.toString(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(7000),
          body: JSON.stringify({
            ...(signed ?? {}),
            msg_type: 'text',
            content: { text: msg.plainText },
          }),
        });
        const detail = resp.ok ? `HTTP ${resp.status} 发送成功` : `飞书返回 HTTP ${resp.status}`;
        results.push({ channel: '飞书机器人', ok: resp.ok, detail });
        recordDispatch({
          triggerSource: params.triggerSource,
          channel: '飞书机器人',
          ok: resp.ok,
          summary: `${msg.title} · ${detail}`,
        });
      } catch (err) {
        const detail = err instanceof Error ? err.message : '飞书请求失败';
        results.push({ channel: '飞书机器人', ok: false, detail });
        recordDispatch({
          triggerSource: params.triggerSource,
          channel: '飞书机器人',
          ok: false,
          summary: detail,
        });
      }
    }
  }

  if (cfg.emailEnabled && cfg.smtpHost && cfg.smtpUser && cfg.emailTo) {
    try {
      const transporter = nodemailer.createTransport({
        host: cfg.smtpHost,
        port: cfg.smtpPort,
        secure: cfg.smtpSecure,
        auth: {
          user: cfg.smtpUser,
          pass: cfg.smtpPass,
        },
        connectionTimeout: 8000,
      });
      await transporter.sendMail({
        from: cfg.smtpUser,
        to: cfg.emailTo,
        subject: msg.title,
        text: msg.plainText,
        html: msg.html,
      });
      const detail = `已发送至 ${cfg.emailTo}`;
      results.push({ channel: '邮件SMTP', ok: true, detail });
      recordDispatch({
        triggerSource: params.triggerSource,
        channel: '邮件SMTP',
        ok: true,
        summary: `${msg.title} · ${detail}`,
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'SMTP 邮件发送失败';
      results.push({ channel: '邮件SMTP', ok: false, detail });
      recordDispatch({
        triggerSource: params.triggerSource,
        channel: '邮件SMTP',
        ok: false,
        summary: detail,
      });
    }
  }

  return {
    sentCount: results.filter((r) => r.ok).length,
    results,
  };
}

export async function detectAndPushNewTradeSignals(params: {
  strategyLabel: string;
  marketDate: string;
  lookbackDates?: string[];
  trades: TradeRecord[];
  orders: ExecutionOrder[];
  now?: Date;
  dispatchFn?: typeof dispatchToEnabledChannels;
  forceChannelsEnabled?: boolean;
  portfolioStats?: PushPortfolioStats;
}): Promise<{
  pushedTrades: number;
  pushedOrders: number;
  results: Array<{ channel: string; ok: boolean; detail: string }>;
}> {
  const cfg = loadPushConfig();
  const anyEnabled =
    params.forceChannelsEnabled ||
    cfg.webhookEnabled ||
    cfg.dingtalkEnabled ||
    cfg.feishuEnabled ||
    cfg.emailEnabled;
  if (!anyEnabled) return { pushedTrades: 0, pushedOrders: 0, results: [] };

  const sender = params.dispatchFn ?? dispatchToEnabledChannels;
  const session = getTradingSessionStatus(params.now);
  const targetDates = new Set(
    params.lookbackDates && params.lookbackDates.length > 0
      ? params.lookbackDates
      : [params.marketDate]
  );
  const todayTrades = params.trades.filter(
    (t) => targetDates.has(t.date) && Number.isFinite(t.shares) && t.shares >= 100
  );
  const newTrades = todayTrades.filter((t) => {
    const key = `T|${t.date}|${t.code}|${t.side}|${t.execTime}`;
    return !dispatchedTradeKeys.has(key);
  });

  // Capture active BUY/SELL target orders during:
  // 1) Pre-open window (09:00-09:34 CST) prior to opening TWAP execution
  // 2) Pre-close / post-close window (14:45-16:30 CST) when next-day TWAP queue is formed or delayed cron catches up
  const inOrderSignalWindow =
    session.isPreOpenSignal ||
    session.isPreCloseAuction ||
    session.phase === 'post_close_sync' ||
    (session.isWeekday &&
      session.clockText >= '14:45:00' &&
      session.clockText <= '16:30:00');
  const activeOrders = inOrderSignalWindow
    ? params.orders.filter((o) => {
        if (o.action === 'HOLD' || !Number.isFinite(o.shares) || o.shares < 100) return false;
        const key = `O|${params.marketDate}|${o.code}|${o.action}|${o.targetWeight.toFixed(1)}`;
        return !dispatchedTradeKeys.has(key);
      })
    : [];

  if (newTrades.length === 0 && activeOrders.length === 0) {
    return { pushedTrades: 0, pushedOrders: 0, results: [] };
  }

  const allResults: Array<{ channel: string; ok: boolean; detail: string }> = [];
  let pushedTrades = 0;
  for (let i = 0; i < newTrades.length; i++) {
    const t = newTrades[i];
    const res = await sender({
      strategyLabel: params.strategyLabel,
      marketDate: t.date || params.marketDate,
      trades: [t],
      orders: [],
      triggerSource: 'auto_live',
      summaryMode: 'trade_alert',
      portfolioStats: params.portfolioStats,
    });
    allResults.push(...res.results);
    if (res.sentCount > 0) {
      dispatchedTradeKeys.add(`T|${t.date}|${t.code}|${t.side}|${t.execTime}`);
      pushedTrades++;
    }
    // Brief polite pause between consecutive SMTP emails to avoid QQ SMTP rate limits
    if (i < newTrades.length - 1 && !params.dispatchFn) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }

  let pushedOrders = 0;
  if (activeOrders.length > 0) {
    const res = await sender({
      strategyLabel: params.strategyLabel,
      marketDate: params.marketDate,
      trades: [],
      orders: activeOrders,
      triggerSource: 'auto_live',
      summaryMode: 'order_alert',
      portfolioStats: params.portfolioStats,
    });
    allResults.push(...res.results);
    if (res.sentCount > 0) {
      for (const o of activeOrders) {
        dispatchedTradeKeys.add(
          `O|${params.marketDate}|${o.code}|${o.action}|${o.targetWeight.toFixed(1)}`
        );
      }
      pushedOrders = activeOrders.length;
    }
  }

  return {
    pushedTrades,
    pushedOrders,
    results: allResults,
  };
}

export function importDispatchedTradeKeys(keys: string[]): void {
  for (const k of keys) {
    if (typeof k === 'string' && k) {
      dispatchedTradeKeys.add(k);
    }
  }
}

export function exportDispatchedTradeKeys(limit = 500): string[] {
  const all = Array.from(dispatchedTradeKeys);
  return all.length > limit ? all.slice(all.length - limit) : all;
}

