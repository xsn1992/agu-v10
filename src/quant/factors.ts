import { FACTOR_KEYS, FACTOR_LABELS } from './constants';
import { RealMarketDataset } from './marketData';
import { FactorKey, MarketEnvironmentSnapshot } from './types';

export { FACTOR_KEYS, FACTOR_LABELS };
export type FactorScoreMap = Record<string, Record<FactorKey, number>>;

export interface EligibleCandidateInfo {
  etfIdx: number;
  id: string;
  isTZero: boolean;
  isCrossBorder: boolean;
  isDefensiveEquity: boolean;
  entryLiquidOk: boolean;
  entryOk: boolean;
  holdOk: boolean;
  trendOk: boolean;
  sd60: number;
  atrPct: number;
  ma20: number;
  ma60: number;
  avgAmtWan: number;
  r1d: number;
  r5d: number;
  r20d: number;
  r60d: number;
}

export interface CrossSectionalSnapshot {
  scores: FactorScoreMap;
  eligibleMap: Record<string, EligibleCandidateInfo>;
  eligibleIds: string[];
  allTrackedIds: string[];
  breadth: number;
  aShareBull: boolean;
  csiNow: number;
  csiMa20: number;
  csiMa60: number;
  csiMa80: number;
  marketVol: number;
  flowZ: number;
  creditSpreadZ: number;
  marketEnv: MarketEnvironmentSnapshot;
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  return sum / arr.length;
}

function std(arr: number[], m?: number): number {
  if (arr.length < 2) return 1e-6;
  const avg = m ?? mean(arr);
  let acc = 0;
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i] - avg;
    acc += d * d;
  }
  return Math.max(1e-6, Math.sqrt(acc / (arr.length - 1)));
}

export function winsorizeAndStandardize(
  rawValues: Record<string, number>,
  referenceKeys?: string[]
): Record<string, number> {
  const allKeys = Object.keys(rawValues);
  if (allKeys.length === 0) return {};

  const fitKeys = referenceKeys && referenceKeys.length >= 3 ? referenceKeys : allKeys;
  const fitVals = fitKeys.map((k) => rawValues[k]);
  const m = mean(fitVals);
  const s = std(fitVals, m);

  const fitClipped = fitVals.map((v) => Math.max(m - 3 * s, Math.min(m + 3 * s, v)));
  const cm = mean(fitClipped);
  const cs = std(fitClipped, cm);

  const out: Record<string, number> = {};
  for (let i = 0; i < allKeys.length; i++) {
    const k = allKeys[i];
    const c = Math.max(m - 3 * s, Math.min(m + 3 * s, rawValues[k]));
    out[k] = (c - cm) / cs;
  }
  return out;
}

/**
 * Causal 60-day return correlation between two ETFs strictly using [safeEnd-59 .. safeEnd].
 */
export function pairRetCorr60(
  dataset: RealMarketDataset,
  j1: number,
  j2: number,
  safeEnd: number
): number {
  const r1 = dataset.retMat[j1];
  const r2 = dataset.retMat[j2];
  const start = Math.max(1, safeEnd - 59);
  const len = safeEnd - start + 1;
  if (len < 15) return 0;

  let m1 = 0;
  let m2 = 0;
  for (let k = start; k <= safeEnd; k++) {
    m1 += r1[k];
    m2 += r2[k];
  }
  m1 /= len;
  m2 /= len;

  let num = 0;
  let d1 = 0;
  let d2 = 0;
  for (let k = start; k <= safeEnd; k++) {
    const a = r1[k] - m1;
    const b = r2[k] - m2;
    num += a * b;
    d1 += a * a;
    d2 += b * b;
  }
  const den = Math.sqrt(d1 * d2);
  return den > 1e-9 ? num / den : 0;
}

const factorSnapshotCache = new WeakMap<
  RealMarketDataset,
  Map<string, CrossSectionalSnapshot>
>();

/**
 * Strictly causal point-in-time dynamic cross-sectional factor computation
 * across ALL ~927 real A-share ETFs using ONLY daily bars [0 .. signalIdx].
 */
