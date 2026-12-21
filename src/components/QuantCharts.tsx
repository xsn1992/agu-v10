import React, { useMemo, useState } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CumulativeAttributionPoint,
  EpochIcPoint,
  EquityPoint,
  FactorDiagnostic,
  MlEvolutionSnapshot,
} from '../quant/types';

interface EquityChartProps {
  series: EquityPoint[];
  ddLimit: number;
}

export const EquityDrawdownChart: React.FC<EquityChartProps> = ({
  series,
  ddLimit,
}) => {
  const [scaleMode, setScaleMode] = useState<'log' | 'linear'>('log');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Downsample for SVG path efficiency if > 260 points while preserving peaks/troughs
  const sampled = useMemo(() => {
    if (series.length <= 260) return series;
    const step = Math.ceil(series.length / 260);
    const out: EquityPoint[] = [];
    for (let i = 0; i < series.length; i += step) out.push(series[i]);
    if (out[out.length - 1] !== series[series.length - 1]) {
      out.push(series[series.length - 1]);
    }
    return out;
  }, [series]);

  const width = 920;
  const topH = 230;
  const botH = 110;
  const padL = 56;
  const padR = 28;
  const padT = 16;
  const gapY = 26;
  const totalH = topH + gapY + botH + 26;
  const plotW = width - padL - padR;

  const {
    stratPath,
    csi300Path,
    csi1000Path,
    ddAreaPath,
    ddLinePath,
    csiDdPath,
    yTicks,
    xTicks,
    minVal,
    maxVal,
    ddMin,
  } = useMemo(() => {
    if (sampled.length === 0) {
      return {
        stratPath: '',
        csi300Path: '',
        csi1000Path: '',
        ddAreaPath: '',
        ddLinePath: '',
        csiDdPath: '',
        yTicks: [] as Array<{ y: number; label: string }>,
        xTicks: [] as Array<{ x: number; label: string }>,
        minVal: 0.5,
        maxVal: 2,
        ddMin: -0.5,
      };
    }

    const vals = sampled.flatMap((p) => [p.strategyNav, p.csi300Nav, p.csi1000Nav]);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);

    const transform = (v: number) =>
      scaleMode === 'log' ? Math.log10(Math.max(0.1, v)) : v;

    const tMin = transform(rawMin * 0.92);
    const tMax = transform(rawMax * 1.06);

    const xOf = (i: number) =>
      padL + (i / Math.max(1, sampled.length - 1)) * plotW;
    const yTopOf = (v: number) =>
      padT +
      (1 - (transform(v) - tMin) / Math.max(1e-6, tMax - tMin)) *
        (topH - padT);

    const mkLine = (getter: (p: EquityPoint) => number) =>
      sampled
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yTopOf(getter(p)).toFixed(1)}`)
        .join(' ');

    // Drawdown pane
    const allDd = sampled.flatMap((p) => [p.drawdown, p.csi300Drawdown]);
    const minDdVal = Math.min(-0.22, ...allDd) * 1.05;
    const botTop = topH + gapY;
    const yBotOf = (d: number) =>
      botTop + (d / Math.min(-0.05, minDdVal)) * botH;

    const ddPts = sampled.map(
      (p, i) => `${xOf(i).toFixed(1)},${yBotOf(p.drawdown).toFixed(1)}`
    );
    const ddLine = `M${ddPts.join(' L')}`;
    const ddArea = `M${xOf(0).toFixed(1)},${botTop} L${ddPts.join(' L')} L${xOf(
      sampled.length - 1
    ).toFixed(1)},${botTop} Z`;

    const csiDd = sampled
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yBotOf(p.csi300Drawdown).toFixed(1)}`)
      .join(' ');

    const yTickValues =
      scaleMode === 'log'
        ? [1, 2, 5, 10, 25, 50, 100, 150].filter(
            (v) => v >= rawMin * 0.8 && v <= rawMax * 1.15
          )
        : [0, 0.25, 0.5, 0.75, 1].map((f) => rawMin + f * (rawMax - rawMin));

    const yT = yTickValues.map((v) => ({
      y: yTopOf(v),
      label: v >= 10 ? `${v.toFixed(0)}x` : `${v.toFixed(1)}x`,
    }));

    const xTickStep = Math.max(1, Math.floor(sampled.length / 7));
    const xT: Array<{ x: number; label: string }> = [];
    for (let i = 0; i < sampled.length; i += xTickStep) {
      xT.push({ x: xOf(i), label: sampled[i].date.slice(0, 7) });
    }

    return {
      stratPath: mkLine((p) => p.strategyNav),
      csi300Path: mkLine((p) => p.csi300Nav),
      csi1000Path: mkLine((p) => p.csi1000Nav),
      ddAreaPath: ddArea,
      ddLinePath: ddLine,
      csiDdPath: csiDd,
      yTicks: yT,
      xTicks: xT,
      minVal: rawMin,
      maxVal: rawMax,
      ddMin: minDdVal,
    };
  }, [sampled, scaleMode, plotW]);

  const activePoint =
    hoverIdx !== null ? sampled[hoverIdx] : sampled[sampled.length - 1];
  const activeX =
    hoverIdx !== null
      ? padL + (hoverIdx / Math.max(1, sampled.length - 1)) * plotW
      : null;

  const botTop = topH + gapY;
  const yLimit20 = botTop + (-0.2 / Math.min(-0.05, ddMin)) * botH;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            2015-2026 全周期复利净值与水下回撤曲线
          </h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            样本区间 {series[0]?.date} 至 {series[series.length - 1]?.date} · 严格 T-1 信号 / T 日执行 · 含A股印花税与滑点
          </p>
        </div>

        <div className="flex items-center gap-4">
          <div className="hidden sm:flex items-center gap-4 text-xs text-slate-600">
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-blue-700 inline-block" />
              ApexQuant策略
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-slate-400 inline-block" />
              沪深300
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-amber-600 inline-block" />
              中证1000
            </span>
          </div>

          <div
            className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200"
            role="group"
            aria-label="净值坐标切换"
          >
            <button
              type="button"
              onClick={() => setScaleMode('log')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                scaleMode === 'log'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              对数坐标
            </button>
            <button
              type="button"
              onClick={() => setScaleMode('linear')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                scaleMode === 'linear'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              线性坐标
            </button>
          </div>
        </div>
      </div>

      {activePoint && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-mono tabular-nums text-slate-700 pb-3 mb-2 border-b border-slate-100">
          <span className="font-semibold text-slate-900">{activePoint.date}</span>
          <span className="text-slate-500">{activePoint.regimeLabel}</span>
          <span>
            策略净值:{' '}
            <strong className="text-blue-700">
              {activePoint.strategyNav.toFixed(2)}x
            </strong>
          </span>
          <span>
            沪深300:{' '}
            <strong className="text-slate-700">
              {activePoint.csi300Nav.toFixed(2)}x
            </strong>
          </span>
          <span>
            动态回撤:{' '}
            <strong
              className={
                activePoint.drawdown < -ddLimit
                  ? 'text-red-600'
                  : 'text-slate-800'
              }
            >
              {(activePoint.drawdown * 100).toFixed(2)}%
            </strong>
          </span>
          <span>
            权益仓位:{' '}
            <strong className="text-emerald-700">
              {(activePoint.equityExposure * 100).toFixed(1)}%
            </strong>
          </span>
          <span>
            ML风险概率:{' '}
            <strong
              className={
                activePoint.crashProb >= 0.54 ? 'text-red-600' : 'text-slate-700'
              }
            >
              {(activePoint.crashProb * 100).toFixed(1)}%
            </strong>
          </span>
        </div>
      )}

      <div className="w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${totalH}`}
          className="w-full h-auto select-none"
          data-testid="equity-drawdown-svg"
          onMouseLeave={() => setHoverIdx(null)}
          onMouseMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const relX = ((e.clientX - rect.left) / rect.width) * width;
            const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
            const idx = Math.round(norm * (sampled.length - 1));
            setHoverIdx(idx);
          }}
        >
          {/* Top Gridlines */}
          {yTicks.map((t, i) => (
            <g key={i}>
              <line
                x1={padL}
                y1={t.y}
                x2={width - padR}
                y2={t.y}
                stroke="#e2e8f0"
                strokeDasharray="3 3"
              />
              <text
                x={padL - 8}
                y={t.y + 3}
                textAnchor="end"
                className="fill-slate-500 text-[10px] font-mono"
              >
                {t.label}
              </text>
            </g>
          ))}

          {/* Curves */}
          <path
            d={csi1000Path}
            fill="none"
            stroke="#d97706"
            strokeWidth={1.25}
            strokeOpacity={0.7}
          />
          <path
            d={csi300Path}
            fill="none"
            stroke="#94a3b8"
            strokeWidth={1.5}
          />
          <path
            d={stratPath}
            fill="none"
            stroke="#1d4ed8"
            strokeWidth={2.2}
          />

          {/* Drawdown Divider & Zero Line */}
          <line
            x1={padL}
            y1={botTop}
            x2={width - padR}
            y2={botTop}
            stroke="#cbd5e1"
            strokeWidth={1}
          />
          <text
            x={padL - 8}
            y={botTop + 4}
            textAnchor="end"
            className="fill-slate-500 text-[10px] font-mono"
          >
            0%
          </text>

          {/* -20% Risk Limit Reference Line */}
          {yLimit20 <= botTop + botH && (
            <g>
              <line
                x1={padL}
                y1={yLimit20}
                x2={width - padR}
                y2={yLimit20}
                stroke="#dc2626"
                strokeDasharray="4 3"
                strokeOpacity={0.65}
              />
              <text
                x={padL - 8}
                y={yLimit20 + 3}
                textAnchor="end"
                className="fill-red-600 text-[10px] font-mono"
              >
                -20%
              </text>
            </g>
          )}

          {/* Benchmark DD & Strategy DD */}
          <path
            d={csiDdPath}
            fill="none"
            stroke="#94a3b8"
            strokeWidth={1}
            strokeDasharray="2 2"
          />
          <path d={ddAreaPath} fill="#dc2626" fillOpacity={0.14} />
          <path d={ddLinePath} fill="none" stroke="#dc2626" strokeWidth={1.5} />

          {/* X Axis Ticks */}
          {xTicks.map((t, i) => (
            <text
              key={i}
              x={t.x}
              y={totalH - 6}
              textAnchor={t.x > width - padR - 24 ? 'end' : 'middle'}
              className="fill-slate-500 text-[10px] font-mono"
            >
              {t.label}
            </text>
          ))}

          {/* Interactive Crosshair */}
          {activeX !== null && (
            <line
              x1={activeX}
              y1={padT}
              x2={activeX}
              y2={botTop + botH}
              stroke="#1e293b"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          )}

          {/* Range Min/Max annotation positioned in open top-left area */}
          <text
            x={padL + 8}
            y={padT + 10}
            textAnchor="start"
            className="fill-slate-400 text-[10px] font-mono"
          >
            净值区间: {minVal.toFixed(2)}x ~ {maxVal.toFixed(2)}x
          </text>
        </svg>
      </div>
    </div>
  );
};

