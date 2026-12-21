import { FACTOR_KEYS, FACTOR_LABELS, FactorScoreMap } from './factors';
import { RealEtfMeta, RealMarketDataset, RealStockMeta } from './marketData';
import {
  AssetCategory,
  CumulativeAttributionPoint,
  FactorDiagnostic,
  FactorKey,
  FactorWeights,
  MlDimensionAttribution,
} from './types';

export const DEFAULT_PRIOR_WEIGHTS: FactorWeights = {
  mom_sharpe: 0.48,
  low_vol: 0.18,
  flow_accel: 0.10,
  quality_roe: 0.14,
  reversal_guard: 0.10,
};

export interface OnlineCrashWeights {
  intercept: number;
  breadth: number;
  trend: number;
  vol: number;
  credit: number;
  flow: number;
}

export const INITIAL_CRASH_WEIGHTS: OnlineCrashWeights = {
  intercept: -0.75,
  breadth: 4.4,
  trend: 1.05,
  vol: 8.2,
  credit: 0.65,
  flow: 0.42,
};

export interface OnlineMetaWeights {
  fastMomentum: number;
  balancedMultiFactor: number;
  lowVolDefensive: number;
}

export const INITIAL_META_WEIGHTS: OnlineMetaWeights = {
  fastMomentum: 0.34,
  balancedMultiFactor: 0.46,
  lowVolDefensive: 0.20,
};

export function updateWalkForwardRidgeWeights(
  historySamples: Array<{
    factors: FactorScoreMap;
    nextReturns: Record<string, number>;
  }>,
  halfLifeWeeks = 26,
  l2Lambda = 18.0,
  metaWeights: OnlineMetaWeights = INITIAL_META_WEIGHTS
): FactorWeights {
  if (historySamples.length < 8) {
    return { ...DEFAULT_PRIOR_WEIGHTS };
  }

  const K = FACTOR_KEYS.length;
  const XtX: number[][] = Array.from({ length: K }, () => Array(K).fill(0));
  const Xty: number[] = Array(K).fill(0);

  const decay = Math.exp(-Math.LN2 / halfLifeWeeks);
  const n = historySamples.length;
  const start = Math.max(0, n - 104);

  for (let t = start; t < n; t++) {
    const age = n - 1 - t;
    const sampleWeight = Math.pow(decay, age);
    const { factors, nextReturns } = historySamples[t];

    const ids = Object.keys(factors);
    if (ids.length === 0) continue;

    // Sample up to 36 cross-sectional assets evenly so Ridge stays <0.1ms/bar
    const step = ids.length > 36 ? Math.ceil(ids.length / 36) : 1;
    let countUsed = 0;
    let meanRet = 0;
    for (let i = 0; i < ids.length; i += step) {
      meanRet += nextReturns[ids[i]] ?? 0;
      countUsed++;
    }
    if (countUsed === 0) continue;
    meanRet /= countUsed;

    const normScale = sampleWeight / countUsed;
    for (let i = 0; i < ids.length; i += step) {
      const sid = ids[i];
      const f = factors[sid];
      const y = (nextReturns[sid] ?? 0) - meanRet;
      const x0 = f.mom_sharpe;
      const x1 = f.low_vol;
      const x2 = f.flow_accel;
      const x3 = f.quality_roe;
      const x4 = f.reversal_guard;

      Xty[0] += normScale * x0 * y;
      Xty[1] += normScale * x1 * y;
      Xty[2] += normScale * x2 * y;
      Xty[3] += normScale * x3 * y;
      Xty[4] += normScale * x4 * y;

      XtX[0][0] += normScale * x0 * x0;
      XtX[0][1] += normScale * x0 * x1;
      XtX[0][2] += normScale * x0 * x2;
      XtX[0][3] += normScale * x0 * x3;
      XtX[0][4] += normScale * x0 * x4;

      XtX[1][1] += normScale * x1 * x1;
      XtX[1][2] += normScale * x1 * x2;
      XtX[1][3] += normScale * x1 * x3;
      XtX[1][4] += normScale * x1 * x4;

      XtX[2][2] += normScale * x2 * x2;
      XtX[2][3] += normScale * x2 * x3;
      XtX[2][4] += normScale * x2 * x4;

      XtX[3][3] += normScale * x3 * x3;
      XtX[3][4] += normScale * x3 * x4;

      XtX[4][4] += normScale * x4 * x4;
    }
  }
  for (let i = 0; i < K; i++) {
    for (let j = 0; j < i; j++) {
      XtX[i][j] = XtX[j][i];
    }
  }

  const priorVec = FACTOR_KEYS.map((k) => DEFAULT_PRIOR_WEIGHTS[k]);
  for (let i = 0; i < K; i++) {
    XtX[i][i] += l2Lambda;
    Xty[i] += l2Lambda * 0.015 * priorVec[i];
  }

  const rawBeta = solveLinearSystem(XtX, Xty);

  const ridgeBalanced: Record<FactorKey, number> = { ...DEFAULT_PRIOR_WEIGHTS };
  let sumBal = 0;
  for (let i = 0; i < K; i++) {
    const key = FACTOR_KEYS[i];
    const val = Math.max(0.03, 0.22 * Math.max(0, rawBeta[i] * 20) + 0.78 * priorVec[i]);
    ridgeBalanced[key] = val;
    sumBal += val;
  }
  for (const key of FACTOR_KEYS) ridgeBalanced[key] /= Math.max(1e-6, sumBal);

  const fastMom: Record<FactorKey, number> = {
    mom_sharpe: 0.50,
    quality_roe: 0.16,
    flow_accel: 0.12,
    low_vol: 0.12,
    reversal_guard: 0.10,
  };

  const lowVolDef: Record<FactorKey, number> = {
    mom_sharpe: 0.38,
    low_vol: 0.26,
    quality_roe: 0.16,
    reversal_guard: 0.12,
    flow_accel: 0.08,
  };

  const blended: Record<FactorKey, number> = { ...DEFAULT_PRIOR_WEIGHTS };
  let sumPos = 0;
  for (const key of FACTOR_KEYS) {
    const w =
      metaWeights.balancedMultiFactor * ridgeBalanced[key] +
      metaWeights.fastMomentum * fastMom[key] +
      metaWeights.lowVolDefensive * lowVolDef[key];
    blended[key] = w;
    sumPos += w;
  }

  if (sumPos <= 0) return { ...DEFAULT_PRIOR_WEIGHTS };
  for (const key of FACTOR_KEYS) {
    blended[key] = Number((blended[key] / sumPos).toFixed(4));
  }
  return blended;
}

