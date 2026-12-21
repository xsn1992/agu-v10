export type AssetCategory = 'growth' | 'cyclical' | 'defensive_equity' | 'hedge';

export interface EtfUniverseItem {
  id: string;
  code: string;
  name: string;
  sector: string;
  category: AssetCategory;
  isHedge: boolean;
  isTZero: boolean;
  isCrossBorder: boolean;
  firstDate: string;
  lastDate: string;
  lastWeeklyAmountWan: number;
  lastDailyAmountWan: number;
  latestTargetWeight: number;
  trailing12wReturn: number;
  isEligibleNow: boolean;
}

export type FactorKey =
  | 'mom_sharpe'
  | 'low_vol'
  | 'flow_accel'
  | 'quality_roe'
  | 'reversal_guard';

export interface FactorWeights {
  mom_sharpe: number;
  low_vol: number;
  flow_accel: number;
  quality_roe: number;
  reversal_guard: number;
}

export interface BacktestConfig {
  startDate: string;
  endDate: string;
  initialCapital: number;
  topK: number; // number of equity ETFs held (2-5)
  targetVol: number; // annualized portfolio vol target
  momLookbackShort: number; // trading days (default 20)
  momLookbackLong: number; // trading days (default 120)
  crashThreshold: number; // ML crash prob threshold
  atrStopMultiple: number; // daily trailing stop ATR multiple
  ddCircuitBreaker: number; // max drawdown circuit breaker
  useMlWeights: boolean; // adaptive walk-forward Ridge vs static equal weights
  useStockAlphaOverlay: boolean; // T+0 intraday lock + asymmetric hysteresis + corr dedup
  commissionRate: number; // e.g. 0.0002
  slippageRate: number; // e.g. 0.0003
  mlLearningEpoch?: number; // incremental self-learning epoch counter
  useBearShieldEnhancement?: boolean; // bear/sideways all-weather shield & CTA overlay
  useV3AlphaEnhancement?: boolean; // internal regime-adaptive duration & choppy hysteresis core flag
  useV4StockAlpha?: boolean; // internal stock + ETF hybrid alpha engine capability
  useV5CycleAlpha?: boolean; // @deprecated internal cycle breadth engine capability flag
  useV8Alpha?: boolean; // v8.0 旗舰多引擎双子弹性突破 + 100日夏普胜出轮动 + T+0 CTA/黄金/债基停泊
  useV9Alpha?: boolean; // v9.0 10万起始资金 + ≤10只持仓集中高Alpha + 避开09:30与14:50-15:00实盘分钟线引擎
  useV10Alpha?: boolean; // v10.0 在V9基础上强化零前视与禁用开收盘竞价(09:30/14:50-15:00)核查审计的10万实盘Alpha旗舰版
  execWindowMode?: 'open_930' | 'twap_935'; // open continuous auction vs post-open TWAP 09:35-09:50 / 09:50-10:05
  useChoppyConvergence?: boolean; // enable auto position convergence when choppy alert triggers
  choppyAlertThreshold?: number; // 0-100 threshold triggering choppy market alert
  choppyConvergeCap?: number; // max equity exposure [0.2..0.85] during choppy convergence
  useAntiDistressFilter?: boolean; // causal anti-delisting quality guard (trailing 60d limit-downs <= 1, avg DD <= 90%, mild qfq price floor)
  useMinuteExec?: boolean; // replay real 5m/15m/30m sub-hour bars across full 2015-2026 (1,264 symbols / 1,925,821 trading days) for TWAP fills, limit locks & chronological SL/TP
}

export interface MarketEnvironmentSnapshot {
  choppyIndex: number; // 0-100 composite multi-factor choppy market index
  volumeDecay: number; // 0-100 volume shrinkage / divergence sub-index
  momDecay: number; // 0-100 momentum decay & Kaufman ER breakdown sub-index
  trendTangle: number; // 0-100 breadth neutrality & MA entanglement sub-index
  volatilityNoise: number; // 0-100 20d Choppiness Index noise sub-index
}

