import {
  BacktestConfig,
  ExecutionOrder,
  TodayOverviewSummary,
  TradeRecord,
} from './types';

export type TodayHeldPosition = TodayOverviewSummary['heldPositions'][number];

export function shouldDefaultFixedPrincipal(
  config?: Partial<BacktestConfig> | null
): boolean {
  if (!config) return false;
  return Boolean(
    config.useV10Alpha ||
      config.useV9Alpha ||
      (typeof config.initialCapital === 'number' &&
        config.initialCapital > 0 &&
        config.initialCapital <= 200_000)
  );
}

function allocateLotsWithinBudget(
  items: Array<{ weightFrac: number; price: number }>,
  principalRmb: number
): number[] {
  const safePrincipal = Math.max(10_000, principalRmb);
  const lots = new Array<number>(items.length).fill(0);
  const exactLots = new Array<number>(items.length).fill(0);
  let usedCash = 0;

  for (let i = 0; i < items.length; i++) {
    const { weightFrac, price } = items[i];
    if (!(weightFrac > 0.002) || !(price > 0)) continue;
    const rawLots = (safePrincipal * weightFrac) / (price * 100);
    exactLots[i] = rawLots;
    const baseLots = Math.floor(rawLots);
    if (baseLots > 0 && usedCash + baseLots * 100 * price <= safePrincipal * 1.0001) {
      lots[i] = baseLots;
      usedCash += baseLots * 100 * price;
    }
  }

  // Second pass: greedily top up fractional lots (e.g., 0.5–0.9 lots on 100k budget) while respecting total principal
  const order = items
    .map((_, i) => i)
    .filter((i) => items[i].weightFrac > 0.002 && items[i].price > 0)
    .sort((a, b) => exactLots[b] - lots[b] - (exactLots[a] - lots[a]));

  for (const i of order) {
    const lotCost = items[i].price * 100;
    const frac = exactLots[i] - lots[i];
    const minFrac = lots[i] === 0 ? 0.35 : 0.5;
    if (frac >= minFrac && usedCash + lotCost <= safePrincipal * 1.0001) {
      lots[i] += 1;
      usedCash += lotCost;
    }
  }

  return lots;
}

export function scaleHeldPositionsForPrincipal(
  heldPositions: TodayHeldPosition[],
  principalRmb: number
): {
  positions: TodayHeldPosition[];
  totalMarketValueRmb: number;
  residualCashRmb: number;
  cashExposurePct: number;
  totalUnrealizedPnlRmb: number;
  totalUnrealizedPnlPct: number;
} {
  const safePrincipal = Math.max(10_000, principalRmb);
  const lots = allocateLotsWithinBudget(
    heldPositions.map((p) => ({
      weightFrac: Math.max(0, (p.closingWeightPct ?? p.weightPct) / 100),
      price: p.currentPrice > 0 ? p.currentPrice : p.avgCostPrice,
    })),
    safePrincipal
  );

  let totalMv = 0;
  let totalUnrealized = 0;
  let totalCostBase = 0;

  const positions: TodayHeldPosition[] = [];
  for (let idx = 0; idx < heldPositions.length; idx++) {
    const pos = heldPositions[idx];
    const shares = lots[idx] * 100;
    if (shares < 100) continue;
    const curPx = pos.currentPrice > 0 ? pos.currentPrice : pos.avgCostPrice;
    const marketValueRmb = curPx > 0 ? Math.round(shares * curPx) : 0;
    const unrealizedPnlRmb =
      pos.avgCostPrice > 0 && curPx > 0
        ? Math.round((curPx - pos.avgCostPrice) * shares)
        : 0;
    const costBase = Math.max(0, shares * pos.avgCostPrice);
    totalMv += marketValueRmb;
    totalUnrealized += unrealizedPnlRmb;
    totalCostBase += costBase;

    positions.push({
      ...pos,
      shares,
      marketValueRmb,
      unrealizedPnlRmb,
    });
  }

  const residualCashRmb = Math.max(0, Math.round(safePrincipal - totalMv));
  const cashExposurePct = Number(
    ((residualCashRmb / safePrincipal) * 100).toFixed(2)
  );
  const totalUnrealizedPnlPct =
    totalCostBase > 0
      ? Number(((totalUnrealized / totalCostBase) * 100).toFixed(2))
      : 0;

  return {
    positions,
    totalMarketValueRmb: totalMv,
    residualCashRmb,
    cashExposurePct,
    totalUnrealizedPnlRmb: totalUnrealized,
    totalUnrealizedPnlPct,
  };
}