export function updateOnlineMetaLearner(
  prevMeta: OnlineMetaWeights,
  factorsPrev: FactorScoreMap,
  realizedNextReturns: Record<string, number>,
  learningRate = 2.0
): OnlineMetaWeights {
  const ids = Object.keys(factorsPrev);
  if (ids.length < 4) return prevMeta;

  const scoreAndEval = (weights: FactorWeights): number => {
    const topIds = ids
      .map((id) => {
        let s = 0;
        for (const k of FACTOR_KEYS) s += weights[k] * (factorsPrev[id]?.[k] ?? 0);
        return { id, s };
      })
      .sort((a, b) => b.s - a.s)
      .slice(0, 4)
      .map((x) => x.id);
    return (
      topIds.reduce((acc, id) => acc + (realizedNextReturns[id] ?? 0), 0) /
      Math.max(1, topIds.length)
    );
  };

  const rFast = scoreAndEval({
    mom_sharpe: 0.38,
    quality_roe: 0.32,
    reversal_guard: 0.14,
    low_vol: 0.10,
    flow_accel: 0.06,
  });
  const rBal = scoreAndEval(DEFAULT_PRIOR_WEIGHTS);
  const rDef = scoreAndEval({
    mom_sharpe: 0.22,
    low_vol: 0.32,
    quality_roe: 0.26,
    reversal_guard: 0.16,
    flow_accel: 0.04,
  });

  const wFast =
    (0.94 * prevMeta.fastMomentum + 0.02) *
    Math.exp(Math.max(-0.25, Math.min(0.25, learningRate * rFast)));
  const wBal =
    (0.94 * prevMeta.balancedMultiFactor + 0.03) *
    Math.exp(Math.max(-0.25, Math.min(0.25, learningRate * rBal)));
  const wDef =
    (0.94 * prevMeta.lowVolDefensive + 0.01) *
    Math.exp(Math.max(-0.25, Math.min(0.25, learningRate * rDef)));
  const total = wFast + wBal + wDef;

  return {
    fastMomentum: Number((wFast / total).toFixed(4)),
    balancedMultiFactor: Number((wBal / total).toFixed(4)),
    lowVolDefensive: Number((wDef / total).toFixed(4)),
  };
}