export interface EquityPoint {
  date: string;
  regimeLabel: string;
  strategyNav: number;
  csi300Nav: number;
  csi1000Nav: number;
  drawdown: number;
  csi300Drawdown: number;
  crashProb: number;
  equityExposure: number;
  hedgeExposure: number;
  eligibleEtfCount: number;
  activeWeights: Record<string, number>;
  factorWeights: FactorWeights;
  circuitBreakerActive: boolean;
  choppyIndex: number;
  choppyVolumeDecay: number;
  choppyMomDecay: number;
  choppyTrendTangle: number;
  choppyVolatilityNoise: number;
  choppyAlertActive: boolean;
  weeklyReturn: number; // period bar return (daily in daily engine)
  turnover: number;
  cost: number;
}

export interface RegimeStat {
  regime: string;
  period: string;
  strategyReturn: number;
  csi300Return: number;
  excessReturn: number;
  maxDrawdown: number;
  avgExposure: number;
  winRate: number;
}

export interface YearlyStat {
  year: string;
  strategyReturn: number;
  csi300Return: number;
  csi1000Return: number;
  maxDrawdown: number;
  sharpe: number;
}

export interface FactorDiagnostic {
  factor: FactorKey;
  label: string;
  meanIC: number;
  rankIC: number;
  icIR: number;
  halfLifeWeeks: number;
  currentWeight: number;
  quintileReturns: [number, number, number, number, number];
}

export interface AttributionSummary {
  totalReturn: number;
  benchmarkReturn: number;
  excessReturn: number;
  allocationEffect: number;
  selectionEffect: number;
  timingDefenseEffect: number;
  transactionCostDrag: number;
}

export interface CumulativeAttributionPoint {
  date: string;
  totalCumPct: number;
  sectorStyleCumPct: number;
  momentumCumPct: number;
  volControlCumPct: number;
}

export interface MlDimensionAttribution {
  sectorStyleSharePct: number;
  momentumFactorSharePct: number;
  volatilityControlSharePct: number;
  sectorStyleAnnualPct: number;
  momentumFactorAnnualPct: number;
  volatilityControlAnnualPct: number;
  styleBreakdown: {
    growthSharePct: number;
    cyclicalSharePct: number;
    defensiveSharePct: number;
  };
  momentumSubBreakdown: {
    riskAdjMomSharePct: number;
    flowAccelSharePct: number;
  };
  volSubBreakdown: {
    lowVolFactorSharePct: number;
    volTargetDefenseSharePct: number;
  };
  mlPredictedAlphaR2: number;
  directionalHitRate: number;
  cumulativeSeries: CumulativeAttributionPoint[];
}

export interface MlEvolutionSnapshot {
  date: string;
  momWeight: number;
  lowVolWeight: number;
  flowWeight: number;
  qualityWeight: number;
  reversalWeight: number;
  rollingOosIc: number;
  baselineOosIc: number;
  icDelta: number;
  nodeType: 'improved' | 'degraded' | 'neutral';
  nodeNote: string;
  metaMomentumShare: number;
  metaDefensiveShare: number;
}

export interface EpochIcPoint {
  epoch: number;
  label: string;
  meanOosIc: number;
  deltaIc: number;
  sharpe: number;
  cagrPct: number;
  maxDdPct: number;
  nodeType: 'improved' | 'degraded' | 'neutral';
  note: string;
}

export interface MlEvolutionState {
  epoch: number;
  learningRate: number;
  l2Lambda: number;
  oosIcBefore: number;
  oosIcAfter: number;
  sharpeUplift: number;
  crashClassifierWeights: {
    intercept: number;
    breadth: number;
    trend: number;
    vol: number;
    credit: number;
    flow: number;
  };
  metaSubModelWeights: {
    fastMomentum: number;
    balancedMultiFactor: number;
    lowVolDefensive: number;
  };
  evolutionTimeline: MlEvolutionSnapshot[];
  epochHistory: EpochIcPoint[];
  adaptationNotes: string[];
}

export interface TradeRecord {
  id: number;
  date: string;
  execTime: string; // HH:mm:ss (CST), e.g. 14:55:00 sell, 14:57:00 buy, or OHLC-calibrated intraday T+0 trigger
  execWindow: string; // e.g. '尾盘优先卖出', '收盘集合竞价', '盘中触价止损(OHLC估算)', '盘中冲高止盈(OHLC估算)'
  code: string;
  name: string;
  sector: string;
  assetType?: 'etf' | 'stock';
  isTZero: boolean;
  side: 'BUY' | 'ADD' | 'REDUCE' | 'SELL';
  shares: number;
  execPrice: number;
  amountRmb: number;
  feeRmb: number;
  stampDutyRmb?: number;
  prevWeightPct: number;
  targetWeightPct: number;
  entryDate: string | null;
  holdingWeeks: number | null;
  holdingDays: number | null;
  avgCostPrice: number | null;
  realizedPnlRmb: number | null;
  realizedPnlPct: number | null;
  reason: string;
}

