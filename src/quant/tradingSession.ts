import crypto from 'node:crypto';
import {
  ExecutionOrder,
  LiveHistoryHeldPosition,
  TradeRecord,
} from './types';

export type TradingSessionPhase =
  | 'weekend'
  | 'pre_market'
  | 'morning_open'
  | 'lunch_break'
  | 'afternoon_open'
  | 'post_close_sync'
  | 'after_hours';

export interface TradingSessionStatus {
  dateStr: string;
  clockText: string;
  weekday: number; // 0=Sun..6=Sat
  isWeekday: boolean;
  inSession: boolean; // 09:00-11:35 or 12:55-15:35 Mon-Fri CST
  isPreOpenSignal: boolean; // 09:00-09:34 CST opening TWAP signal window
  isPreCloseAuction: boolean; // 14:48-15:02 CST
  phase: TradingSessionPhase;
  phaseLabel: string;
  recommendedIntervalSec: number;
}

export function getChinaClockParts(now: Date = new Date()): {
  dateStr: string;
  clockText: string;
  weekday: number;
  minutesOfDay: number;
} {
  const dateStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
  }).format(now);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const getPart = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? '';
  const wdStr = getPart('weekday');
  const wdMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const weekday = wdMap[wdStr] ?? 0;
  const hh = Number(getPart('hour')) % 24;
  const mm = Number(getPart('minute'));
  const ss = Number(getPart('second'));
  const clockText = `${String(hh).padStart(2, '0')}:${String(mm).padStart(
    2,
    '0'
  )}:${String(ss).padStart(2, '0')}`;

  return {
    dateStr,
    clockText,
    weekday,
    minutesOfDay: hh * 60 + mm,
  };
}

export function getTradingSessionStatus(
  now: Date = new Date()
): TradingSessionStatus {
  const { dateStr, clockText, weekday, minutesOfDay } = getChinaClockParts(now);
  const isWeekday = weekday >= 1 && weekday <= 5;

  if (!isWeekday) {
    return {
      dateStr,
      clockText,
      weekday,
      isWeekday: false,
      inSession: false,
      isPreOpenSignal: false,
      isPreCloseAuction: false,
      phase: 'weekend',
      phaseLabel: '周末休市 · 暂停自动轮询',
      recommendedIntervalSec: 60,
    };
  }

  // 09:00 (540) .. 11:35 (695)
  if (minutesOfDay >= 9 * 60 && minutesOfDay <= 11 * 60 + 35) {
    const isPreOpenSignal = minutesOfDay <= 9 * 60 + 34;
    return {
      dateStr,
      clockText,
      weekday,
      isWeekday: true,
      inSession: true,
      isPreOpenSignal,
      isPreCloseAuction: false,
      phase: 'morning_open',
      phaseLabel: isPreOpenSignal
        ? '盘前/早盘窗口 (09:00-09:34 · 检测TWAP开盘信号并实时推送)'
        : '早盘交易时段 (09:00-11:35 · 实时监控与止损/止盈推送)',
      recommendedIntervalSec: 60,
    };
  }

  // 11:36 .. 12:54
  if (minutesOfDay > 11 * 60 + 35 && minutesOfDay < 12 * 60 + 55) {
    return {
      dateStr,
      clockText,
      weekday,
      isWeekday: true,
      inSession: false,
      isPreOpenSignal: false,
      isPreCloseAuction: false,
      phase: 'lunch_break',
      phaseLabel: '午间休市 (11:36-12:54 · 暂停轮询)',
      recommendedIntervalSec: 60,
    };
  }

  // 12:55 (775) .. 15:35 (935)
  if (minutesOfDay >= 12 * 60 + 55 && minutesOfDay <= 15 * 60 + 35) {
    const isPreCloseAuction =
      minutesOfDay >= 14 * 60 + 48 && minutesOfDay <= 15 * 60 + 2;
    const phase: TradingSessionPhase =
      minutesOfDay > 15 * 60 ? 'post_close_sync' : 'afternoon_open';
    return {
      dateStr,
      clockText,
      weekday,
      isWeekday: true,
      inSession: true,
      isPreOpenSignal: false,
      isPreCloseAuction,
      phase,
      phaseLabel: isPreCloseAuction
        ? '尾盘信号窗口 (14:48-15:02 · 实时检测调仓并推送邮箱/群机器人)'
        : phase === 'post_close_sync'
          ? '收盘清算同步时段 (15:01-15:35 · 落盘日线与汇总推送)'
          : '午盘交易时段 (12:55-15:35 · 实时监控与买卖推送)',
      recommendedIntervalSec: 60,
    };
  }

  if (minutesOfDay < 9 * 60) {
    return {
      dateStr,
      clockText,
      weekday,
      isWeekday: true,
      inSession: false,
      isPreOpenSignal: false,
      isPreCloseAuction: false,
      phase: 'pre_market',
      phaseLabel: '盘前待机 (09:00 自动唤醒)',
      recommendedIntervalSec: 60,
    };
  }

  return {
    dateStr,
    clockText,
    weekday,
    isWeekday: true,
    inSession: false,
    isPreOpenSignal: false,
    isPreCloseAuction: false,
    phase: 'after_hours',
    phaseLabel: '盘后休市 (下个交易日 09:00 启动)',
    recommendedIntervalSec: 60,
  };
}