export const RiskExposureChart: React.FC<{ series: EquityPoint[] }> = ({
  series,
}) => {
  const sampled = useMemo(() => {
    if (series.length <= 220) return series;
    const step = Math.ceil(series.length / 220);
    const out = series.filter((_, idx) => idx % step === 0);
    if (out[out.length - 1] !== series[series.length - 1]) {
      out.push(series[series.length - 1]);
    }
    return out;
  }, [series]);

  const width = 920;
  const height = 210;
  const padL = 44;
  const padR = 28;
  const padT = 16;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xOf = (i: number) =>
    padL + (i / Math.max(1, sampled.length - 1)) * plotW;
  const yOf = (v: number) => padT + (1 - v) * plotH;

  const eqArea = useMemo(() => {
    if (sampled.length === 0) return '';
    const pts = sampled.map(
      (p, i) => `${xOf(i).toFixed(1)},${yOf(p.equityExposure).toFixed(1)}`
    );
    return `M${xOf(0).toFixed(1)},${padT + plotH} L${pts.join(' L')} L${xOf(
      sampled.length - 1
    ).toFixed(1)},${padT + plotH} Z`;
  }, [sampled]);

  const crashPath = useMemo(() => {
    return sampled
      .map(
        (p, i) =>
          `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(p.crashProb).toFixed(1)}`
      )
      .join(' ');
  }, [sampled]);

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            机器学习系统性风险概率 vs 自动权益仓位控制 (2015-2026)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            当 ML 风险概率突破阈值时，自动削减权益仓位并切换至国债ETF/黄金ETF避险
          </p>
        </div>
        <div className="flex items-center gap-4 text-xs text-slate-600">
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-2 bg-emerald-600/25 border border-emerald-600 inline-block" />
            实际权益仓位
          </span>
          <span className="flex items-center gap-1.5">
            <span className="w-3 h-0.5 bg-red-600 inline-block" />
            ML崩盘风险概率
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-auto">
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <g key={v}>
            <line
              x1={padL}
              y1={yOf(v)}
              x2={width - padR}
              y2={yOf(v)}
              stroke="#e2e8f0"
              strokeDasharray="3 3"
            />
            <text
              x={padL - 6}
              y={yOf(v) + 3}
              textAnchor="end"
              className="fill-slate-500 text-[10px] font-mono"
            >
              {(v * 100).toFixed(0)}%
            </text>
          </g>
        ))}

        <path d={eqArea} fill="#059669" fillOpacity={0.18} />
        <path
          d={sampled
            .map(
              (p, i) =>
                `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(
                  p.equityExposure
                ).toFixed(1)}`
            )
            .join(' ')}
          fill="none"
          stroke="#059669"
          strokeWidth={1.6}
        />
        <path d={crashPath} fill="none" stroke="#dc2626" strokeWidth={1.4} />

        {sampled
          .filter((_, idx) => idx % Math.max(1, Math.floor(sampled.length / 7)) === 0)
          .map((p, idx, arr) => {
            const origIdx = sampled.indexOf(p);
            return (
              <text
                key={`${p.date}-${idx}-${arr.length}`}
                x={xOf(origIdx)}
                y={height - 6}
                textAnchor="middle"
                className="fill-slate-500 text-[10px] font-mono"
              >
                {p.date.slice(0, 7)}
              </text>
            );
          })}
      </svg>
    </div>
  );
};