export function scaleRealLotHoldingsToCompounded(
  heldPositions: TodayHeldPosition[],
  strategyNav: number,
  initialCapitalRmb = 100_000
): {
  positions: TodayHeldPosition[];
  totalMarketValueRmb: number;
  residualCashRmb: number;
  cashExposurePct: number;
  totalUnrealizedPnlRmb: number;
  totalUnrealizedPnlPct: number;
} {
  const nav = Math.max(0.01, strategyNav);
  const totalEquity = Math.max(10_000, initialCapitalRmb) * nav;
  let totalMv = 0;
  let totalUnrealized = 0;
  let totalCostBase = 0;
  const positions: TodayHeldPosition[] = [];

  for (const pos of heldPositions) {
    if (pos.shares < 100) continue;
    const shares = Math.max(100, Math.round((pos.shares * nav) / 100) * 100);
    const curPx = pos.currentPrice > 0 ? pos.currentPrice : pos.avgCostPrice;
    const marketValueRmb = curPx > 0 ? Math.round(shares * curPx) : 0;
    const unrealizedPnlRmb =
      pos.avgCostPrice > 0 && curPx > 0
        ? Math.round((curPx - pos.avgCostPrice) * shares)
        : 0;
    const costBase = Math.max(0, shares * pos.avgCostPrice);
    totalMv += marketValueRmb;
    totalUnrealized += unrealizedPnlRmb;
    totalCostBase += costBase;
    positions.push({
      ...pos,
      shares,
      marketValueRmb,
      unrealizedPnlRmb,
    });
  }

  const residualCashRmb = Math.max(0, Math.round(totalEquity - totalMv));
  const cashExposurePct = Number(
    ((residualCashRmb / Math.max(1, totalEquity)) * 100).toFixed(2)
  );
  const totalUnrealizedPnlPct =
    totalCostBase > 0
      ? Number(((totalUnrealized / totalCostBase) * 100).toFixed(2))
      : 0;

  return {
    positions,
    totalMarketValueRmb: totalMv,
    residualCashRmb,
    cashExposurePct,
    totalUnrealizedPnlRmb: totalUnrealized,
    totalUnrealizedPnlPct,
  };
}

export function scaleOrdersForPrincipal(
  orders: ExecutionOrder[],
  principalRmb: number
): ExecutionOrder[] {
  const safePrincipal = Math.max(10_000, principalRmb);
  const lots = allocateLotsWithinBudget(
    orders.map((o) => ({
      weightFrac:
        o.action === 'SELL' && o.targetWeight <= 0.5
          ? 0
          : Math.max(0, o.targetWeight / 100),
      price: Math.max(0.01, o.refPrice),
    })),
    safePrincipal
  );

  const out: ExecutionOrder[] = [];
  for (let idx = 0; idx < orders.length; idx++) {
    const o = orders[idx];
    let shares = lots[idx] * 100;
    if (o.action === 'SELL' && o.targetWeight <= 0.5) {
      const px = Math.max(0.01, o.refPrice);
      const sellLots = Math.round((safePrincipal * Math.max(0, o.prevWeight / 100)) / (px * 100));
      shares = sellLots * 100;
    }
    if (shares < 100) continue;
    out.push({
      ...o,
      shares,
      estimatedAmount: Math.round(shares * o.refPrice),
    });
  }
  return out;
}