export interface TradeLedgerSummary {
  totalTrades: number;
  buyCount: number;
  sellCount: number;
  closedCount: number;
  winTrades: number;
  lossTrades: number;
  tradeWinRate: number;
  payoffRatio: number;
  totalRealizedPnlRmb: number;
  totalFeesRmb: number;
  tZeroTradeCount: number;
  dynamicTpCount: number;
  dynamicSlCount: number;
}

export interface ExecutionOrder {
  code: string;
  name: string;
  sector: string;
  assetType?: 'etf' | 'stock';
  action: 'BUY' | 'SELL' | 'HOLD';
  execTime: string;
  execWindow: string;
  targetWeight: number;
  prevWeight: number;
  shares: number;
  refPrice: number;
  estimatedAmount: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  mlScore: number;
  reason: string;
}

export interface DailyReviewReport {
  date: string;
  marketRegime: string;
  crashProb: number;
  equityExposure: number;
  hedgeExposure: number;
  dailyNav: number;
  dailyReturnPct: number;
  ytdReturnPct: number;
  currentDrawdownPct: number;
  topContributors: Array<{ name: string; contributionPct: number }>;
  riskAlerts: string[];
  markdown: string;
}

export interface IntradayDrawdownPoint {
  time: string;
  strategyDrawdownPct: number;
  benchmarkDrawdownPct: number;
  strategyIntradayRetPct: number;
  benchmarkIntradayRetPct: number;
}

export interface TodayFactorContributionItem {
  key: FactorKey | 'hedge_t0';
  label: string;
  shortLabel: string;
  contributionPct: number;
  contributionBps: number;
  factorWeightPct: number;
}

export interface TodayOverviewSummary {
  date: string;
  prevDate: string;
  dataSourceLabel: string;
  dailyReturnPct: number;
  dailyReturnBps?: number;
  grossReturnPct?: number;
  closedTodayContributionPct?: number;
  dailyCostPct?: number;
  csi300DailyReturnPct: number;
  currentDrawdownPct: number;
  intradayMaxDrawdownPct: number;
  benchmarkDrawdownPct: number;
  equityExposurePct: number;
  hedgeExposurePct: number;
  cashExposurePct?: number;
  initialCapital?: number;
  strategyNav?: number;
  realLotPrincipalMode?: boolean;
  heldPositions: Array<{
    id: string;
    code: string;
    name: string;
    sector: string;
    assetType: 'stock' | 'etf';
    weightPct: number;
    closingWeightPct?: number;
    dailyReturnPct: number;
    contributionPct: number;
    contributionBps?: number;
    intradayT0Locked?: boolean;
    boughtTodayAtOpen?: boolean;
    isTZero: boolean;
    isHedge: boolean;
    shares: number;
    entryDate: string;
    holdingDays: number;
    avgCostPrice: number;
    currentPrice: number;
    marketValueRmb: number;
    unrealizedPnlRmb: number;
    unrealizedPnlPct: number;
  }>;
  intradayDrawdownSeries: IntradayDrawdownPoint[];
  factorContributions: TodayFactorContributionItem[];
}