export const QuintileBarChart: React.FC<{ diagnostic: FactorDiagnostic }> = ({
  diagnostic,
}) => {
  const maxAbs = Math.max(
    10,
    ...diagnostic.quintileReturns.map((v) => Math.abs(v))
  );

  return (
    <div className="border border-slate-200 rounded-lg p-4 bg-white">
      <div className="mb-2">
        <div className="text-sm font-semibold text-slate-900 whitespace-nowrap truncate">
          {diagnostic.label}
        </div>
        <div className="text-xs font-mono tabular-nums text-slate-500 mt-0.5 whitespace-nowrap">
          IC {diagnostic.meanIC.toFixed(3)} · ICIR {diagnostic.icIR.toFixed(2)}
        </div>
      </div>
      <div className="space-y-1.5 mt-3">
        {diagnostic.quintileReturns.map((ret, i) => {
          const pctWidth = Math.min(100, (Math.abs(ret) / maxAbs) * 100);
          const positive = ret >= 0;
          return (
            <div key={i} className="flex items-center gap-2 text-xs font-mono tabular-nums">
              <span className="w-7 text-slate-500">Q{i + 1}</span>
              <div className="flex-1 h-4 bg-slate-100 rounded-xs overflow-hidden flex items-center">
                <div
                  className={`h-full ${
                    positive ? 'bg-blue-600' : 'bg-slate-400'
                  }`}
                  style={{ width: `${pctWidth}%` }}
                />
              </div>
              <span
                className={`w-16 text-right ${
                  positive ? 'text-emerald-700 font-medium' : 'text-red-600'
                }`}
              >
                {positive ? '+' : ''}
                {ret.toFixed(1)}%
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const FactorEvolutionChart: React.FC<{
  timeline: MlEvolutionSnapshot[];
}> = ({ timeline }) => {
  if (timeline.length < 2) return null;

  const width = 880;
  const height = 190;
  const padL = 44;
  const padR = 28;
  const padT = 14;
  const padB = 26;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const xOf = (i: number) =>
    padL + (i / Math.max(1, timeline.length - 1)) * plotW;
  const yOf = (v: number) => padT + (1 - Math.min(0.65, Math.max(0, v)) / 0.65) * plotH;

  const mkLine = (getter: (s: MlEvolutionSnapshot) => number) =>
    timeline
      .map(
        (s, i) =>
          `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(getter(s)).toFixed(1)}`
      )
      .join(' ');

  return (
    <div className="w-full overflow-hidden">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto select-none"
        data-testid="ml-evolution-svg"
      >
        {[0, 0.15, 0.30, 0.45, 0.60].map((v) => (
          <g key={v}>
            <line
              x1={padL}
              y1={yOf(v)}
              x2={width - padR}
              y2={yOf(v)}
              stroke="#e2e8f0"
              strokeDasharray="3 3"
            />
            <text
              x={padL - 6}
              y={yOf(v) + 3}
              textAnchor="end"
              className="fill-slate-500 text-[10px] font-mono"
            >
              {(v * 100).toFixed(0)}%
            </text>
          </g>
        ))}

        <path
          d={mkLine((s) => s.momWeight)}
          fill="none"
          stroke="#1d4ed8"
          strokeWidth={2}
        />
        <path
          d={mkLine((s) => s.flowWeight)}
          fill="none"
          stroke="#059669"
          strokeWidth={1.7}
        />
        <path
          d={mkLine((s) => s.lowVolWeight)}
          fill="none"
          stroke="#d97706"
          strokeWidth={1.7}
        />
        <path
          d={mkLine((s) => s.qualityWeight)}
          fill="none"
          stroke="#6366f1"
          strokeWidth={1.4}
          strokeDasharray="3 2"
        />

        {timeline
          .filter((_, idx) => idx % Math.max(1, Math.floor(timeline.length / 7)) === 0)
          .map((s, idx) => {
            const origIdx = timeline.indexOf(s);
            return (
              <text
                key={`${s.date}-${idx}`}
                x={xOf(origIdx)}
                y={height - 6}
                textAnchor="middle"
                className="fill-slate-500 text-[10px] font-mono"
              >
                {s.date.slice(0, 7)}
              </text>
            );
          })}
      </svg>
    </div>
  );
};

export const OosIcEvolutionChart: React.FC<{
  timeline: MlEvolutionSnapshot[];
  epochHistory: EpochIcPoint[];
  currentEpoch: number;
}> = ({ timeline, epochHistory, currentEpoch }) => {
  const [viewMode, setViewMode] = useState<'timeseries' | 'epochs'>('timeseries');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const width = 880;
  const height = 220;
  const padL = 54;
  const padR = 38;
  const padT = 18;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const improvedCount = timeline.filter((t) => t.nodeType === 'improved').length;
  const degradedCount = timeline.filter((t) => t.nodeType === 'degraded').length;

  const tsLayout = useMemo(() => {
    if (timeline.length < 2) {
      return {
        minV: -0.05,
        maxV: 0.1,
        mlPath: '',
        basePath: '',
        zeroY: padT + plotH / 2,
        yTicks: [] as Array<{ y: number; label: string }>,
        pts: [] as Array<{
          x: number;
          y: number;
          baseY: number;
          item: MlEvolutionSnapshot;
        }>,
      };
    }

    const vals = timeline.flatMap((t) => [t.rollingOosIc, t.baselineOosIc, 0]);
    const minV = Math.min(...vals) - 0.015;
    const maxV = Math.max(...vals) + 0.015;
    const span = Math.max(0.02, maxV - minV);

    const xOf = (i: number) =>
      padL + (i / Math.max(1, timeline.length - 1)) * plotW;
    const yOf = (v: number) => padT + (1 - (v - minV) / span) * plotH;

    const pts = timeline.map((item, i) => ({
      x: xOf(i),
      y: yOf(item.rollingOosIc),
      baseY: yOf(item.baselineOosIc),
      item,
    }));

    const mlPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
    const basePath = pts
      .map(
        (p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.baseY.toFixed(1)}`
      )
      .join(' ');

    const step = span / 4;
    const yTicks = [0, 1, 2, 3, 4].map((k) => {
      const v = minV + k * step;
      return { y: yOf(v), label: v.toFixed(3) };
    });

    return {
      minV,
      maxV,
      mlPath,
      basePath,
      zeroY: yOf(0),
      yTicks,
      pts,
    };
  }, [timeline, plotW, plotH]);

  const epochLayout = useMemo(() => {
    if (epochHistory.length === 0) {
      return {
        linePath: '',
        yTicks: [] as Array<{ y: number; label: string }>,
        pts: [] as Array<{ x: number; y: number; item: EpochIcPoint }>,
      };
    }
    const vals = epochHistory.map((e) => e.meanOosIc);
    const minV = Math.min(...vals) - 0.001;
    const maxV = Math.max(...vals) + 0.001;
    const span = Math.max(0.002, maxV - minV);

    const xOf = (i: number) =>
      epochHistory.length === 1
        ? padL + plotW / 2
        : padL + (i / (epochHistory.length - 1)) * plotW;
    const yOf = (v: number) => padT + (1 - (v - minV) / span) * plotH;

    const pts = epochHistory.map((item, i) => ({
      x: xOf(i),
      y: yOf(item.meanOosIc),
      item,
    }));

    const linePath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const v = minV + f * span;
      return { y: yOf(v), label: v.toFixed(4) };
    });

    return { linePath, yTicks, pts };
  }, [epochHistory, plotW, plotH]);

  const activeTs =
    hoverIdx !== null && tsLayout.pts[hoverIdx]
      ? tsLayout.pts[hoverIdx].item
      : timeline[timeline.length - 1];

  const activeEp =
    hoverIdx !== null && epochLayout.pts[hoverIdx]
      ? epochLayout.pts[hoverIdx].item
      : epochHistory[epochHistory.length - 1];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-slate-900">
            OOS (样本外) IC 演进时间序列与模型迭代改进节点 (Epoch {currentEpoch})
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
              性能显著改进节点 ({improvedCount} 处)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-full bg-red-600 inline-block" />
              风格切换回落 / 自适应纠偏节点 ({degradedCount} 处)
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-3 h-0.5 bg-slate-400 inline-block" />
              静态先验基线 OOS IC
            </span>
          </div>
        </div>

        <div
          className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200"
          role="group"
          aria-label="OOS IC视图切换"
        >
          <button
            type="button"
            onClick={() => {
              setViewMode('timeseries');
              setHoverIdx(null);
            }}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'timeseries'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            时间序列 (2015-2026)
          </button>
          <button
            type="button"
            onClick={() => {
              setViewMode('epochs');
              setHoverIdx(null);
            }}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              viewMode === 'epochs'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Epoch 演进轨迹 ({epochHistory.length})
          </button>
        </div>
      </div>

      {/* Live Readout Strip */}
      {viewMode === 'timeseries' && activeTs && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
          <span className="font-semibold text-slate-900">{activeTs.date}</span>
          <span>
            滚动26期(5d) OOS IC:{' '}
            <strong
              className={
                activeTs.rollingOosIc >= 0 ? 'text-blue-700' : 'text-red-600'
              }
            >
              {activeTs.rollingOosIc >= 0 ? '+' : ''}
              {activeTs.rollingOosIc.toFixed(4)}
            </strong>
          </span>
          <span>
            基线 IC:{' '}
            <strong className="text-slate-700">
              {activeTs.baselineOosIc >= 0 ? '+' : ''}
              {activeTs.baselineOosIc.toFixed(4)}
            </strong>
          </span>
          <span>
            ML 超额增益:{' '}
            <strong
              className={
                activeTs.icDelta >= 0 ? 'text-emerald-700' : 'text-red-600'
              }
            >
              {activeTs.icDelta >= 0 ? '+' : ''}
              {activeTs.icDelta.toFixed(4)}
            </strong>
          </span>
          <span className="font-sans text-slate-600">{activeTs.nodeNote}</span>
        </div>
      )}

      {viewMode === 'epochs' && activeEp && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
          <span className="font-semibold text-slate-900">{activeEp.label}</span>
          <span>
            全样本平均 OOS IC:{' '}
            <strong className="text-blue-700">
              {activeEp.meanOosIc.toFixed(4)}
            </strong>
          </span>
          <span>
            相对上轮变化:{' '}
            <strong
              className={
                activeEp.deltaIc >= 0 ? 'text-emerald-700' : 'text-red-600'
              }
            >
              {activeEp.deltaIc >= 0 ? '+' : ''}
              {(activeEp.deltaIc * 10000).toFixed(1)} bps
            </strong>
          </span>
          <span>
            Sharpe: <strong>{activeEp.sharpe.toFixed(2)}</strong>
          </span>
          <span className="font-sans text-slate-600">{activeEp.note}</span>
        </div>
      )}

      {/* Chart SVG */}
      <div className="w-full overflow-hidden">
        {viewMode === 'timeseries' ? (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none"
            data-testid="ml-oos-ic-svg"
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              if (tsLayout.pts.length === 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
              setHoverIdx(Math.round(norm * (tsLayout.pts.length - 1)));
            }}
          >
            {tsLayout.yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={width - padR}
                  y2={t.y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                />
                <text
                  x={padL - 6}
                  y={t.y + 3}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {t.label}
                </text>
              </g>
            ))}

            {/* Zero axis */}
            <line
              x1={padL}
              y1={tsLayout.zeroY}
              x2={width - padR}
              y2={tsLayout.zeroY}
              stroke="#cbd5e1"
              strokeWidth={1}
            />

            {/* Static baseline OOS IC */}
            <path
              d={tsLayout.basePath}
              fill="none"
              stroke="#94a3b8"
              strokeWidth={1.3}
              strokeDasharray="4 3"
            />

            {/* Adaptive ML OOS IC */}
            <path
              d={tsLayout.mlPath}
              fill="none"
              stroke="#1d4ed8"
              strokeWidth={2}
            />

            {/* Significant performance improvement (green) and pullback (red) markers */}
            {tsLayout.pts.map((p, idx) => {
              if (p.item.nodeType === 'neutral') return null;
              const isGreen = p.item.nodeType === 'improved';
              return (
                <circle
                  key={`${p.item.date}-${idx}`}
                  cx={p.x}
                  cy={p.y}
                  r={hoverIdx === idx ? 6 : 4.2}
                  fill={isGreen ? '#16a34a' : '#dc2626'}
                  stroke="#ffffff"
                  strokeWidth={1.5}
                  data-node-type={p.item.nodeType}
                />
              );
            })}

            {hoverIdx !== null && tsLayout.pts[hoverIdx] && (
              <line
                x1={tsLayout.pts[hoverIdx].x}
                y1={padT}
                x2={tsLayout.pts[hoverIdx].x}
                y2={padT + plotH}
                stroke="#334155"
                strokeWidth={1}
                strokeDasharray="2 2"
              />
            )}

            {tsLayout.pts
              .filter(
                (_, idx) =>
                  idx % Math.max(1, Math.floor(tsLayout.pts.length / 7)) === 0
              )
              .map((p, idx) => (
                <text
                  key={`${p.item.date}-x-${idx}`}
                  x={p.x}
                  y={height - 6}
                  textAnchor="middle"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {p.item.date.slice(0, 7)}
                </text>
              ))}
          </svg>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none"
            data-testid="ml-oos-ic-svg"
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              if (epochLayout.pts.length === 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
              setHoverIdx(Math.round(norm * (epochLayout.pts.length - 1)));
            }}
          >
            {epochLayout.yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={width - padR}
                  y2={t.y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                />
                <text
                  x={padL - 6}
                  y={t.y + 3}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {t.label}
                </text>
              </g>
            ))}

            <path
              d={epochLayout.linePath}
              fill="none"
              stroke="#1d4ed8"
              strokeWidth={2.2}
            />

            {epochLayout.pts.map((p, idx) => {
              const fill =
                p.item.nodeType === 'improved'
                  ? '#16a34a'
                  : p.item.nodeType === 'degraded'
                    ? '#dc2626'
                    : '#475569';
              return (
                <g key={p.item.epoch}>
                  <circle
                    cx={p.x}
                    cy={p.y}
                    r={hoverIdx === idx ? 6.5 : 5}
                    fill={fill}
                    stroke="#ffffff"
                    strokeWidth={1.6}
                  />
                  <text
                    x={p.x}
                    y={height - 6}
                    textAnchor="middle"
                    className="fill-slate-600 text-[10px] font-mono"
                  >
                    {p.item.label}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>

      {/* Compact Epoch Strip always visible for direct inspection */}
      <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2 pt-1 border-t border-slate-100">
        {epochHistory.map((ep) => (
          <div
            key={ep.epoch}
            className="text-xs font-mono tabular-nums border border-slate-200 rounded px-2.5 py-1.5 bg-white"
          >
            <div className="flex items-center justify-between">
              <span className="font-sans font-medium text-slate-700">
                {ep.label}
              </span>
              <span
                className={`w-2 h-2 rounded-full ${
                  ep.nodeType === 'improved'
                    ? 'bg-emerald-600'
                    : ep.nodeType === 'degraded'
                      ? 'bg-red-600'
                      : 'bg-slate-400'
                }`}
              />
            </div>
            <div className="font-semibold text-slate-900 mt-0.5">
              IC {ep.meanOosIc.toFixed(4)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

interface YearlyAttrPoint {
  year: string;
  totalRetPct: number;
  sectorStylePct: number;
  momentumPct: number;
  volControlPct: number;
}

export const CumulativeAttributionChart: React.FC<{
  cumulativeSeries: CumulativeAttributionPoint[];
}> = ({ cumulativeSeries }) => {
  const [chartMode, setChartMode] = useState<'cumulative' | 'yearly'>('cumulative');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const sampled = useMemo(() => {
    if (cumulativeSeries.length <= 260) return cumulativeSeries;
    const step = Math.ceil(cumulativeSeries.length / 260);
    const out: CumulativeAttributionPoint[] = [];
    for (let i = 0; i < cumulativeSeries.length; i += step) {
      out.push(cumulativeSeries[i]);
    }
    if (out[out.length - 1] !== cumulativeSeries[cumulativeSeries.length - 1]) {
      out.push(cumulativeSeries[cumulativeSeries.length - 1]);
    }
    return out;
  }, [cumulativeSeries]);

  const yearlyData = useMemo<YearlyAttrPoint[]>(() => {
    if (cumulativeSeries.length === 0) return [];
    const byYearEnd = new Map<string, CumulativeAttributionPoint>();
    for (const pt of cumulativeSeries) {
      byYearEnd.set(pt.date.slice(0, 4), pt);
    }

    const out: YearlyAttrPoint[] = [];
    let prevTotalPct = 0;
    let prevStylePct = 0;
    let prevMomPct = 0;
    let prevVolPct = 0;

    for (const [year, endPt] of Array.from(byYearEnd.entries()).sort()) {
      const prevNav = 1 + prevTotalPct / 100;
      const curNav = 1 + endPt.totalCumPct / 100;
      const totalRetPct = Number(((curNav / Math.max(0.05, prevNav) - 1) * 100).toFixed(2));

      // Compute incremental Carino-linked contribution within this calendar year
      const dStyleCum = endPt.sectorStyleCumPct - prevStylePct;
      const dMomCum = endPt.momentumCumPct - prevMomPct;
      const dVolCum = endPt.volControlCumPct - prevVolPct;
      const dTotalCum = endPt.totalCumPct - prevTotalPct;

      const scale =
        Math.abs(dTotalCum) > 0.05 ? totalRetPct / dTotalCum : 1 / Math.max(0.2, prevNav);
      const sectorStylePct = Number((dStyleCum * scale).toFixed(2));
      const momentumPct = Number((dMomCum * scale).toFixed(2));
      const volControlPct = Number((totalRetPct - sectorStylePct - momentumPct).toFixed(2));

      out.push({
        year,
        totalRetPct,
        sectorStylePct,
        momentumPct,
        volControlPct,
      });

      prevTotalPct = endPt.totalCumPct;
      prevStylePct = endPt.sectorStyleCumPct;
      prevMomPct = endPt.momentumCumPct;
      prevVolPct = endPt.volControlCumPct;
    }
    return out;
  }, [cumulativeSeries]);

  const width = 920;
  const height = 235;
  const padL = 52;
  const padR = 28;
  const padT = 16;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const cumLayout = useMemo(() => {
    if (sampled.length < 2) {
      return {
        minV: -10,
        maxV: 100,
        zeroY: padT + plotH * 0.9,
        yTicks: [] as Array<{ y: number; label: string }>,
        pts: [] as Array<{
          x: number;
          yTotal: number;
          yStyle: number;
          yMom: number;
          yVol: number;
          item: CumulativeAttributionPoint;
        }>,
        totalPath: '',
        stylePath: '',
        momPath: '',
        volPath: '',
      };
    }

    const vals = sampled.flatMap((p) => [
      p.totalCumPct,
      p.sectorStyleCumPct,
      p.momentumCumPct,
      p.volControlCumPct,
      0,
    ]);
    const minV = Math.min(...vals) - 4;
    const maxV = Math.max(...vals) + 6;
    const span = Math.max(10, maxV - minV);

    const xOf = (i: number) =>
      padL + (i / Math.max(1, sampled.length - 1)) * plotW;
    const yOf = (v: number) => padT + (1 - (v - minV) / span) * plotH;

    const pts = sampled.map((item, i) => ({
      x: xOf(i),
      yTotal: yOf(item.totalCumPct),
      yStyle: yOf(item.sectorStyleCumPct),
      yMom: yOf(item.momentumCumPct),
      yVol: yOf(item.volControlCumPct),
      item,
    }));

    const mk = (getter: (p: (typeof pts)[number]) => number) =>
      pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${getter(p).toFixed(1)}`)
        .join(' ');

    const step = span / 4;
    const yTicks = [0, 1, 2, 3, 4].map((k) => {
      const v = minV + k * step;
      return { y: yOf(v), label: `${v >= 0 ? '+' : ''}${v.toFixed(0)}%` };
    });

    return {
      minV,
      maxV,
      zeroY: yOf(0),
      yTicks,
      pts,
      totalPath: mk((p) => p.yTotal),
      stylePath: mk((p) => p.yStyle),
      momPath: mk((p) => p.yMom),
      volPath: mk((p) => p.yVol),
    };
  }, [sampled, plotW, plotH]);

  const yearlyLayout = useMemo(() => {
    if (yearlyData.length === 0) {
      return {
        zeroY: padT + plotH * 0.75,
        yTicks: [] as Array<{ y: number; label: string }>,
        groups: [] as Array<{
          year: string;
          cx: number;
          bars: Array<{ x: number; y: number; h: number; color: string }>;
          yTotalDot: number;
          item: YearlyAttrPoint;
        }>,
      };
    }

    const vals = yearlyData.flatMap((y) => [
      y.totalRetPct,
      y.sectorStylePct,
      y.momentumPct,
      y.volControlPct,
      0,
    ]);
    const minV = Math.min(-5, ...vals) - 2;
    const maxV = Math.max(15, ...vals) + 3;
    const span = Math.max(10, maxV - minV);
    const yOf = (v: number) => padT + (1 - (v - minV) / span) * plotH;
    const zeroY = yOf(0);

    const slotW = plotW / yearlyData.length;
    const barW = Math.max(5, Math.min(14, slotW * 0.22));
    const gap = Math.max(2, barW * 0.22);

    const groups = yearlyData.map((item, idx) => {
      const cx = padL + idx * slotW + slotW / 2;
      const mkBar = (val: number, offsetIdx: number, color: string) => {
        const x = cx + (offsetIdx - 1) * (barW + gap) - barW / 2;
        const yVal = yOf(val);
        return {
          x,
          y: Math.min(zeroY, yVal),
          h: Math.max(1.5, Math.abs(yVal - zeroY)),
          color,
        };
      };
      return {
        year: item.year,
        cx,
        bars: [
          mkBar(item.sectorStylePct, 0, '#4f46e5'),
          mkBar(item.momentumPct, 1, '#1d4ed8'),
          mkBar(item.volControlPct, 2, '#059669'),
        ],
        yTotalDot: yOf(item.totalRetPct),
        item,
      };
    });

    const step = span / 4;
    const yTicks = [0, 1, 2, 3, 4].map((k) => {
      const v = minV + k * step;
      return { y: yOf(v), label: `${v >= 0 ? '+' : ''}${v.toFixed(0)}%` };
    });

    return { zeroY, yTicks, groups };
  }, [yearlyData, plotW, plotH]);

  const activeCum =
    hoverIdx !== null && cumLayout.pts[hoverIdx]
      ? cumLayout.pts[hoverIdx].item
      : cumulativeSeries[cumulativeSeries.length - 1];

  const activeYear =
    hoverIdx !== null && yearlyLayout.groups[hoverIdx]
      ? yearlyLayout.groups[hoverIdx].item
      : yearlyData[yearlyData.length - 1];

  if (cumulativeSeries.length < 2) return null;

  return (
    <div className="pt-4 border-t border-slate-100 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-slate-900">
            策略累计收益三维实时分解曲线 (Carino 跨期精确归因 · 合计 = 策略累计收益)
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 flex flex-wrap items-center gap-4">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-slate-900 inline-block" />
              策略累计净收益
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-indigo-600 inline-block" />
              行业风格轮动
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-blue-700 inline-block" />
              动量因子择强
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-emerald-600 inline-block" />
              波动率控制与避险切换
            </span>
          </div>
        </div>

        <div
          className="flex items-center p-0.5 bg-slate-100 rounded-md border border-slate-200"
          role="group"
          aria-label="归因图表视图切换"
        >
          <button
            type="button"
            onClick={() => {
              setChartMode('cumulative');
              setHoverIdx(null);
            }}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              chartMode === 'cumulative'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            累计归因曲线
          </button>
          <button
            type="button"
            onClick={() => {
              setChartMode('yearly');
              setHoverIdx(null);
            }}
            className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
              chartMode === 'yearly'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            分年柱状拆解
          </button>
        </div>
      </div>

      {/* Live Numeric Readout Strip */}
      {chartMode === 'cumulative' && activeCum && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-mono tabular-nums text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
          <span className="font-semibold text-slate-900">{activeCum.date}</span>
          <span>
            策略累计总收益:{' '}
            <strong className={activeCum.totalCumPct >= 0 ? 'text-slate-900' : 'text-red-600'}>
              {activeCum.totalCumPct >= 0 ? '+' : ''}
              {activeCum.totalCumPct.toFixed(2)}%
            </strong>
          </span>
          <span>
            行业风格:{' '}
            <strong className="text-indigo-700">
              {activeCum.sectorStyleCumPct >= 0 ? '+' : ''}
              {activeCum.sectorStyleCumPct.toFixed(2)}%
            </strong>
          </span>
          <span>
            动量因子:{' '}
            <strong className="text-blue-700">
              {activeCum.momentumCumPct >= 0 ? '+' : ''}
              {activeCum.momentumCumPct.toFixed(2)}%
            </strong>
          </span>
          <span>
            波动率控制:{' '}
            <strong className="text-emerald-700">
              {activeCum.volControlCumPct >= 0 ? '+' : ''}
              {activeCum.volControlCumPct.toFixed(2)}%
            </strong>
          </span>
        </div>
      )}

      {chartMode === 'yearly' && activeYear && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs font-mono tabular-nums text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
          <span className="font-semibold text-slate-900">{activeYear.year} 年度</span>
          <span>
            年度总收益:{' '}
            <strong className={activeYear.totalRetPct >= 0 ? 'text-slate-900' : 'text-red-600'}>
              {activeYear.totalRetPct >= 0 ? '+' : ''}
              {activeYear.totalRetPct.toFixed(2)}%
            </strong>
          </span>
          <span>
            行业风格:{' '}
            <strong className="text-indigo-700">
              {activeYear.sectorStylePct >= 0 ? '+' : ''}
              {activeYear.sectorStylePct.toFixed(2)}%
            </strong>
          </span>
          <span>
            动量因子:{' '}
            <strong className="text-blue-700">
              {activeYear.momentumPct >= 0 ? '+' : ''}
              {activeYear.momentumPct.toFixed(2)}%
            </strong>
          </span>
          <span>
            波动率控制:{' '}
            <strong className="text-emerald-700">
              {activeYear.volControlPct >= 0 ? '+' : ''}
              {activeYear.volControlPct.toFixed(2)}%
            </strong>
          </span>
        </div>
      )}

      <div className="w-full overflow-hidden">
        {chartMode === 'cumulative' ? (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none"
            data-testid="ml-cumulative-attribution-svg"
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              if (cumLayout.pts.length === 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const norm = Math.max(0, Math.min(1, (relX - padL) / plotW));
              setHoverIdx(Math.round(norm * (cumLayout.pts.length - 1)));
            }}
          >
            {cumLayout.yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={width - padR}
                  y2={t.y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                />
                <text
                  x={padL - 8}
                  y={t.y + 3}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {t.label}
                </text>
              </g>
            ))}

            <line
              x1={padL}
              y1={cumLayout.zeroY}
              x2={width - padR}
              y2={cumLayout.zeroY}
              stroke="#cbd5e1"
              strokeWidth={1}
            />

            <path d={cumLayout.stylePath} fill="none" stroke="#4f46e5" strokeWidth={1.8} />
            <path d={cumLayout.momPath} fill="none" stroke="#1d4ed8" strokeWidth={1.8} />
            <path d={cumLayout.volPath} fill="none" stroke="#059669" strokeWidth={1.8} />
            <path d={cumLayout.totalPath} fill="none" stroke="#0f172a" strokeWidth={2.2} />

            {hoverIdx !== null && cumLayout.pts[hoverIdx] && (
              <g>
                <line
                  x1={cumLayout.pts[hoverIdx].x}
                  y1={padT}
                  x2={cumLayout.pts[hoverIdx].x}
                  y2={padT + plotH}
                  stroke="#334155"
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
                <circle cx={cumLayout.pts[hoverIdx].x} cy={cumLayout.pts[hoverIdx].yTotal} r={4} fill="#0f172a" />
                <circle cx={cumLayout.pts[hoverIdx].x} cy={cumLayout.pts[hoverIdx].yStyle} r={3.5} fill="#4f46e5" />
                <circle cx={cumLayout.pts[hoverIdx].x} cy={cumLayout.pts[hoverIdx].yMom} r={3.5} fill="#1d4ed8" />
                <circle cx={cumLayout.pts[hoverIdx].x} cy={cumLayout.pts[hoverIdx].yVol} r={3.5} fill="#059669" />
              </g>
            )}

            {cumLayout.pts
              .filter((_, idx) => idx % Math.max(1, Math.floor(cumLayout.pts.length / 7)) === 0)
              .map((p, idx) => (
                <text
                  key={`${p.item.date}-${idx}`}
                  x={p.x}
                  y={height - 6}
                  textAnchor="middle"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {p.item.date.slice(0, 7)}
                </text>
              ))}
          </svg>
        ) : (
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto select-none"
            data-testid="ml-yearly-attribution-svg"
            onMouseLeave={() => setHoverIdx(null)}
            onMouseMove={(e) => {
              if (yearlyLayout.groups.length === 0) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const relX = ((e.clientX - rect.left) / rect.width) * width;
              const norm = Math.max(0, Math.min(0.999, (relX - padL) / plotW));
              setHoverIdx(Math.floor(norm * yearlyLayout.groups.length));
            }}
          >
            {yearlyLayout.yTicks.map((t, i) => (
              <g key={i}>
                <line
                  x1={padL}
                  y1={t.y}
                  x2={width - padR}
                  y2={t.y}
                  stroke="#e2e8f0"
                  strokeDasharray="3 3"
                />
                <text
                  x={padL - 8}
                  y={t.y + 3}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px] font-mono"
                >
                  {t.label}
                </text>
              </g>
            ))}

            <line
              x1={padL}
              y1={yearlyLayout.zeroY}
              x2={width - padR}
              y2={yearlyLayout.zeroY}
              stroke="#94a3b8"
              strokeWidth={1}
            />

            {yearlyLayout.groups.map((g, idx) => (
              <g key={g.year}>
                {hoverIdx === idx && (
                  <rect
                    x={g.cx - 28}
                    y={padT}
                    width={56}
                    height={plotH}
                    fill="#f1f5f9"
                    rx={3}
                  />
                )}
                {g.bars.map((b, bi) => (
                  <rect
                    key={bi}
                    x={b.x}
                    y={b.y}
                    width={Math.max(4, Math.min(14, (plotW / yearlyLayout.groups.length) * 0.22))}
                    height={b.h}
                    fill={b.color}
                    fillOpacity={0.9}
                    rx={1}
                  />
                ))}
                <circle
                  cx={g.cx}
                  cy={g.yTotalDot}
                  r={3.5}
                  fill="#0f172a"
                  stroke="#ffffff"
                  strokeWidth={1.2}
                />
                <text
                  x={g.cx}
                  y={height - 6}
                  textAnchor="middle"
                  className="fill-slate-600 text-[10px] font-mono"
                >
                  {g.year}
                </text>
              </g>
            ))}
          </svg>
        )}
      </div>
    </div>
  );
};

export const MarketEnvironmentChart: React.FC<{
  series: EquityPoint[];
  alertThreshold: number;
  convergenceEnabled: boolean;
}> = ({ series, alertThreshold, convergenceEnabled }) => {
  const chartData = useMemo(() => {
    if (series.length === 0) return [];
    const targetPts = 210;
    const step = Math.max(1, Math.ceil(series.length / targetPts));
    const sampled: Array<{
      date: string;
      shortDate: string;
      choppyIndex: number;
      volumeDecay: number;
      momDecay: number;
      trendTangle: number;
      volatilityNoise: number;
      equityExposurePct: number;
      alertActive: boolean;
    }> = [];

    for (let i = 0; i < series.length; i += step) {
      const end = Math.min(series.length, i + step);
      let peakPt = series[i];
      for (let k = i + 1; k < end; k++) {
        if (series[k].choppyIndex > peakPt.choppyIndex) peakPt = series[k];
      }
      sampled.push({
        date: peakPt.date,
        shortDate: peakPt.date.slice(0, 7),
        choppyIndex: Number(peakPt.choppyIndex.toFixed(1)),
        volumeDecay: Number(peakPt.choppyVolumeDecay.toFixed(1)),
        momDecay: Number(peakPt.choppyMomDecay.toFixed(1)),
        trendTangle: Number(peakPt.choppyTrendTangle.toFixed(1)),
        volatilityNoise: Number(peakPt.choppyVolatilityNoise.toFixed(1)),
        equityExposurePct: Number((peakPt.equityExposure * 100).toFixed(1)),
        alertActive: peakPt.choppyIndex >= alertThreshold,
      });
    }
    const last = series[series.length - 1];
    if (sampled[sampled.length - 1]?.date !== last.date) {
      sampled.push({
        date: last.date,
        shortDate: last.date.slice(0, 7),
        choppyIndex: Number(last.choppyIndex.toFixed(1)),
        volumeDecay: Number(last.choppyVolumeDecay.toFixed(1)),
        momDecay: Number(last.choppyMomDecay.toFixed(1)),
        trendTangle: Number(last.choppyTrendTangle.toFixed(1)),
        volatilityNoise: Number(last.choppyVolatilityNoise.toFixed(1)),
        equityExposurePct: Number((last.equityExposure * 100).toFixed(1)),
        alertActive: last.choppyIndex >= alertThreshold,
      });
    }
    return sampled;
  }, [series, alertThreshold]);

  return (
    <div className="h-[235px] w-full" data-testid="market-env-chart">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={chartData}
          margin={{ top: 10, right: 16, left: 0, bottom: 2 }}
        >
          <defs>
            <linearGradient id="choppyFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%" stopColor="#d97706" stopOpacity={0.22} />
              <stop offset="95%" stopColor="#d97706" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
          <XAxis
            dataKey="shortDate"
            minTickGap={36}
            tick={{ fontSize: 11, fill: '#64748b' }}
            axisLine={{ stroke: '#cbd5e1' }}
            tickLine={false}
          />
          <YAxis
            domain={[0, 100]}
            ticks={[0, 25, 50, 75, 100]}
            tick={{ fontSize: 11, fill: '#64748b' }}
            axisLine={false}
            tickLine={false}
            width={34}
          />
          <ReferenceLine
            y={alertThreshold}
            stroke="#dc2626"
            strokeDasharray="4 3"
          />
          <Tooltip
            contentStyle={{
              backgroundColor: '#ffffff',
              borderColor: '#e2e8f0',
              borderRadius: '6px',
              fontSize: '12px',
              boxShadow: '0 2px 8px rgba(15, 23, 42, 0.08)',
            }}
            labelFormatter={(_label, payload) => {
              const row = payload?.[0]?.payload as
                | { date?: string; alertActive?: boolean }
                | undefined;
              if (!row?.date) return '';
              return `${row.date} · ${row.alertActive ? (convergenceEnabled ? '触发震荡警报（已收敛仓位）' : '触发震荡警报') : '常规环境'}`;
            }}
            formatter={(value: unknown, name: unknown) => {
              const num = Number(value ?? 0);
              if (name === 'choppyIndex') {
                return [`${num.toFixed(1)} 分`, '多因子震荡指数'];
              }
              return [`${num.toFixed(1)}%`, '权益仓位'];
            }}
          />
          <Area
            type="monotone"
            dataKey="choppyIndex"
            stroke="#d97706"
            strokeWidth={1.8}
            fill="url(#choppyFill)"
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="equityExposurePct"
            stroke="#059669"
            strokeWidth={1.4}
            strokeOpacity={0.75}
            dot={false}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
};