export function scaleTradeRecordForPrincipal(
  trade: TradeRecord,
  principalRmb: number
): TradeRecord {
  const safePrincipal = Math.max(10_000, principalRmb);
  const lotPx = Math.max(0.01, trade.execPrice);
  const deltaFrac = Math.abs(trade.targetWeightPct - trade.prevWeightPct) / 100;
  const isIntradayTpLock =
    trade.execWindow.includes('盘中冲高止盈') && deltaFrac < 0.0005;

  const targetRmb = isIntradayTpLock
    ? safePrincipal * Math.max(0.01, (trade.targetWeightPct / 100) * 0.25)
    : safePrincipal * Math.max(0.01, deltaFrac);

  let lots = Math.round(targetRmb / (lotPx * 100));
  if (lots * 100 * lotPx > safePrincipal * 1.02) {
    lots = Math.floor(safePrincipal / (lotPx * 100));
  }
  const scaledShares = Math.max(100, lots * 100);
  const scaledAmount = Math.round(scaledShares * lotPx);
  const scaleRatio =
    trade.amountRmb > 0 ? scaledAmount / trade.amountRmb : 1;

  const feeRmb =
    trade.feeRmb > 0 ? Math.max(1, Math.round(trade.feeRmb * scaleRatio)) : 0;
  const stampDutyRmb =
    trade.stampDutyRmb !== undefined
      ? Math.round(trade.stampDutyRmb * scaleRatio)
      : undefined;
  const realizedPnlRmb =
    trade.realizedPnlRmb !== null
      ? Math.round(trade.realizedPnlRmb * scaleRatio)
      : null;

  return {
    ...trade,
    shares: scaledShares,
    amountRmb: scaledAmount,
    feeRmb,
    ...(stampDutyRmb !== undefined ? { stampDutyRmb } : {}),
    realizedPnlRmb,
  };
}

export function buildScaledHoldingPnlMap(
  heldPositions: TodayHeldPosition[],
  principalRmb: number
): Record<string, { unrealizedPnlRmb: number; unrealizedPnlPct: number }> {
  const { positions } = scaleHeldPositionsForPrincipal(
    heldPositions,
    principalRmb
  );
  const out: Record<
    string,
    { unrealizedPnlRmb: number; unrealizedPnlPct: number }
  > = {};
  for (const pos of positions) {
    out[pos.code] = {
      unrealizedPnlRmb: pos.unrealizedPnlRmb,
      unrealizedPnlPct: pos.unrealizedPnlPct,
    };
  }
  return out;
}

export function scaleRealLotOrdersToCompounded(
  orders: ExecutionOrder[],
  strategyNav: number
): ExecutionOrder[] {
  const nav = Math.max(0.01, strategyNav);
  const out: ExecutionOrder[] = [];
  for (const o of orders) {
    if (o.shares < 100) continue;
    const shares = Math.max(100, Math.round((o.shares * nav) / 100) * 100);
    out.push({
      ...o,
      shares,
      estimatedAmount: Math.round(shares * o.refPrice),
    });
  }
  return out;
}

export function scaleRealLotTradeToCompounded(
  trade: TradeRecord,
  strategyNavAtDate: number
): TradeRecord {
  const nav = Math.max(0.01, strategyNavAtDate);
  const shares = Math.max(100, Math.round((trade.shares * nav) / 100) * 100);
  const ratio = trade.shares > 0 ? shares / trade.shares : nav;
  const amountRmb = Math.round(shares * trade.execPrice);
  const feeRmb =
    trade.feeRmb > 0 ? Math.max(1, Math.round(trade.feeRmb * ratio)) : 0;
  const stampDutyRmb =
    trade.stampDutyRmb !== undefined
      ? Math.round(trade.stampDutyRmb * ratio)
      : undefined;
  const realizedPnlRmb =
    trade.realizedPnlRmb !== null
      ? Math.round(trade.realizedPnlRmb * ratio)
      : null;

  return {
    ...trade,
    shares,
    amountRmb,
    feeRmb,
    ...(stampDutyRmb !== undefined ? { stampDutyRmb } : {}),
    realizedPnlRmb,
  };
}

