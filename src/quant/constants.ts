import { BacktestConfig, FactorKey } from './types';

export const FACTOR_LABELS: Record<FactorKey, string> = {
  mom_sharpe: '风险调整多周期动量 (60d/120d)',
  low_vol: '下行波动率控制 (60d)',
  flow_accel: '量价趋势加速 (R²)',
  quality_roe: '120日新高领导力',
  reversal_guard: '防短线暴涨追高保护',
};

export const FACTOR_KEYS: FactorKey[] = [
  'mom_sharpe',
  'low_vol',
  'flow_accel',
  'quality_roe',
  'reversal_guard',
];

export function getChinaTodayDate(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
  }).format(new Date());
}

const BASE_ENGINE_CONFIG: BacktestConfig = {
  startDate: '2015-05-04',
  endDate: getChinaTodayDate(),
  initialCapital: 10_000_000,
  topK: 2,
  targetVol: 0.45,
  momLookbackShort: 20,
  momLookbackLong: 120,
  crashThreshold: 0.83,
  atrStopMultiple: 4.6,
  ddCircuitBreaker: 0.12,
  useMlWeights: true,
  useStockAlphaOverlay: true,
  commissionRate: 0.0002,
  slippageRate: 0.0002,
  mlLearningEpoch: 1,
  useBearShieldEnhancement: true,
  useV3AlphaEnhancement: true,
  useV4StockAlpha: false,
  useV5CycleAlpha: false,
  useV8Alpha: false,
  useV9Alpha: false,
  useV10Alpha: false,
  execWindowMode: 'open_930',
  useChoppyConvergence: true,
  choppyAlertThreshold: 65,
  choppyConvergeCap: 0.50,
  useAntiDistressFilter: false,
};

export const STRATEGY_V8_CONFIG: BacktestConfig = {
  ...BASE_ENGINE_CONFIG,
  targetVol: 0.68,
  crashThreshold: 0.84,
  useV4StockAlpha: true,
  useV5CycleAlpha: true,
  useV8Alpha: true,
  useV9Alpha: false,
  useV10Alpha: false,
  execWindowMode: 'twap_935',
  useMinuteExec: true,
};

export const STRATEGY_V9_CONFIG: BacktestConfig = {
  ...STRATEGY_V8_CONFIG,
  initialCapital: 100_000,
  useV8Alpha: false,
  useV9Alpha: true,
  useV10Alpha: false,
  execWindowMode: 'twap_935',
  useMinuteExec: true,
};

export const STRATEGY_V10_CONFIG: BacktestConfig = {
  ...STRATEGY_V9_CONFIG,
  initialCapital: 100_000,
  useV8Alpha: false,
  useV9Alpha: false,
  useV10Alpha: true,
  execWindowMode: 'twap_935',
  useMinuteExec: true,
};

export const DEFAULT_BACKTEST_CONFIG: BacktestConfig = {
  ...STRATEGY_V10_CONFIG,
};