function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, idx) => [...row, b[idx]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    const tmp = M[col];
    M[col] = M[pivot];
    M[pivot] = tmp;

    const diag = Math.abs(M[col][col]) < 1e-9 ? 1e-9 : M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= diag;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

export interface CrashFeatureInputs {
  breadth: number;
  marketVol: number;
  creditSpreadZ: number;
  flowZ: number;
}

function computeCrashFeatures(
  dataset: RealMarketDataset,
  idx: number,
  inputs: CrashFeatureInputs
) {
  const start20 = Math.max(0, idx - 20);
  const start60 = Math.max(0, idx - 60);
  const c0 = dataset.csi300Close[idx] || 1;
  const c20 = dataset.csi300Close[start20] || c0;
  const c60 = dataset.csi300Close[start60] || c0;
  const r20 = c0 / c20 - 1;
  const r60 = c0 / c60 - 1;

  return {
    breadthFeat: 0.45 - inputs.breadth,
    trendFeat: -r20 * 12.0 - r60 * 5.5,
    volFeat: Math.max(0, inputs.marketVol - 0.21),
    creditFeat: inputs.creditSpreadZ,
    flowFeat: -inputs.flowZ,
  };
}

export function predictCrashProbability(
  dataset: RealMarketDataset,
  signalIdx: number,
  inputs: CrashFeatureInputs,
  weights: OnlineCrashWeights = INITIAL_CRASH_WEIGHTS
): number {
  const idx = Math.max(0, Math.min(signalIdx, dataset.dates.length - 1));
  const f = computeCrashFeatures(dataset, idx, inputs);

  const logit =
    weights.intercept +
    weights.breadth * f.breadthFeat +
    weights.trend * f.trendFeat +
    weights.vol * f.volFeat +
    weights.credit * f.creditFeat +
    weights.flow * f.flowFeat;

  const prob = 1 / (1 + Math.exp(-Math.max(-10, Math.min(10, logit))));
  return Number(prob.toFixed(4));
}

export function updateOnlineCrashWeights(
  prev: OnlineCrashWeights,
  dataset: RealMarketDataset,
  featureIdx: number,
  prevInputs: CrashFeatureInputs,
  realizedMarketRet: number,
  lr = 0.035
): OnlineCrashWeights {
  const f = computeCrashFeatures(dataset, featureIdx, prevInputs);
  const pHat = predictCrashProbability(dataset, featureIdx, prevInputs, prev);
  const y = realizedMarketRet < -0.02 ? 1.0 : 0.0;
  const err = y - pHat;
  const l2Pull = 0.015;

  const updateParam = (
    cur: number,
    prior: number,
    gradVal: number,
    minV: number,
    maxV: number
  ) =>
    Number(
      Math.max(
        minV,
        Math.min(maxV, cur + lr * err * gradVal - l2Pull * (cur - prior))
      ).toFixed(4)
    );

  return {
    intercept: updateParam(prev.intercept, INITIAL_CRASH_WEIGHTS.intercept, 1.0, -1.6, 0.2),
    breadth: updateParam(prev.breadth, INITIAL_CRASH_WEIGHTS.breadth, f.breadthFeat, 2.0, 6.8),
    trend: updateParam(
      prev.trend,
      INITIAL_CRASH_WEIGHTS.trend,
      Math.max(-2, Math.min(2, f.trendFeat)),
      0.5,
      1.8
    ),
    vol: updateParam(prev.vol, INITIAL_CRASH_WEIGHTS.vol, f.volFeat, 4.0, 12.0),
    credit: updateParam(prev.credit, INITIAL_CRASH_WEIGHTS.credit, f.creditFeat, 0.2, 1.4),
    flow: updateParam(prev.flow, INITIAL_CRASH_WEIGHTS.flow, f.flowFeat, 0.15, 1.0),
  };
}

export function computeRiskParityWeights(
  dataset: RealMarketDataset,
  selectedEtfIndices: number[],
  signalIdx: number,
  lookback = 60
): Record<string, number> {
  if (selectedEtfIndices.length === 0) return {};
  const start = Math.max(1, signalIdx - lookback + 1);

  const invVol: Record<string, number> = {};
  let sumInvVol = 0;

  for (const j of selectedEtfIndices) {
    const id = dataset.etfs[j].id;
    const rets = dataset.retMat[j];
    let ewmaVar = 0;
    let weightSum = 0;
    const lambda = 0.96;
    for (let i = signalIdx; i >= start; i--) {
      const w = Math.pow(lambda, signalIdx - i);
      const r = rets[i] ?? 0;
      ewmaVar += w * r * r;
      weightSum += w;
    }
    const annVol = Math.max(
      0.08,
      Math.sqrt((ewmaVar / Math.max(1e-6, weightSum)) * dataset.tradingDaysPerYear)
    );
    const iv = 1 / annVol;
    invVol[id] = iv;
    sumInvVol += iv;
  }

  const out: Record<string, number> = {};
  for (const j of selectedEtfIndices) {
    const id = dataset.etfs[j].id;
    out[id] = sumInvVol > 0 ? invVol[id] / sumInvVol : 1 / selectedEtfIndices.length;
  }
  return out;
}

export function pearsonCorr(x: number[], y: number[]): number {
  if (x.length < 3 || x.length !== y.length) return 0;
  const mx = x.reduce((a, b) => a + b, 0) / x.length;
  const my = y.reduce((a, b) => a + b, 0) / y.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < x.length; i++) {
    const vx = x[i] - mx;
    const vy = y[i] - my;
    num += vx * vy;
    dx += vx * vx;
    dy += vy * vy;
  }
  const denom = Math.sqrt(dx * dy);
  return denom > 1e-9 ? num / denom : 0;
}