export function isWithinGithubCronWindow(now: Date = new Date()): boolean {
  const { weekday, minutesOfDay } = getChinaClockParts(now);
  if (weekday < 1 || weekday > 5) return false;
  const inMorning = minutesOfDay >= 9 * 60 + 25 && minutesOfDay <= 11 * 60 + 35;
  const inAfternoon = minutesOfDay >= 12 * 60 + 55 && minutesOfDay <= 15 * 60 + 35;
  return inMorning || inAfternoon;
}

export function isWithinGithubCatchupWindow(now: Date = new Date()): boolean {
  if (isWithinGithubCronWindow(now)) return true;
  const { weekday, minutesOfDay } = getChinaClockParts(now);
  if (weekday < 1 || weekday > 5) return false;
  // Allow GitHub Actions queue delay catch-up right after morning/afternoon sessions
  const morningCatchup =
    minutesOfDay > 11 * 60 + 35 && minutesOfDay <= 12 * 60;
  const afternoonCatchup =
    minutesOfDay > 15 * 60 + 35 && minutesOfDay <= 16 * 60 + 30;
  return morningCatchup || afternoonCatchup;
}

export interface AShareTradingDayCheck {
  dateStr: string;
  clockText: string;
  isTradingDay: boolean;
  confirmed: boolean;
  source: 'weekend' | 'builtin-calendar' | 'szse-calendar' | 'tencent-quote' | 'weekday-fallback';
  detail: string;
}

// 2027 年 A 股工作日休市日（来源：深交所官方交易日历接口 monthList，逐个核对）。
// GitHub Actions runner 位于海外，直连 szse.cn 可能失败；内置当年官方日历可立即判定。
const ASHARE_WEEKDAY_HOLIDAYS_2027 = new Set<string>([
  '2027-01-01', // 元旦
  '2027-02-05', // 春节
  '2027-02-08',
  '2027-02-09',
  '2027-02-10',
  '2027-02-11',
  '2027-02-12',
  '2027-04-05', // 清明节
  '2027-05-03', // 劳动节
  '2027-05-04',
  '2027-05-05',
  '2027-06-09', // 端午节
  '2027-09-15', // 中秋节
  '2027-10-01', // 国庆节
  '2027-10-04',
  '2027-10-05',
  '2027-10-06',
  '2027-10-07',
]);

function getBuiltinAShareCalendarStatus(
  dateStr: string
): { known: boolean; isTradingDay?: boolean; detail?: string } {
  if (!dateStr.startsWith('2027-')) return { known: false };
  if (ASHARE_WEEKDAY_HOLIDAYS_2027.has(dateStr)) {
    return {
      known: true,
      isTradingDay: false,
      detail: '内置 2027 年 A 股休市日历（深交所官方日历）',
    };
  }
  return {
    known: true,
    isTradingDay: true,
    detail: '内置 2027 年 A 股交易日历（工作日且非休市日，深交所官方日历）',
  };
}

const SZSE_CALENDAR_MONTH_URL =
  'https://www.szse.cn/api/report/exchange/onepersistenthour/monthList?month=';
