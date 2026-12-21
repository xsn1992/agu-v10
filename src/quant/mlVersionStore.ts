import {
  BacktestConfig,
  BacktestResult,
  FactorWeights,
  MlFactorVersion,
  MlVersionDelta,
  MlVersionTrigger,
  StrategyPresetKey,
} from './types';

export const ML_VERSION_STORAGE_KEY = 'apexquant_ml_factor_versions_v1';
const MAX_VERSIONS_PER_STRATEGY = 30;

export interface MlVersionStoreState {
  byStrategy: Record<StrategyPresetKey, MlFactorVersion[]>;
  activeIdByStrategy: Record<StrategyPresetKey, string | null>;
}

export function resolveStrategyPresetKey(
  cfg?: Partial<BacktestConfig> | null
): StrategyPresetKey {
  if (!cfg) return 'v10';
  const hasCore = Boolean(cfg.useV4StockAlpha && cfg.useV3AlphaEnhancement);
  if (cfg.useV10Alpha && hasCore) return 'v10';
  if (cfg.useV9Alpha && hasCore) return 'v9';
  if (cfg.useV8Alpha && hasCore) return 'v8';
  // Fall back to preset flags when partial config only specifies top flag
  if (cfg.useV10Alpha) return 'v10';
  if (cfg.useV9Alpha) return 'v9';
  if (cfg.useV8Alpha) return 'v8';
  return 'v10';
}

export function resolveStrategyDisplayName(key: StrategyPresetKey): string {
  if (key === 'v10') return 'v10.0 零前视10万实盘Alpha';
  if (key === 'v9') return 'v9.0 10万专注实盘Alpha';
  return 'v8.0 旗舰多引擎Alpha';
}

export function createEmptyMlVersionStore(): MlVersionStoreState {
  return {
    byStrategy: { v8: [], v9: [], v10: [] },
    activeIdByStrategy: { v8: null, v9: null, v10: null },
  };
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function round4(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(4));
}

function cloneWeights(w: FactorWeights): FactorWeights {
  return {
    mom_sharpe: round4(w.mom_sharpe),
    low_vol: round4(w.low_vol),
    flow_accel: round4(w.flow_accel),
    quality_roe: round4(w.quality_roe),
    reversal_guard: round4(w.reversal_guard),
  };
}

function formatTimestamp(nowIso?: string): string {
  if (nowIso) return nowIso;
  const d = new Date();
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(d);
  return parts;
}

export function extractMetricsFromResult(res: BacktestResult) {
  const y26 = res.yearlyStats.find((y) => y.year === '2026');
  return {
    cagrPct: round2(res.cagr * 100),
    maxDdPct: round2(Math.abs(res.maxDrawdown) * 100),
    sharpe: round2(res.sharpe),
    calmar: round2(res.calmar),
    y2026Pct: round2((y26?.strategyReturn ?? 0) * 100),
    oosIcAfter: round4(res.mlEvolution?.oosIcAfter ?? 0),
    factorWeights: cloneWeights(res.latestFactorWeights),
    marketDate: res.dailyReview?.date ?? res.config.endDate,
  };
}

function buildVersionEntry(params: {
  strategyKey: StrategyPresetKey;
  versionNum: number;
  res: BacktestResult;
  cfg: Partial<BacktestConfig>;
  trigger: MlVersionTrigger;
  note?: string;
  nowIso?: string;
}): MlFactorVersion {
  const { strategyKey, versionNum, res, cfg, trigger, note, nowIso } = params;
  const m = extractMetricsFromResult(res);
  const epoch = Math.max(1, Math.round(res.config?.mlLearningEpoch ?? cfg.mlLearningEpoch ?? 1));
  const useMlWeights = Boolean(res.config?.useMlWeights ?? cfg.useMlWeights ?? true);
  const useAntiDistressFilter = Boolean(
    res.config?.useAntiDistressFilter ?? cfg.useAntiDistressFilter ?? false
  );
  const versionLabel = versionNum === 0 ? 'V0 初始基准' : `V${versionNum}`;
  const defaultNote =
    versionNum === 0
      ? `初始出厂基准（Epoch ${epoch}）`
      : trigger === 'self_learn'
        ? `增量自学习至 Epoch ${epoch}`
        : trigger === 'daily_run'
          ? `每日收盘闭环自学习（Epoch ${epoch}）`
          : `手动保存参数快照（Epoch ${epoch}）`;

  return {
    id: `${strategyKey}-v${versionNum}-${epoch}-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 6)}`,
    strategyKey,
    versionNum,
    versionLabel,
    epoch,
    useMlWeights,
    useAntiDistressFilter,
    createdAt: formatTimestamp(nowIso),
    marketDate: m.marketDate,
    trigger,
    cagrPct: m.cagrPct,
    maxDdPct: m.maxDdPct,
    sharpe: m.sharpe,
    calmar: m.calmar,
    y2026Pct: m.y2026Pct,
    oosIcAfter: m.oosIcAfter,
    factorWeights: m.factorWeights,
    note: note?.trim() ? note.trim() : defaultNote,
  };
}