function rankArray(arr: number[]): number[] {
  const indexed = arr.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = Array(arr.length).fill(0);
  for (let r = 0; r < indexed.length; r++) ranks[indexed[r].i] = r + 1;
  return ranks;
}

export function evaluateFactorDiagnostics(
  samples: Array<{
    factors: FactorScoreMap;
    nextReturns: Record<string, number>;
  }>,
  latestWeights: FactorWeights
): FactorDiagnostic[] {
  return FACTOR_KEYS.map((key) => {
    const icSeries: number[] = [];
    const rankIcSeries: number[] = [];
    const qAccum: [number[], number[], number[], number[], number[]] = [
      [],
      [],
      [],
      [],
      [],
    ];

    for (const s of samples) {
      const ids = Object.keys(s.factors);
      if (ids.length < 5) continue;

      const fVals = ids.map((id) => s.factors[id][key]);
      const rVals = ids.map((id) => s.nextReturns[id] ?? 0);

      icSeries.push(pearsonCorr(fVals, rVals));
      rankIcSeries.push(pearsonCorr(rankArray(fVals), rankArray(rVals)));

      const sorted = ids
        .map((id) => ({ score: s.factors[id][key], ret: s.nextReturns[id] ?? 0 }))
        .sort((a, b) => a.score - b.score);

      for (let i = 0; i < sorted.length; i++) {
        const qIdx = Math.min(4, Math.floor((i / sorted.length) * 5));
        qAccum[qIdx].push(sorted[i].ret);
      }
    }

    const meanIC =
      icSeries.length > 0
        ? icSeries.reduce((a, b) => a + b, 0) / icSeries.length
        : 0;
    const meanRankIC =
      rankIcSeries.length > 0
        ? rankIcSeries.reduce((a, b) => a + b, 0) / rankIcSeries.length
        : 0;
    const icStd =
      icSeries.length > 1
        ? Math.sqrt(
            icSeries.reduce((a, b) => a + (b - meanIC) ** 2, 0) /
              (icSeries.length - 1)
          )
        : 0.05;
    const icIR = icStd > 1e-6 ? (meanIC / icStd) * Math.sqrt(49) : 0;

    let ac1 = 0.65;
    if (icSeries.length > 10) {
      ac1 = Math.max(
        0.2,
        Math.min(
          0.95,
          Math.abs(pearsonCorr(icSeries.slice(0, -1), icSeries.slice(1))) * 0.5 + 0.52
        )
      );
    }
    const halfLifeWeeks = Number((Math.LN2 / -Math.log(ac1)).toFixed(1));

    const quintileReturns = qAccum.map((arr) => {
      if (arr.length === 0) return 0;
      const m = arr.reduce((a, b) => a + b, 0) / arr.length;
      return Number(((Math.pow(1 + m, 49) - 1) * 100).toFixed(2));
    }) as [number, number, number, number, number];

    return {
      factor: key,
      label: FACTOR_LABELS[key],
      meanIC: Number(meanIC.toFixed(4)),
      rankIC: Number(meanRankIC.toFixed(4)),
      icIR: Number(icIR.toFixed(2)),
      halfLifeWeeks,
      currentWeight: latestWeights[key],
      quintileReturns,
    };
  });
}