const TENCENT_INDEX_QUOTE_URL = 'https://qt.gtimg.cn/q=sh000300';
const TRADING_DAY_FETCH_TIMEOUT_MS = 8000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchSzseTradingDayFromCalendar(
  dateStr: string,
  timeoutMs: number = TRADING_DAY_FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; isTradingDay?: boolean; detail: string }> {
  const month = dateStr.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return { ok: false, detail: `无效日期 ${dateStr}` };
  }
  try {
    const res = await fetchWithTimeout(
      `${SZSE_CALENDAR_MONTH_URL}${month}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://www.szse.cn/aboutus/calendar/',
          Accept: 'application/json, text/plain, */*',
        },
      },
      timeoutMs
    );
    if (!res.ok) {
      return { ok: false, detail: `深交所日历 HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      data?: Array<{ jyrq?: string; jybz?: string | number }>;
    };
    const rows = Array.isArray(json?.data) ? json.data : [];
    const row = rows.find((r) => r && String(r.jyrq || '').trim() === dateStr);
    if (!row) {
      return { ok: false, detail: `深交所日历缺少 ${dateStr} 数据` };
    }
    const flag = String(row.jybz ?? '').trim();
    if (flag !== '0' && flag !== '1') {
      return { ok: false, detail: `深交所日历交易标志异常 (${flag || '空'})` };
    }
    return {
      ok: true,
      isTradingDay: flag === '1',
      detail: `深交所官方交易日历 jybz=${flag}`,
    };
  } catch (err) {
    return {
      ok: false,
      detail: `深交所日历请求失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function fetchTencentIndexLatestDate(
  timeoutMs: number = TRADING_DAY_FETCH_TIMEOUT_MS
): Promise<{ ok: boolean; marketDate?: string; detail: string }> {
  try {
    const res = await fetchWithTimeout(
      TENCENT_INDEX_QUOTE_URL,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: 'https://gu.qq.com/',
        },
      },
      timeoutMs
    );
    if (!res.ok) {
      return { ok: false, detail: `腾讯行情 HTTP ${res.status}` };
    }
    const raw = new TextDecoder('latin1').decode(await res.arrayBuffer());
    const m = raw.match(/v_sh000300="([^"]*)"/);
    if (!m) {
      return { ok: false, detail: '腾讯行情响应缺少 sh000300' };
    }
    const parts = m[1].split('~');
    const tsRaw = (parts[30] || '').trim();
    const tsDigits = tsRaw.replace(/\D/g, '');
    if (tsDigits.length < 8) {
      return { ok: false, detail: '腾讯行情缺少有效时间戳' };
    }
    const marketDate = `${tsDigits.slice(0, 4)}-${tsDigits.slice(4, 6)}-${tsDigits.slice(6, 8)}`;
    return {
      ok: true,
      marketDate,
      detail: `腾讯 sh000300 最新行情时间 ${tsRaw}`,
    };
  } catch (err) {
    return {
      ok: false,
      detail: `腾讯行情请求失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Resolves whether today (Asia/Shanghai) is an A-share trading day.
 * Primary source: built-in 2027 official calendar (SZSE monthList snapshot),
 * then live SZSE official trading calendar API for other years.
 * Fallback: Tencent sh000300 quote date (only conclusive at/after 09:45 CST
 * when today's quote is absent, or whenever today's quote is present).
 * If all sources fail, fail-open on weekdays so real sessions are not missed;
 * runSingleTick still performs an in-session live-quote-date check.
 */
export async function resolveAShareTradingDayStatus(
  now: Date = new Date()
): Promise<AShareTradingDayCheck> {
  const { dateStr, clockText, weekday, minutesOfDay } = getChinaClockParts(now);
  if (weekday < 1 || weekday > 5) {
    return {
      dateStr,
      clockText,
      isTradingDay: false,
      confirmed: true,
      source: 'weekend',
      detail: '周末休市',
    };
  }

  const builtin = getBuiltinAShareCalendarStatus(dateStr);
  if (builtin.known && typeof builtin.isTradingDay === 'boolean') {
    return {
      dateStr,
      clockText,
      isTradingDay: builtin.isTradingDay,
      confirmed: true,
      source: 'builtin-calendar',
      detail: builtin.detail || '内置 A 股交易日历',
    };
  }

  const szse = await fetchSzseTradingDayFromCalendar(dateStr);
  if (szse.ok && typeof szse.isTradingDay === 'boolean') {
    return {
      dateStr,
      clockText,
      isTradingDay: szse.isTradingDay,
      confirmed: true,
      source: 'szse-calendar',
      detail: szse.detail,
    };
  }

  const tencent = await fetchTencentIndexLatestDate();
  if (tencent.ok && tencent.marketDate) {
    if (tencent.marketDate === dateStr) {
      return {
        dateStr,
        clockText,
        isTradingDay: true,
        confirmed: true,
        source: 'tencent-quote',
        detail: `${tencent.detail}，已出现今日行情`,
      };
    }
    if (tencent.marketDate < dateStr) {
      if (minutesOfDay >= 9 * 60 + 45) {
        return {
          dateStr,
          clockText,
          isTradingDay: false,
          confirmed: true,
          source: 'tencent-quote',
          detail: `${tencent.detail}，09:45 后仍无今日行情（${szse.detail}）`,
        };
      }
      return {
        dateStr,
        clockText,
        isTradingDay: true,
        confirmed: false,
        source: 'weekday-fallback',
        detail: `深交所日历不可用（${szse.detail}）；${tencent.detail}，09:45 前无法据此判定休市，暂按工作日放行并由盘中行情二次校验`,
      };
    }
  }

  return {
    dateStr,
    clockText,
    isTradingDay: true,
    confirmed: false,
    source: 'weekday-fallback',
    detail: `深交所日历不可用（${szse.detail}）；腾讯行情亦不可用（${tencent.detail}），暂按工作日放行`,
  };
}

export function isAllowedOutboundUrl(rawUrl: string): {
  ok: boolean;
  url?: URL;
  error?: string;
} {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return { ok: false, error: 'URL 不能为空' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'URL 格式无效，请填写完整 http(s):// 地址' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return { ok: false, error: '仅支持 HTTP 或 HTTPS 协议' };
  }
  const rawHost = parsed.hostname.toLowerCase();
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.startsWith('127.') ||
    host === '::1' ||
    host === '::' ||
    host === '0.0.0.0' ||
    host.startsWith('169.254.') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('::ffff:') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return { ok: false, error: '禁止推送至内网或本机保留地址' };
  }
  return { ok: true, url: parsed };
}

export function signDingTalkWebhookUrl(
  webhookUrl: string,
  secret: string,
  timestampMs: number = Date.now()
): string {
  const cleanSecret = secret.trim();
  if (!cleanSecret) return webhookUrl;
  const stringToSign = `${timestampMs}\n${cleanSecret}`;
  const hmac = crypto
    .createHmac('sha256', cleanSecret)
    .update(stringToSign, 'utf8')
    .digest('base64');
  const sign = encodeURIComponent(hmac);
  const sep = webhookUrl.includes('?') ? '&' : '?';
  return `${webhookUrl}${sep}timestamp=${timestampMs}&sign=${sign}`;
}

export function signFeishuPayload(
  secret: string,
  timestampSec: number = Math.floor(Date.now() / 1000)
): { timestamp: string; sign: string } | null {
  const cleanSecret = secret.trim();
  if (!cleanSecret) return null;
  const stringToSign = `${timestampSec}\n${cleanSecret}`;
  const sign = crypto
    .createHmac('sha256', stringToSign)
    .update('')
    .digest('base64');
  return {
    timestamp: String(timestampSec),
    sign,
  };
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export type PushSummaryMode =
  | 'trade_alert'
  | 'order_alert'
  | 'daily_1530_summary'
  | 'daily_1600_summary'
  | 'manual_test';

export function formatTradeExecPushMarkdown(params: {
  strategyLabel: string;
  marketDate: string;
  clockText: string;
  trades?: TradeRecord[];
  orders?: ExecutionOrder[];
  triggerSource: 'auto_live' | 'manual_test';
  summaryMode?: PushSummaryMode;
  portfolioStats?: {
    totalEquityRmb?: number;
    compoundedEquityRmb?: number;
    todayReturnPct?: number;
    totalReturnPct?: number;
    cashRmb?: number;
    totalMarketValueRmb?: number;
    holdingPnlByCode?: Record<string, { unrealizedPnlRmb: number; unrealizedPnlPct: number }>;
    heldPositions?: LiveHistoryHeldPosition[];
  };
}): { title: string; markdown: string; plainText: string; html: string } {
  const {
    strategyLabel,
    marketDate,
    clockText,
    trades = [],
    orders = [],
    triggerSource,
    summaryMode,
    portfolioStats,
  } = params;

  const cleanTrades = trades.filter((t) => Number.isFinite(t.shares) && t.shares >= 100);
  const cleanHeldPositions = (portfolioStats?.heldPositions ?? []).filter(
    (p) => Number.isFinite(p.shares) && p.shares >= 100
  );
  const holdingsMvRmb =
    portfolioStats?.totalMarketValueRmb ??
    cleanHeldPositions.reduce((s, p) => s + p.marketValueRmb, 0);
  const holdingsUnrealizedPnlRmb = cleanHeldPositions.reduce(
    (s, p) => s + p.unrealizedPnlRmb,
    0
  );

  const isDaily1600 = summaryMode === 'daily_1600_summary';
  const isDailySummary = summaryMode === 'daily_1530_summary' || isDaily1600;
  const isTest = triggerSource === 'manual_test' && !isDailySummary;
  const singleTrade = !isTest && !isDailySummary && cleanTrades.length === 1 ? cleanTrades[0] : null;
  const todayRet = portfolioStats?.todayReturnPct ?? 0;
  const todayRetStr = `${todayRet >= 0 ? '+' : ''}${todayRet.toFixed(2)}%`;

  const title = isDailySummary
    ? `[${isDaily1600 ? '16:00' : '15:30'} 收盘总结] ApexQuant ${strategyLabel} (${marketDate}) ｜ 当日 ${todayRetStr} ｜ 持仓 ${cleanHeldPositions.length}只 / 成交 ${cleanTrades.length}笔`
    : isTest
      ? `[测试推送] ApexQuant ${strategyLabel} 实时信号通道测试 (${marketDate})`
      : singleTrade
        ? `[实盘成交] ${singleTrade.side} ${singleTrade.code} ${singleTrade.name} (¥${singleTrade.amountRmb.toLocaleString()} · ${singleTrade.date} ${singleTrade.execTime})`
        : `[实盘交易信号] ApexQuant ${strategyLabel} ${marketDate} 调仓与成交提醒`;

  const lines: string[] = [
    `### ${title}`,
    `- 触发时间: ${marketDate} ${clockText} (北京时间 CST)`,
    `- 策略版本: ${strategyLabel}`,
  ];
  const hasCompoundedNote =
    portfolioStats &&
    Number.isFinite(portfolioStats.totalEquityRmb) &&
    Number.isFinite(portfolioStats.compoundedEquityRmb) &&
    Math.abs((portfolioStats.compoundedEquityRmb ?? 0) - portfolioStats.totalEquityRmb!) > 5000;
  if (portfolioStats && Number.isFinite(portfolioStats.totalEquityRmb)) {
    const totRet = portfolioStats.totalReturnPct ?? 0;
    const eqLabel = hasCompoundedNote
      ? `实盘本金 ¥${Math.round(portfolioStats.totalEquityRmb!).toLocaleString()} (复利累计 ¥${Math.round(portfolioStats.compoundedEquityRmb!).toLocaleString()})`
      : `总资产 ¥${Math.round(portfolioStats.totalEquityRmb!).toLocaleString()}`;
    const cashPart =
      typeof portfolioStats.cashRmb === 'number' && Number.isFinite(portfolioStats.cashRmb)
        ? ` | 可用现金 ¥${Math.round(portfolioStats.cashRmb).toLocaleString()}`
        : '';
    lines.push(
      `- 账户概览: ${eqLabel}${cashPart} | 当日盈亏 ${todayRetStr} | 累计收益 ${totRet >= 0 ? '+' : ''}${totRet.toFixed(2)}%`
    );
  }
  lines.push('');

  const acctSummaryHtml =
    portfolioStats && Number.isFinite(portfolioStats.totalEquityRmb)
      ? `<p style="margin:0 0 12px 0;font-size:13px;color:#334155;">${
          hasCompoundedNote
            ? `账户实盘本金：<strong>¥${Math.round(portfolioStats.totalEquityRmb!).toLocaleString()}</strong> (复利累计 ¥${Math.round(portfolioStats.compoundedEquityRmb!).toLocaleString()})`
            : `账户总资产：<strong>¥${Math.round(portfolioStats.totalEquityRmb!).toLocaleString()}</strong>`
        }${
          typeof portfolioStats.cashRmb === 'number' && Number.isFinite(portfolioStats.cashRmb)
            ? ` ｜ 可用现金：<strong>¥${Math.round(portfolioStats.cashRmb).toLocaleString()}</strong>`
            : ''
        } ｜ 当日盈亏：<strong style="color:${todayRet >= 0 ? '#b91c1c' : '#15803d'};">${todayRetStr}</strong> ｜ 累计收益：<strong>${(portfolioStats.totalReturnPct ?? 0) >= 0 ? '+' : ''}${(portfolioStats.totalReturnPct ?? 0).toFixed(2)}%</strong></p>`
      : '';

  const htmlBlocks: string[] = [
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',sans-serif;max-width:760px;margin:0 auto;padding:16px;border:1px solid #e2e8f0;border-radius:8px;background:#ffffff;color:#0f172a;">`,
    `<h2 style="margin:0 0 8px 0;font-size:16px;color:#1e3a8a;">${escapeHtmlText(title)}</h2>`,
    `<p style="margin:0 0 8px 0;font-size:13px;color:#475569;">触发时间：<strong>${escapeHtmlText(marketDate)} ${escapeHtmlText(clockText)} (Asia/Shanghai)</strong> ｜ 策略版本：<strong>${escapeHtmlText(strategyLabel)}</strong></p>`,
    acctSummaryHtml,
  ];

  if (cleanTrades.length > 0) {
    const tradeHeading = isDailySummary
      ? `今日实盘成交汇总（共 ${cleanTrades.length} 笔）：`
      : '实际触发买卖成交明细：';
    lines.push(`**${tradeHeading}**`);
    htmlBlocks.push(
      `<h3 style="margin:12px 0 6px 0;font-size:14px;color:#0f172a;">${escapeHtmlText(tradeHeading)}</h3><ul style="margin:0 0 12px 0;padding-left:18px;font-size:13px;line-height:1.7;">`
    );
    for (const t of cleanTrades) {
      const deltaPct = Number((t.targetWeightPct - t.prevWeightPct).toFixed(1));
      const deltaStr = `${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1)}%`;
      const assetTag = t.assetType === 'stock' ? '[A股]' : '[ETF]';
      const heldPnl = portfolioStats?.holdingPnlByCode?.[t.code];
      const pnlStr =
        t.realizedPnlRmb !== null
          ? `已实现盈亏 ${t.realizedPnlRmb >= 0 ? '+' : '-'}¥${Math.abs(
              t.realizedPnlRmb
            ).toLocaleString()} (${(t.realizedPnlPct ?? 0) >= 0 ? '+' : ''}${(
              t.realizedPnlPct ?? 0
            ).toFixed(2)}%)`
          : heldPnl
            ? `当前持仓浮盈亏 ${heldPnl.unrealizedPnlRmb >= 0 ? '+' : '-'}¥${Math.abs(
                heldPnl.unrealizedPnlRmb
              ).toLocaleString()} (${heldPnl.unrealizedPnlPct >= 0 ? '+' : ''}${heldPnl.unrealizedPnlPct.toFixed(2)}%)`
            : `建仓成本 ¥${t.execPrice.toFixed(3)}（新开/加仓暂未平仓实现盈亏）`;
      const rowText = `买卖标的: ${t.side} ${assetTag}${t.code} ${t.name} | 买卖时间: ${t.date} ${t.execTime} (${t.execWindow}) | 成交金额: ¥${t.amountRmb.toLocaleString()} (${t.shares}股 @ ¥${t.execPrice.toFixed(3)}) | 仓位占比: ${t.prevWeightPct.toFixed(1)}% → ${t.targetWeightPct.toFixed(1)}% (${deltaStr}) | 盈亏情况: ${pnlStr} | 触发逻辑: ${t.reason}`;
      lines.push(
        `- **${t.side} ${assetTag}${t.code} ${t.name}** | 买卖时间 **${t.date} ${t.execTime}** (${t.execWindow}) | 成交金额 **¥${t.amountRmb.toLocaleString()}** (${t.shares}股 @ ¥${t.execPrice.toFixed(3)}) | 仓位占比 **${t.prevWeightPct.toFixed(1)}% → ${t.targetWeightPct.toFixed(1)}% (${deltaStr})** | 盈亏情况 **${pnlStr}** | ${t.reason}`
      );
      const badgeColor = t.side === 'BUY' || t.side === 'ADD' ? '#b91c1c' : '#15803d';
      htmlBlocks.push(
        `<li style="margin-bottom:8px;"><strong style="color:${badgeColor};">${escapeHtmlText(t.side)}</strong> ${escapeHtmlText(rowText.replace(`买卖标的: ${t.side} `, ''))}</li>`
      );
    }
    htmlBlocks.push('</ul>');
  } else if (isDailySummary) {
    lines.push('**今日交易总结：**');
    lines.push('- 今日未触发新买卖或止损止盈调仓，策略按规则稳健持有现有标的。');
    htmlBlocks.push(
      '<h3 style="margin:12px 0 6px 0;font-size:14px;color:#0f172a;">今日交易总结</h3><p style="margin:0 0 12px 0;font-size:13px;color:#475569;">今日未触发新买卖或止损止盈调仓，策略按规则稳健持有现有标的。</p>'
    );
  }

  const active = orders.filter(
    (o) => o.action !== 'HOLD' && Number.isFinite(o.shares) && o.shares >= 100
  );
  const displayOrders =
    active.length > 0
      ? active
      : cleanTrades.length === 0 && cleanHeldPositions.length === 0
        ? orders.filter((o) => o.shares >= 100).slice(0, 4)
        : [];

  if (displayOrders.length > 0) {
    if (cleanTrades.length > 0) lines.push('');
    const ordHeading =
      active.length > 0
        ? '最新买卖调仓指令（TWAP / 预执行窗口）：'
        : '当前最新持仓参考：';
    lines.push(`**${ordHeading}**`);
    htmlBlocks.push(
      `<h3 style="margin:12px 0 6px 0;font-size:14px;color:#0f172a;">${escapeHtmlText(ordHeading)}</h3><ul style="margin:0 0 12px 0;padding-left:18px;font-size:13px;line-height:1.6;">`
    );
    for (const o of displayOrders) {
      const deltaPct = Number((o.targetWeight - o.prevWeight).toFixed(1));
      const deltaStr = `${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1)}%`;
      const assetTag = o.assetType === 'stock' ? '[A股]' : '[ETF]';
      const heldPnl = portfolioStats?.holdingPnlByCode?.[o.code];
      const pnlNote = heldPnl
        ? ` | 持仓浮盈亏 ${heldPnl.unrealizedPnlRmb >= 0 ? '+' : '-'}¥${Math.abs(heldPnl.unrealizedPnlRmb).toLocaleString()} (${heldPnl.unrealizedPnlPct >= 0 ? '+' : ''}${heldPnl.unrealizedPnlPct.toFixed(2)}%)`
        : '';
      const isFullExitOrder = o.action === 'SELL' && o.targetWeight <= 0.5;
      const amtSummary = isFullExitOrder
        ? `全部清仓卖出 (${o.shares}股 @ ¥${o.refPrice.toFixed(3)}, 预计回收 ¥${o.estimatedAmount.toLocaleString()})`
        : `预计金额 ¥${o.estimatedAmount.toLocaleString()} (${o.shares}股 @ ¥${o.refPrice.toFixed(3)})`;
      const ordText = `${o.action} ${assetTag}${o.code} ${o.name} | 计划时间 ${o.execTime} | 仓位占比 ${o.prevWeight.toFixed(1)}% → ${o.targetWeight.toFixed(1)}% (${deltaStr}) | ${amtSummary}${pnlNote} | 止损 ¥${o.stopLossPrice} | ${o.reason}`;
      lines.push(
        `- **${o.action} ${assetTag}${o.code} ${o.name}** | 计划时间 ${o.execTime} | 仓位占比 **${o.prevWeight.toFixed(1)}% → ${o.targetWeight.toFixed(1)}% (${deltaStr})** | ${amtSummary}${pnlNote} | 止损 ¥${o.stopLossPrice} | ${o.reason}`
      );
      const badgeColor = o.action === 'BUY' ? '#b91c1c' : o.action === 'HOLD' ? '#475569' : '#15803d';
      htmlBlocks.push(
        `<li style="margin-bottom:6px;"><strong style="color:${badgeColor};">${escapeHtmlText(o.action)}</strong> ${escapeHtmlText(ordText.replace(`${o.action} `, ''))}</li>`
      );
    }
    htmlBlocks.push('</ul>');
  } else if (cleanTrades.length === 0 && !isDailySummary && cleanHeldPositions.length === 0) {
    lines.push('- 当前暂无新增买卖调仓指令（系统于交易时段每5分钟自动监控）。');
    htmlBlocks.push(
      '<p style="font-size:13px;color:#475569;">当前暂无新增买卖调仓指令（系统于交易时段每5分钟自动监控）。</p>'
    );
  }

  // Always include complete current holdings overview whenever available
  if (cleanHeldPositions.length > 0) {
    lines.push('');
    const holdTitle = `目前实盘持仓情况（共 ${cleanHeldPositions.length} 只 · 持仓市值 ¥${Math.round(holdingsMvRmb).toLocaleString()} · 合计浮盈亏 ${holdingsUnrealizedPnlRmb >= 0 ? '+' : '-'}¥${Math.abs(Math.round(holdingsUnrealizedPnlRmb)).toLocaleString()}）：`;
    lines.push(`**${holdTitle}**`);
    const htmlRows: string[] = [];
    for (const p of cleanHeldPositions) {
      const assetTag = p.assetType === 'stock' ? '[A股]' : '[ETF]';
      const pnlSign = p.unrealizedPnlRmb >= 0 ? '+' : '-';
      const daySign = p.dailyReturnPct >= 0 ? '+' : '';
      lines.push(
        `- ${assetTag}**${p.code} ${p.name}** | ${p.shares}股 | 现价 ¥${p.currentPrice.toFixed(3)} (成本 ¥${p.avgCostPrice.toFixed(3)}) | 市值 ¥${p.marketValueRmb.toLocaleString()} (${p.weightPct.toFixed(1)}%) | 当日 ${daySign}${p.dailyReturnPct.toFixed(2)}% | 浮盈亏 **${pnlSign}¥${Math.abs(p.unrealizedPnlRmb).toLocaleString()} (${p.unrealizedPnlPct >= 0 ? '+' : ''}${p.unrealizedPnlPct.toFixed(2)}%)** | 建仓 ${p.entryDate}`
      );
      const dayColor = p.dailyReturnPct >= 0 ? '#b91c1c' : '#15803d';
      const pnlColor = p.unrealizedPnlRmb >= 0 ? '#b91c1c' : '#15803d';
      htmlRows.push(
        `<tr style="border-bottom:1px solid #e2e8f0;">` +
          `<td style="padding:6px 8px;font-size:12px;"><strong>${escapeHtmlText(p.code)}</strong> ${escapeHtmlText(p.name)} <span style="color:#64748b;">${escapeHtmlText(assetTag)}</span></td>` +
          `<td style="padding:6px 8px;font-size:12px;text-align:right;font-family:monospace;">${p.shares}股</td>` +
          `<td style="padding:6px 8px;font-size:12px;text-align:right;font-family:monospace;">¥${p.currentPrice.toFixed(3)} / ${p.avgCostPrice.toFixed(3)}</td>` +
          `<td style="padding:6px 8px;font-size:12px;text-align:right;font-family:monospace;">¥${p.marketValueRmb.toLocaleString()} (${p.weightPct.toFixed(1)}%)</td>` +
          `<td style="padding:6px 8px;font-size:12px;text-align:right;font-family:monospace;color:${dayColor};">${daySign}${p.dailyReturnPct.toFixed(2)}%</td>` +
          `<td style="padding:6px 8px;font-size:12px;text-align:right;font-family:monospace;color:${pnlColor};">${pnlSign}¥${Math.abs(p.unrealizedPnlRmb).toLocaleString()} (${p.unrealizedPnlPct >= 0 ? '+' : ''}${p.unrealizedPnlPct.toFixed(2)}%)</td>` +
        `</tr>`
      );
    }
    htmlBlocks.push(
      `<h3 style="margin:14px 0 6px 0;font-size:14px;color:#0f172a;">${escapeHtmlText(holdTitle)}</h3>` +
        `<table style="width:100%;border-collapse:collapse;margin:0 0 12px 0;border:1px solid #e2e8f0;">` +
        `<thead><tr style="background:#f8fafc;border-bottom:1px solid #cbd5e1;color:#475569;font-size:12px;">` +
        `<th style="padding:6px 8px;text-align:left;">标的</th>` +
        `<th style="padding:6px 8px;text-align:right;">持仓股数</th>` +
        `<th style="padding:6px 8px;text-align:right;">现价 / 成本</th>` +
        `<th style="padding:6px 8px;text-align:right;">市值 (占比)</th>` +
        `<th style="padding:6px 8px;text-align:right;">当日</th>` +
        `<th style="padding:6px 8px;text-align:right;">累计浮盈亏</th>` +
        `</tr></thead>` +
        `<tbody>${htmlRows.join('')}</tbody>` +
        `</table>`
    );
  }

  htmlBlocks.push(
    isDaily1600
      ? `<p style="margin:14px 0 0 0;padding-top:10px;border-top:1px solid #f1f5f9;font-size:12px;color:#94a3b8;">AV10 零前视量化风控系统 · GitHub 独立自动监控：周一至周五 09:30–11:30 / 13:00–15:05 (北京时间) 每5分钟检查，16:00 统一推送持仓与交易</p></div>`
      : `<p style="margin:14px 0 0 0;padding-top:10px;border-top:1px solid #f1f5f9;font-size:12px;color:#94a3b8;">ApexQuant 零前视量化风控系统 · GitHub 独立自动监控：周一至周五 09:25–11:35 / 12:55–15:35 (北京时间) 每5分钟检查，15:30 发送收盘总结</p></div>`
  );

  const markdown = lines.join('\n');
  const plainText = markdown.replace(/\*\*/g, '').replace(/^###\s+/gm, '');
  const html = htmlBlocks.join('\n');
  return { title, markdown, plainText, html };
}