export function computeDynamicCrossSectionalFactors(
  dataset: RealMarketDataset,
  signalIdx: number,
  shortLookback = 20,
  longLookback = 120,
  minDailyAmtWan = 1000
): CrossSectionalSnapshot {
  const safeEnd = Math.max(0, Math.min(signalIdx, dataset.dates.length - 1));
  const cacheKey = `${safeEnd}|${shortLookback}|${longLookback}|${minDailyAmtWan}`;
  let dsCache = factorSnapshotCache.get(dataset);
  if (!dsCache) {
    dsCache = new Map();
    factorSnapshotCache.set(dataset, dsCache);
  }
  const hit = dsCache.get(cacheKey);
  if (hit) return hit;

  const shortW = Math.max(10, Math.min(40, shortLookback));
  const longW = Math.max(60, Math.min(180, longLookback));
  const requiredHist = Math.max(longW + 2, 122);

  const rawMom: Record<string, number> = {};
  const rawLowVol: Record<string, number> = {};
  const rawFlow: Record<string, number> = {};
  const rawQuality: Record<string, number> = {};
  const rawReversal: Record<string, number> = {};
  const eligibleMap: Record<string, EligibleCandidateInfo> = {};
  const eligibleIds: string[] = [];
  const allTrackedIds: string[] = [];

  let aboveMa20Count = 0;
  let domesticCount = 0;
  let defPerfSum = 0;
  let defCnt = 0;
  let cycPerfSum = 0;
  let cycCnt = 0;
  let amtPulseSum = 0;
  let amtPulseCnt = 0;
  let decayedMomCnt = 0;
  let momEvalCnt = 0;

  // Early 2015-2016 years had fewer ETFs above 1000万/day; causal threshold adjustment
  const adaptEntryAmt = safeEnd < 500 ? Math.min(minDailyAmtWan, 500) : minDailyAmtWan;
  const minTrackAmt = Math.min(350, adaptEntryAmt * 0.35);

  for (let j = 0; j < dataset.etfs.length; j++) {
    const meta = dataset.etfs[j];
    const isExcludedAsset =
      meta.isHedge ||
      /豆粕|能源化工|白银|有色期货|原油|可转债/.test(meta.name);
    if (isExcludedAsset) continue;

    // Strictly causal listing & history check at safeEnd
    if (meta.firstBarIdx > safeEnd - requiredHist || meta.lastBarIdx < safeEnd) continue;

    const adj = dataset.adjCloseMat[j];
    const high = dataset.highMat[j];
    const low = dataset.lowMat[j];
    const amt = dataset.amtWanMat[j];
    const rets = dataset.retMat[j];

    const c0 = adj[safeEnd];
    const c1 = safeEnd >= 1 ? adj[safeEnd - 1] : 0;
    const c5 = safeEnd >= 5 ? adj[safeEnd - 5] : 0;
    const cS = safeEnd >= shortW ? adj[safeEnd - shortW] : 0;
    const c60 = safeEnd >= 60 ? adj[safeEnd - 60] : 0;
    const cL = safeEnd >= longW ? adj[safeEnd - longW] : 0;
    if (c0 <= 0 || c1 <= 0 || c5 <= 0 || cS <= 0 || c60 <= 0 || cL <= 0) continue;

    let avgAmt20 = 0;
    let avgAmt60 = 0;
    let avgAmt5 = 0;
    let ma20Sum = 0;
    let ma60Sum = 0;
    let hi120 = c0;
    let atrSum = 0;
    let sd60Sq = 0;
    let valid = true;

    for (let k = safeEnd - longW + 1; k <= safeEnd; k++) {
      const ck = adj[k];
      if (ck <= 0) {
        valid = false;
        break;
      }
      if (ck > hi120) hi120 = ck;
      if (k >= safeEnd - 59) {
        ma60Sum += ck;
        avgAmt60 += amt[k] / 60;
        const rk = rets[k];
        sd60Sq += rk * rk;
      }
      if (k >= safeEnd - 19) {
        ma20Sum += ck;
        avgAmt20 += amt[k] / 20;
        const pc = adj[k - 1] > 0 ? adj[k - 1] : ck;
        const tr =
          Math.max(
            high[k] - low[k],
            Math.abs(high[k] - pc),
            Math.abs(low[k] - pc)
          ) / pc;
        atrSum += tr / 20;
      }
      if (k >= safeEnd - 4) {
        avgAmt5 += amt[k] / 5;
      }
    }
    if (!valid || avgAmt20 < minTrackAmt) continue;

    const entryLiquidOk = avgAmt20 >= adaptEntryAmt;
    const ma20 = ma20Sum / 20;
    const ma60 = ma60Sum / 60;
    const sd60 = Math.max(0.004, Math.sqrt(sd60Sq / 60));
    const atrPct = Math.max(0.004, atrSum);

    if (entryLiquidOk && !meta.isCrossBorder) {
      domesticCount++;
      if (c0 > ma20) aboveMa20Count++;
    }

    // 25-day Log-Price Regression Slope * R^2 strictly <= safeEnd
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    const srWin = 25;
    for (let k = 0; k < srWin; k++) {
      const y = Math.log(adj[safeEnd - srWin + 1 + k]);
      sx += k;
      sy += y;
      sxx += k * k;
      sxy += k * y;
      syy += y * y;
    }
    const den = srWin * sxx - sx * sx;
    const cov = srWin * sxy - sx * sy;
    const varY = srWin * syy - sy * sy;
    const slope = den > 0 ? cov / den : 0;
    const r2 = den > 0 && varY > 1e-12 ? Math.max(0, Math.min(1, (cov * cov) / (den * varY))) : 0;
    const slopeR2 = slope * 250 * r2;

    const r1d = c0 / c1 - 1;
    const r5d = c0 / c5 - 1;
    const r20d = c0 / cS - 1;
    const r60d = c0 / c60 - 1;
    const r120d = c0 / cL - 1;

    // 1. Multi-horizon Risk-Adjusted Momentum (60d/120d/20d Sharpe — empirical IC +0.0476)
    rawMom[meta.id] =
      0.56 * (r120d / sd60) + 0.27 * (r60d / sd60) + 0.17 * (r20d / sd60);

    // 2. Realized Low Volatility (60d daily vol — empirical IC +0.0371)
    rawLowVol[meta.id] = -(sd60 * Math.sqrt(dataset.tradingDaysPerYear));

    // 3. 25-day Log-Price Regression Slope * R^2 Trend Quality
    rawFlow[meta.id] = Math.max(-2.5, Math.min(2.5, slopeR2));

    // 4. 120-day Near-High Structural Leadership (empirical IC +0.0265)
    rawQuality[meta.id] = c0 / hi120;

    // 5. Anti-Parabolic Overextension Guard (guards against 5d short-term IC -0.0221)
    rawReversal[meta.id] = -Math.max(0, r5d - 0.04) / sd60 - 0.35 * r5d;

    const overheated = r1d >= 0.085 || r5d >= 0.14;
    const entryOk =
      entryLiquidOk &&
      c0 > ma20 &&
      ma20 > ma60 * 0.995 &&
      r60d > 0.01 &&
      r20d > 0 &&
      !overheated;
    const holdOk = c0 > ma60 * 0.985;

    allTrackedIds.push(meta.id);
    if (entryLiquidOk) eligibleIds.push(meta.id);
    eligibleMap[meta.id] = {
      etfIdx: j,
      id: meta.id,
      isTZero: meta.isTZero,
      isCrossBorder: meta.isCrossBorder,
      isDefensiveEquity: meta.category === 'defensive_equity',
      entryLiquidOk,
      entryOk,
      holdOk,
      trendOk: entryOk,
      sd60,
      atrPct,
      ma20,
      ma60,
      avgAmtWan: avgAmt20,
      r1d,
      r5d,
      r20d,
      r60d,
    };

    if (entryLiquidOk) {
      amtPulseSum += avgAmt20 > 0 ? Math.min(2.2, avgAmt5 / avgAmt20) : 1;
      amtPulseCnt++;
      momEvalCnt++;
      if (r20d < r60d / 3 || r20d * r60d < 0 || r5d * r20d < 0) {
        decayedMomCnt++;
      }
      if (meta.category === 'defensive_equity') {
        defPerfSum += r20d;
        defCnt++;
      } else {
        cycPerfSum += r20d;
        cycCnt++;
      }
    }
  }

  const zMom = winsorizeAndStandardize(rawMom, eligibleIds);
  const zLowVol = winsorizeAndStandardize(rawLowVol, eligibleIds);
  const zFlow = winsorizeAndStandardize(rawFlow, eligibleIds);
  const zQuality = winsorizeAndStandardize(rawQuality, eligibleIds);
  const zReversal = winsorizeAndStandardize(rawReversal, eligibleIds);

  const scores: FactorScoreMap = {};
  for (const id of allTrackedIds) {
    scores[id] = {
      mom_sharpe: zMom[id] ?? 0,
      low_vol: zLowVol[id] ?? 0,
      flow_accel: zFlow[id] ?? 0,
      quality_roe: zQuality[id] ?? 0,
      reversal_guard: zReversal[id] ?? 0,
    };
  }

  // Causal CSI300 regime indicators strictly <= safeEnd
  let csiMa20 = 0;
  let csiMa60 = 0;
  let csiMa80 = 0;
  const w20 = Math.min(20, safeEnd + 1);
  const w60 = Math.min(60, safeEnd + 1);
  const w80 = Math.min(80, safeEnd + 1);
  for (let k = safeEnd - w20 + 1; k <= safeEnd; k++) csiMa20 += dataset.csi300Close[k] / w20;
  for (let k = safeEnd - w60 + 1; k <= safeEnd; k++) csiMa60 += dataset.csi300Close[k] / w60;
  for (let k = safeEnd - w80 + 1; k <= safeEnd; k++) csiMa80 += dataset.csi300Close[k] / w80;
  const csiNow = dataset.csi300Close[safeEnd] || 1;
  const breadth = domesticCount > 0 ? aboveMa20Count / domesticCount : 0.5;
  const aShareBull = csiNow > csiMa80 || (csiNow > csiMa20 && breadth >= 0.48);

  let volSum60 = 0;
  const volWin = Math.min(60, safeEnd + 1);
  for (let k = safeEnd - volWin + 1; k <= safeEnd; k++) volSum60 += dataset.csi300Volume[k];
  const avgVol = volSum60 / Math.max(1, volWin);
  const volRatio = avgVol > 0 ? dataset.csi300Volume[safeEnd] / avgVol : 1;
  const csi20r =
    safeEnd >= 20 && dataset.csi300Close[safeEnd - 20] > 0
      ? dataset.csi300Close[safeEnd] / dataset.csi300Close[safeEnd - 20] - 1
      : 0;
  const flowZ = Math.tanh((volRatio - 1) * 1.5) + csi20r * 10;

  const defAvg = defCnt > 0 ? defPerfSum / defCnt : 0;
  const cycAvg = cycCnt > 0 ? cycPerfSum / cycCnt : 0;
  const creditSpreadZ = Math.max(-2.5, Math.min(2.5, (defAvg - cycAvg) * 16));

  let vol20Sq = 0;
  const vStart = Math.max(1, safeEnd - 19);
  const vCount = Math.max(1, safeEnd - vStart + 1);
  for (let k = vStart; k <= safeEnd; k++) {
    const r = dataset.csi300Return[k] ?? 0;
    vol20Sq += r * r;
  }
  const mktVol20 = Math.sqrt((vol20Sq / vCount) * dataset.tradingDaysPerYear);
  const marketVol = Math.max(dataset.csi300Vol12w[safeEnd] ?? 0.2, mktVol20 * 0.92);

  // Causal 4-Factor Market Environment (Choppy/Sideways) Index strictly <= safeEnd
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  let volSum20 = 0;
  const volWin20 = Math.min(20, safeEnd + 1);
  for (let k = safeEnd - volWin20 + 1; k <= safeEnd; k++) volSum20 += dataset.csi300Volume[k];
  const avgVol20 = volSum20 / Math.max(1, volWin20);
  const csiVolRatio = avgVol > 0 ? avgVol20 / avgVol : 1;
  const etfAmtPulse = amtPulseCnt > 0 ? amtPulseSum / amtPulseCnt : 1;
  const volumeDecay =
    (0.55 * clamp01((1.08 - csiVolRatio) / 0.45) +
      0.45 * clamp01((1.05 - etfAmtPulse) / 0.40)) *
    100;

  let pathSum20 = 0;
  let sumTr20 = 0;
  let hh20 = dataset.csi300High[safeEnd] || csiNow;
  let ll20 = dataset.csi300Low[safeEnd] || csiNow;
  const erStart = Math.max(1, safeEnd - 19);
  for (let k = erStart; k <= safeEnd; k++) {
    const cPrev = dataset.csi300Close[k - 1] || dataset.csi300Close[k] || csiNow;
    const cCur = dataset.csi300Close[k] || cPrev;
    const hCur = dataset.csi300High[k] || cCur;
    const lCur = dataset.csi300Low[k] || cCur;
    pathSum20 += Math.abs(cCur - cPrev);
    sumTr20 += Math.max(hCur - lCur, Math.abs(hCur - cPrev), Math.abs(lCur - cPrev));
    if (hCur > hh20) hh20 = hCur;
    if (lCur > 0 && lCur < ll20) ll20 = lCur;
  }
  const netMove20 =
    safeEnd >= 20 && dataset.csi300Close[safeEnd - 20] > 0
      ? Math.abs(csiNow - dataset.csi300Close[safeEnd - 20])
      : 0;
  const er20 = pathSum20 > 1e-6 ? netMove20 / pathSum20 : 0.4;
  const erChop = clamp01((0.42 - er20) / 0.34);
  const decayShare = momEvalCnt > 0 ? decayedMomCnt / momEvalCnt : 0.5;
  const momDecay =
    (0.60 * erChop + 0.40 * clamp01((decayShare - 0.25) / 0.55)) * 100;

  const maGap = Math.abs(csiMa20 / Math.max(1e-6, csiMa60) - 1);
  const maTangle = clamp01(1 - maGap / 0.045);
  const breadthTangle = clamp01(1 - Math.abs(breadth - 0.45) / 0.35);
  const trendTangle = (0.50 * maTangle + 0.50 * breadthTangle) * 100;

  const span20 = Math.max(1e-6, hh20 - ll20);
  const rawChop20 =
    sumTr20 > 0 ? (100 * Math.log10(sumTr20 / span20)) / Math.log10(20) : 50;
  const volatilityNoise = clamp01((rawChop20 - 32) / 36) * 100;

  const choppyIndex =
    0.25 * volumeDecay +
    0.30 * momDecay +
    0.25 * trendTangle +
    0.20 * volatilityNoise;

  const marketEnv: MarketEnvironmentSnapshot = {
    choppyIndex: Number(choppyIndex.toFixed(1)),
    volumeDecay: Number(volumeDecay.toFixed(1)),
    momDecay: Number(momDecay.toFixed(1)),
    trendTangle: Number(trendTangle.toFixed(1)),
    volatilityNoise: Number(volatilityNoise.toFixed(1)),
  };

  const snap: CrossSectionalSnapshot = {
    scores,
    eligibleMap,
    eligibleIds,
    allTrackedIds,
    breadth,
    aShareBull,
    csiNow,
    csiMa20,
    csiMa60,
    csiMa80,
    marketVol,
    flowZ,
    creditSpreadZ,
    marketEnv,
  };
  if (dsCache.size >= 3500) {
    const oldestKey = dsCache.keys().next().value;
    if (oldestKey !== undefined) dsCache.delete(oldestKey);
  }
  dsCache.set(cacheKey, snap);
  return snap;
}