/**
 * Ensures V0 baseline exists for the active strategy and syncs active snapshot ID
 * when a matching (epoch, useMlWeights, useAntiDistressFilter) version is loaded.
 */
export function ensureBaselineVersion(
  state: MlVersionStoreState,
  res: BacktestResult,
  cfg?: Partial<BacktestConfig>,
  nowIso?: string
): MlVersionStoreState {
  const effCfg = cfg ?? res.config;
  const key = resolveStrategyPresetKey(res.config ?? effCfg);
  const list = state.byStrategy[key] ?? [];
  const epoch = Math.max(1, Math.round(res.config?.mlLearningEpoch ?? effCfg?.mlLearningEpoch ?? 1));
  const useMlWeights = Boolean(res.config?.useMlWeights ?? effCfg?.useMlWeights ?? true);
  const useAntiDistressFilter = Boolean(
    res.config?.useAntiDistressFilter ?? effCfg?.useAntiDistressFilter ?? false
  );

  if (list.length === 0) {
    const v0 = buildVersionEntry({
      strategyKey: key,
      versionNum: 0,
      res,
      cfg: effCfg,
      trigger: 'baseline',
      note:
        epoch === 1 && useMlWeights && !useAntiDistressFilter
          ? '初始出厂基准（Epoch 1 · ML自适应）'
          : `首次记录基准（Epoch ${epoch}）`,
      nowIso,
    });
    return {
      byStrategy: { ...state.byStrategy, [key]: [v0] },
      activeIdByStrategy: { ...state.activeIdByStrategy, [key]: v0.id },
    };
  }

  const sameTuple = (v: MlFactorVersion) =>
    v.epoch === epoch &&
    v.useMlWeights === useMlWeights &&
    v.useAntiDistressFilter === useAntiDistressFilter;

  const curActive = list.find((v) => v.id === state.activeIdByStrategy[key]) ?? null;
  if (curActive && sameTuple(curActive)) {
    return state;
  }

  // Look for latest saved version matching the exact parameter tuple
  for (let i = list.length - 1; i >= 0; i--) {
    const v = list[i];
    if (sameTuple(v)) {
      return {
        ...state,
        activeIdByStrategy: { ...state.activeIdByStrategy, [key]: v.id },
      };
    }
  }

  return state;
}

/**
 * Appends a new version snapshot (V1, V2, V3...) for the strategy and activates it.
 * Keeps V0 pinned forever and trims oldest non-V0 entries beyond MAX_VERSIONS_PER_STRATEGY.
 */
export function appendLearningVersion(
  state: MlVersionStoreState,
  res: BacktestResult,
  cfg: Partial<BacktestConfig>,
  trigger: MlVersionTrigger,
  note?: string,
  nowIso?: string
): { state: MlVersionStoreState; created: MlFactorVersion } {
  const key = resolveStrategyPresetKey(res.config ?? cfg);
  const existing = state.byStrategy[key] ?? [];
  const nextNum =
    existing.length === 0
      ? 0
      : Math.max(...existing.map((v) => v.versionNum)) + 1;

  const created = buildVersionEntry({
    strategyKey: key,
    versionNum: nextNum,
    res,
    cfg,
    trigger: nextNum === 0 ? 'baseline' : trigger,
    note,
    nowIso,
  });

  let nextList = [...existing, created];
  if (nextList.length > MAX_VERSIONS_PER_STRATEGY) {
    const v0 = nextList.find((v) => v.versionNum === 0);
    const others = nextList
      .filter((v) => v.versionNum !== 0)
      .slice(-(MAX_VERSIONS_PER_STRATEGY - (v0 ? 1 : 0)));
    nextList = v0 ? [v0, ...others] : others;
  }

  return {
    state: {
      byStrategy: { ...state.byStrategy, [key]: nextList },
      activeIdByStrategy: { ...state.activeIdByStrategy, [key]: created.id },
    },
    created,
  };
}

export function setActiveVersion(
  state: MlVersionStoreState,
  strategyKey: StrategyPresetKey,
  versionId: string
): MlVersionStoreState {
  const list = state.byStrategy[strategyKey] ?? [];
  if (!list.some((v) => v.id === versionId)) return state;
  return {
    ...state,
    activeIdByStrategy: { ...state.activeIdByStrategy, [strategyKey]: versionId },
  };
}