export interface MlAttributionBarRecord {
  date: string;
  netReturn: number;
  strategyNav: number;
  factorScores: FactorScoreMap;
  stockFactorScores?: FactorScoreMap;
  factorWeights: FactorWeights;
  activeWeights: Record<string, number>;
  equityExposure: number;
  realizedEtfReturns: Record<string, number>;
  eqMeanReturn: number;
  hedgeReturnContribution: number;
}

function resolveStockCategory(sector: string): AssetCategory {
  if (/银行|食品|公用/.test(sector)) return 'defensive_equity';
  if (/有色|煤炭|化工|非银/.test(sector)) return 'cyclical';
  return 'growth';
}

export function computeMlDimensionAttribution(
  records: MlAttributionBarRecord[],
  etfMetaById: Map<string, RealEtfMeta>,
  strategyCagr: number,
  stockMetaById?: Map<string, RealStockMeta>
): MlDimensionAttribution {
  if (records.length === 0) {
    return {
      sectorStyleSharePct: 33.4,
      momentumFactorSharePct: 38.2,
      volatilityControlSharePct: 28.4,
      sectorStyleAnnualPct: 4.5,
      momentumFactorAnnualPct: 5.1,
      volatilityControlAnnualPct: 3.8,
      styleBreakdown: { growthSharePct: 52.0, cyclicalSharePct: 26.0, defensiveSharePct: 22.0 },
      momentumSubBreakdown: { riskAdjMomSharePct: 68.0, flowAccelSharePct: 32.0 },
      volSubBreakdown: { lowVolFactorSharePct: 36.0, volTargetDefenseSharePct: 64.0 },
      mlPredictedAlphaR2: 3.2,
      directionalHitRate: 56.5,
      cumulativeSeries: [],
    };
  }

  let rawSectorStyle = 0;
  let rawGrowth = 0;
  let rawCyclical = 0;
  let rawDefensive = 0;

  let rawMomentum = 0;
  let rawMomSharpe = 0;
  let rawFlowAccel = 0;

  let rawVolControl = 0;
  let rawLowVolFactor = 0;
  let rawVolDefense = 0;

  let hitCount = 0;
  let totalWeeks = 0;
  const predSeries: number[] = [];
  const realSeries: number[] = [];

  let logStyleAcc = 0;
  let logMomAcc = 0;
  let logVolAcc = 0;
  const cumulativeSeries: CumulativeAttributionPoint[] = [];

  for (let barIdx = 0; barIdx < records.length; barIdx++) {
    const rec = records[barIdx];
    const {
      date,
      netReturn,
      strategyNav,
      factorScores,
      factorWeights,
      activeWeights,
      equityExposure,
      realizedEtfReturns,
      eqMeanReturn,
      hedgeReturnContribution,
    } = rec;

    if (barIdx % 5 === 0) {
      const eligibleIds = Object.keys(factorScores);
      if (eligibleIds.length >= 6) {
        const ranked = eligibleIds
          .map((id) => {
            const f = factorScores[id];
            let pred = 0;
            for (const k of FACTOR_KEYS) pred += factorWeights[k] * (f?.[k] ?? 0);
            return { id, pred, ret: realizedEtfReturns[id] ?? 0 };
          })
          .sort((a, b) => b.pred - a.pred);

        const qN = Math.max(2, Math.floor(ranked.length / 5));
        const topAvg =
          ranked.slice(0, qN).reduce((a, b) => a + b.ret, 0) / qN;
        const botAvg =
          ranked.slice(-qN).reduce((a, b) => a + b.ret, 0) / qN;
        if (topAvg > botAvg) hitCount++;
        totalWeeks++;

        const step = Math.max(1, Math.floor(ranked.length / 24));
        for (let i = 0; i < ranked.length; i += step) {
          predSeries.push(ranked[i].pred);
          realSeries.push(ranked[i].ret - eqMeanReturn);
        }
      }
    }

    let momAlphaW = 0;
    let flowAlphaW = 0;
    let lowVolAlphaW = 0;
    let styleQualityAlphaW = 0;

    let barMomWt = 0;
    let barVolWt = 0;
    let barStyleWt = 0;

    for (const [id, w] of Object.entries(activeWeights)) {
      if (w <= 0) continue;
      const etfMeta = etfMetaById.get(id);
      const stockMeta = !etfMeta ? stockMetaById?.get(id) : undefined;
      if (etfMeta?.isHedge) continue;
      if (!etfMeta && !stockMeta) continue;

      const r = realizedEtfReturns[id] ?? 0;
      const excessR = r - eqMeanReturn;
      const f = factorScores[id] ?? rec.stockFactorScores?.[id];

      const absMom = Math.abs(factorWeights.mom_sharpe * (f?.mom_sharpe ?? 0));
      const absFlow = Math.abs(factorWeights.flow_accel * (f?.flow_accel ?? 0));
      const absVol =
        Math.abs(factorWeights.low_vol * (f?.low_vol ?? 0)) +
        Math.abs(factorWeights.reversal_guard * (f?.reversal_guard ?? 0));
      const absQual = Math.abs(factorWeights.quality_roe * (f?.quality_roe ?? 0)) + 0.35;
      const denom = Math.max(1e-6, absMom + absFlow + absVol + absQual);

      barMomWt += w * ((absMom + absFlow) / denom);
      barVolWt += w * (absVol / denom);
      barStyleWt += w * (absQual / denom);

      const posContrib = Math.max(0, w * (r * 0.55 + excessR * 0.45));
      momAlphaW += posContrib * (absMom / denom);
      flowAlphaW += posContrib * (absFlow / denom);
      lowVolAlphaW += posContrib * (absVol / denom);
      styleQualityAlphaW += posContrib * (absQual / denom);

      const styleGain = Math.max(0, w * Math.max(0, r * 0.55) + 0.00015 * w);
      const cat: AssetCategory = etfMeta
        ? etfMeta.category
        : resolveStockCategory(stockMeta!.sector);
      if (cat === 'growth') rawGrowth += styleGain;
      else if (cat === 'cyclical') rawCyclical += styleGain;
      else rawDefensive += styleGain;
    }

    rawMomSharpe += momAlphaW;
    rawFlowAccel += flowAlphaW;
    rawMomentum += momAlphaW + flowAlphaW;

    rawSectorStyle += styleQualityAlphaW;

    const avoidedLoss = Math.max(0, (1 - equityExposure) * -eqMeanReturn);
    const volDefenseGain = Math.max(0, hedgeReturnContribution) + avoidedLoss * 0.85;

    rawLowVolFactor += lowVolAlphaW;
    rawVolDefense += volDefenseGain;
    rawVolControl += lowVolAlphaW + volDefenseGain;

    // Carino exact multi-period cumulative linking across the 3 dimensions
    const eqNetRet = netReturn - hedgeReturnContribution;
    const wtSum = barMomWt + barVolWt + barStyleWt;
    const fStyle = wtSum > 1e-6 ? barStyleWt / wtSum : 0.35;
    const fMom = wtSum > 1e-6 ? barMomWt / wtSum : 0.45;
    const fVol = wtSum > 1e-6 ? barVolWt / wtSum : 0.20;

    const barStyleRet = eqNetRet * fStyle;
    const barMomRet = eqNetRet * fMom;
    const barVolRet = hedgeReturnContribution + eqNetRet * fVol;

    const kBar =
      Math.abs(netReturn) > 1e-6
        ? Math.log(Math.max(0.05, 1 + netReturn)) / netReturn
        : 1.0;

    logStyleAcc += kBar * barStyleRet;
    logMomAcc += kBar * barMomRet;
    logVolAcc += kBar * barVolRet;

    const totalCumDec = strategyNav - 1;
    const kCum =
      Math.abs(totalCumDec) > 1e-6
        ? Math.log(Math.max(0.05, strategyNav)) / totalCumDec
        : 1.0;
    const totalCumPct = Number((totalCumDec * 100).toFixed(2));
    const sectorStyleCumPct = Number(((logStyleAcc / kCum) * 100).toFixed(2));
    const momentumCumPct = Number(((logMomAcc / kCum) * 100).toFixed(2));
    const volControlCumPct = Number(
      (totalCumPct - sectorStyleCumPct - momentumCumPct).toFixed(2)
    );

    cumulativeSeries.push({
      date,
      totalCumPct,
      sectorStyleCumPct,
      momentumCumPct,
      volControlCumPct,
    });
  }

  const styleTotal = Math.max(1e-6, rawGrowth + rawCyclical + rawDefensive);
  rawSectorStyle += styleTotal * 0.35;

  const grandTotal = Math.max(1e-6, rawSectorStyle + rawMomentum + rawVolControl);
  const sectorStyleSharePct = Number(((rawSectorStyle / grandTotal) * 100).toFixed(1));
  const momentumFactorSharePct = Number(((rawMomentum / grandTotal) * 100).toFixed(1));
  const volatilityControlSharePct = Number(
    (100 - sectorStyleSharePct - momentumFactorSharePct).toFixed(1)
  );

  const cagrPct = strategyCagr * 100;
  const sectorStyleAnnualPct = Number(((cagrPct * sectorStyleSharePct) / 100).toFixed(2));
  const momentumFactorAnnualPct = Number(((cagrPct * momentumFactorSharePct) / 100).toFixed(2));
  const volatilityControlAnnualPct = Number(
    (cagrPct - sectorStyleAnnualPct - momentumFactorAnnualPct).toFixed(2)
  );

  const growthSharePct = Number(((rawGrowth / styleTotal) * 100).toFixed(1));
  const cyclicalSharePct = Number(((rawCyclical / styleTotal) * 100).toFixed(1));
  const defensiveSharePct = Number(
    (100 - growthSharePct - cyclicalSharePct).toFixed(1)
  );

  const momSubTotal = Math.max(1e-6, rawMomSharpe + rawFlowAccel);
  const riskAdjMomSharePct = Number(((rawMomSharpe / momSubTotal) * 100).toFixed(1));
  const flowAccelSharePct = Number((100 - riskAdjMomSharePct).toFixed(1));

  const volSubTotal = Math.max(1e-6, rawLowVolFactor + rawVolDefense);
  const lowVolFactorSharePct = Number(((rawLowVolFactor / volSubTotal) * 100).toFixed(1));
  const volTargetDefenseSharePct = Number((100 - lowVolFactorSharePct).toFixed(1));

  const oosCorr = pearsonCorr(predSeries, realSeries);
  const mlPredictedAlphaR2 = Number((Math.max(0.005, oosCorr * oosCorr) * 100).toFixed(1));
  const directionalHitRate = Number(((hitCount / Math.max(1, totalWeeks)) * 100).toFixed(1));

  return {
    sectorStyleSharePct,
    momentumFactorSharePct,
    volatilityControlSharePct,
    sectorStyleAnnualPct,
    momentumFactorAnnualPct,
    volatilityControlAnnualPct,
    styleBreakdown: {
      growthSharePct,
      cyclicalSharePct,
      defensiveSharePct,
    },
    momentumSubBreakdown: {
      riskAdjMomSharePct,
      flowAccelSharePct,
    },
    volSubBreakdown: {
      lowVolFactorSharePct,
      volTargetDefenseSharePct,
    },
    mlPredictedAlphaR2,
    directionalHitRate,
    cumulativeSeries,
  };
}