export interface BacktestResult {
  config: BacktestConfig;
  dataSource: string;
  totalEtfCount: number;
  latestEligibleEtfCount: number;
  totalStockCount?: number;
  latestEligibleStockCount?: number;
  cagr: number;
  totalReturn: number;
  csi300Cagr: number;
  annualVol: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  maxDrawdown: number;
  csi300MaxDrawdown: number;
  winRate: number;
  profitFactor: number;
  avgTurnover: number;
  totalCostPct: number;
  series: EquityPoint[];
  yearlyStats: YearlyStat[];
  regimeStats: RegimeStat[];
  factorDiagnostics: FactorDiagnostic[];
  attribution: AttributionSummary;
  mlDimensionAttribution: MlDimensionAttribution;
  mlEvolution: MlEvolutionState;
  etfUniverse: EtfUniverseItem[];
  trades: TradeRecord[];
  tradeSummary: TradeLedgerSummary;
  latestOrders: ExecutionOrder[];
  dailyReview: DailyReviewReport;
  todayOverview: TodayOverviewSummary;
  latestFactorWeights: FactorWeights;
  latestCrashProb: number;
  latestEquityExposure: number;
  marketEnvSummary: {
    latestChoppyIndex: number;
    latestVolumeDecay: number;
    latestMomDecay: number;
    latestTrendTangle: number;
    latestVolatilityNoise: number;
    alertTriggered: boolean;
    alertThreshold: number;
    convergenceEnabled: boolean;
    convergeExposureCap: number;
    alertTriggerDays: number;
    alertTriggerPct: number;
    regimeLabel: string;
  };
  noLookaheadVerified: boolean;
  dataGeneratedAt?: string;
  dataSyncInfo?: {
    updated: boolean;
    latestDate: string;
    previousDate: string;
    addedDays: number;
    updatedEtfs: number;
    newEtfs: number;
    totalEtfs: number;
    checkedAt: string;
    elapsedMs: number;
    error?: string;
  };
}

export interface LiveQuoteTick {
  symbol: string; // e.g. 'sh000300', 'sh518880', 'sz300750'
  name: string;
  date: string; // YYYY-MM-DD from live quote feed
  time: string; // HH:MM:SS from live quote feed
  open: number;
  prevClose: number;
  price: number;
  high: number;
  low: number;
  amountWan: number;
}

export type PushChannelType = 'webhook' | 'dingtalk' | 'feishu' | 'email';

export interface PushChannelConfig {
  webhookEnabled: boolean;
  webhookUrl: string;
  dingtalkEnabled: boolean;
  dingtalkWebhook: string;
  dingtalkSecret: string;
  feishuEnabled: boolean;
  feishuWebhook: string;
  feishuSecret: string;
  emailEnabled: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  emailTo: string;
  autoRefreshInSession: boolean;
}

export interface PushDispatchRecord {
  id: string;
  timestamp: string;
  triggerSource: 'auto_live' | 'manual_test';
  channel: string;
  ok: boolean;
  summary: string;
}

export type StrategyPresetKey = 'v8' | 'v9' | 'v10';

export type MlVersionTrigger = 'baseline' | 'self_learn' | 'daily_run' | 'manual';

export interface MlFactorVersion {
  id: string;
  strategyKey: StrategyPresetKey;
  versionNum: number; // 0 = V0 初始基准, 1 = V1, 2 = V2 ...
  versionLabel: string; // 'V0 初始基准' | 'V1' | 'V2' ...
  epoch: number;
  useMlWeights: boolean;
  useAntiDistressFilter: boolean;
  createdAt: string;
  marketDate: string;
  trigger: MlVersionTrigger;
  cagrPct: number;
  maxDdPct: number; // positive magnitude e.g. 11.77 represents -11.77%
  sharpe: number;
  calmar: number;
  y2026Pct: number;
  oosIcAfter: number;
  factorWeights: FactorWeights;
  note: string;
}

export interface MlVersionDelta {
  cagrDiffPct: number; // current - ref (>0 better)
  ddDiffPct: number; // current.maxDdPct - ref.maxDdPct (>0 worse drawdown!)
  sharpeDiff: number;
  y2026DiffPct: number;
  icDiff: number;
  isDegraded: boolean;
}

export interface FullMarketScreenOptions {
  minAmtWan: number;
  minPrice: number;
  maxLd60: number;
  maxDdCap: number;
  maxChangePct: number;
  requirePositivePe: boolean;
  topK: number;
}

export interface FullMarketScreenFunnel {
  totalScanned: number;
  excludedNonHsA: number;
  excludedStOrDelist: number;
  excludedSuspended: number;
  excludedLowPrice: number;
  excludedIlliquid: number;
  excludedChaseUp: number;
  excludedNegativePe: number;
  passedSnapshotCount: number;
  klineAttemptedCount: number;
  klineScoredCount: number;
  excludedAntiDistressKline: number;
}