/**
 * Deletes a non-active, non-baseline (versionNum > 0) snapshot.
 */
export function deleteVersionSnapshot(
  state: MlVersionStoreState,
  strategyKey: StrategyPresetKey,
  versionId: string
): MlVersionStoreState {
  const list = state.byStrategy[strategyKey] ?? [];
  const target = list.find((v) => v.id === versionId);
  if (!target) return state;
  if (target.versionNum === 0) return state;
  if (state.activeIdByStrategy[strategyKey] === versionId) return state;
  return {
    ...state,
    byStrategy: {
      ...state.byStrategy,
      [strategyKey]: list.filter((v) => v.id !== versionId),
    },
  };
}

/**
 * Computes performance delta of `current` relative to `ref`.
 * Positive `ddDiffPct` means drawdown worsened (deeper max drawdown).
 * Degraded if CAGR fell more than 0.15pp OR MaxDD worsened more than 0.15pp.
 */
export function computeVersionDelta(
  current: MlFactorVersion,
  ref: MlFactorVersion | null
): MlVersionDelta {
  if (!ref || ref.id === current.id) {
    return {
      cagrDiffPct: 0,
      ddDiffPct: 0,
      sharpeDiff: 0,
      y2026DiffPct: 0,
      icDiff: 0,
      isDegraded: false,
    };
  }
  const cagrDiffPct = round2(current.cagrPct - ref.cagrPct);
  const ddDiffPct = round2(current.maxDdPct - ref.maxDdPct);
  const sharpeDiff = round2(current.sharpe - ref.sharpe);
  const y2026DiffPct = round2(current.y2026Pct - ref.y2026Pct);
  const icDiff = round4(current.oosIcAfter - ref.oosIcAfter);
  const isDegraded = cagrDiffPct < -0.15 || ddDiffPct > 0.15;
  return {
    cagrDiffPct,
    ddDiffPct,
    sharpeDiff,
    y2026DiffPct,
    icDiff,
    isDegraded,
  };
}

export function getRollbackTargets(
  state: MlVersionStoreState,
  strategyKey: StrategyPresetKey
): {
  baseline: MlFactorVersion | null;
  previous: MlFactorVersion | null;
  bestByCagr: MlFactorVersion | null;
  active: MlFactorVersion | null;
} {
  const list = state.byStrategy[strategyKey] ?? [];
  if (list.length === 0) {
    return { baseline: null, previous: null, bestByCagr: null, active: null };
  }
  const baseline = list.find((v) => v.versionNum === 0) ?? list[0];
  const activeId = state.activeIdByStrategy[strategyKey];
  const activeIdx = list.findIndex((v) => v.id === activeId);
  const active = activeIdx >= 0 ? list[activeIdx] : list[list.length - 1];
  const previous = activeIdx > 0 ? list[activeIdx - 1] : null;
  const bestByCagr = list.reduce((best, cur) =>
    cur.cagrPct > best.cagrPct + 0.01 ||
    (Math.abs(cur.cagrPct - best.cagrPct) <= 0.01 && cur.maxDdPct < best.maxDdPct)
      ? cur
      : best
  );
  return { baseline, previous, bestByCagr, active };
}

export function isValidMlVersionState(raw: unknown): raw is MlVersionStoreState {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (!obj.byStrategy || typeof obj.byStrategy !== 'object') return false;
  if (!obj.activeIdByStrategy || typeof obj.activeIdByStrategy !== 'object') return false;
  const by = obj.byStrategy as Record<string, unknown>;
  return Array.isArray(by.v8) || Array.isArray(by.v9) || Array.isArray(by.v10);
}

export function loadMlVersionState(): MlVersionStoreState {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return createEmptyMlVersionStore();
    }
    const text = window.localStorage.getItem(ML_VERSION_STORAGE_KEY);
    if (!text) return createEmptyMlVersionStore();
    const parsed = JSON.parse(text);
    if (!isValidMlVersionState(parsed)) return createEmptyMlVersionStore();
    return {
      byStrategy: {
        v8: parsed.byStrategy.v8 ?? [],
        v9: parsed.byStrategy.v9 ?? [],
        v10: parsed.byStrategy.v10 ?? [],
      },
      activeIdByStrategy: {
        v8: parsed.activeIdByStrategy.v8 ?? null,
        v9: parsed.activeIdByStrategy.v9 ?? null,
        v10: parsed.activeIdByStrategy.v10 ?? null,
      },
    };
  } catch {
    return createEmptyMlVersionStore();
  }
}

export function saveMlVersionState(state: MlVersionStoreState): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(ML_VERSION_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors cleanly
  }
}