export interface FullMarketScreenedStock {
  symbol: string; // e.g. sz002345
  code: string; // e.g. 002345
  name: string;
  board: 'MAIN' | 'CHINEXT' | 'STAR';
  lastDate: string;
  price: number;
  changePct: number;
  todayAmtWan: number;
  amt20Wan: number;
  peTtm: number | null;
  pb: number | null;
  mktCapYi: number | null;
  avgDdPct: number; // avg(hi60/c-1, hi90/c-1, hi120/c-1) * 100
  lowerWick20Pct: number; // sum 20d lower-wick ratio * 100
  ret20Pct: number;
  ret5Pct: number;
  annVol60Pct: number;
  limitDown60: number;
  aboveMa60: boolean;
  smScore: number;
  nhScore: number | null;
  rbScore?: number | null;
  antiDistressPass: boolean;
  inLocal462: boolean;
  discoveryTag: '全市场新发现' | '本地462池内';
}

export interface FullMarketScreenReport {
  scannedAt: string;
  snapshotCached: boolean;
  elapsedMs: number;
  dataSource: string;
  options: FullMarketScreenOptions;
  funnel: FullMarketScreenFunnel;
  smTop: FullMarketScreenedStock[];
  nhTop: FullMarketScreenedStock[];
  newDiscoveryCountSm: number;
  newDiscoveryCountNh: number;
}

export interface LiveTwapOrderRow {
  rank: number;
  code: string;
  symbol: string;
  brokerCode: string; // e.g. 002005.SZ / 600519.SH
  name: string;
  board: 'MAIN' | 'CHINEXT' | 'STAR';
  sleeve: 'SM' | 'NH';
  sleeveRole: string;
  discoveryTag: '全市场新发现' | '本地462池内';
  refClose: number;
  maxChasePrice: number; // refClose * 1.025 anti-gap chase ceiling
  limitUpRef: number; // +10% main / +20% ChiNext/STAR
  targetWeightPct: number; // % of total portfolio capital
  estShares: number; // rounded down to 100-share lots
  slice1Shares: number; // TWAP 09:50-09:57
  slice2Shares: number; // TWAP 09:57-10:05
  estAmountRmb: number;
  estFeeRmb: number; // commission + slippage estimate
  score: number;
  annVol60Pct: number;
  amt20Wan: number;
  execWindow: string;
  note: string;
}

export interface LiveHistoryHeldPosition {
  id: string;
  code: string;
  name: string;
  sector: string;
  assetType: 'stock' | 'etf';
  shares: number;
  weightPct: number;
  currentPrice: number;
  avgCostPrice: number;
  marketValueRmb: number;
  dailyReturnPct: number;
  unrealizedPnlRmb: number;
  unrealizedPnlPct: number;
  entryDate: string;
  holdingDays: number;
}

export interface LiveRecordedTrade {
  tradeKey: string;
  recordedAt: string;
  date: string;
  execTime: string;
  execWindow: string;
  code: string;
  name: string;
  sector: string;
  assetType: 'stock' | 'etf';
  side: TradeRecord['side'];
  shares: number;
  execPrice: number;
  amountRmb: number;
  feeRmb: number;
  prevWeightPct: number;
  targetWeightPct: number;
  avgCostPrice: number;
  realizedPnlRmb: number | null;
  realizedPnlPct: number | null;
  holdingDays: number | null;
  reason: string;
}

export interface LiveDailySnapshot {
  date: string;
  nav: number;
  equityRmb: number;
  csi300Nav: number;
  dailyReturnPct: number;
  csi300DailyReturnPct: number;
  cumReturnPct: number;
  maxDrawdownPct: number;
  holdingsCount: number;
  cashRmb: number;
  equityExposurePct: number;
  tradesCount: number;
  executedTradesSummary: string;
  heldPositions?: LiveHistoryHeldPosition[];
}

export interface LiveRunAuditEntry {
  runId: string;
  runAtCst: string;
  marketDate: string;
  clockText: string;
  source: 'github_actions' | 'server_live' | 'manual_test';
  status: 'pushed_trade' | 'pushed_summary' | 'pushed_order' | 'checked_hold' | 'error';
  quotesUpdated: boolean;
  tradesDetected: number;
  pushedTrades: number;
  pushedOrders: number;
  dailySummarySent: boolean;
  note: string;
}

export interface V9LiveHistoryArchive {
  strategyVersion: 'v9' | 'v10';
  strategyLabel: string;
  initialCapital: number;
  updatedAt: string;
  lastSummarySentDate?: string;
  dispatchedKeys?: string[];
  trades: LiveRecordedTrade[];
  dailySnapshots: LiveDailySnapshot[];
  runLogs: LiveRunAuditEntry[];
}

