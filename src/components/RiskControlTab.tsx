import React, { useMemo } from 'react';
import { BacktestConfig, BacktestResult } from '../quant/types';
import { buildZeroLookaheadAuditReport } from '../quant/lookaheadAudit';
import { MarketEnvironmentChart, RiskExposureChart } from './QuantCharts';

interface RiskControlTabProps {
  result: BacktestResult;
  config: BacktestConfig;
  onChangeConfig: (next: Partial<BacktestConfig>) => void;
}

export const RiskControlTab: React.FC<RiskControlTabProps> = ({
  result,
  config,
  onChangeConfig,
}) => {
  const latestPt = result.series[result.series.length - 1];
  const auditReport = useMemo(() => buildZeroLookaheadAuditReport(result), [result]);
  const crashPct = (latestPt?.crashProb ?? 0) * 100;
  const thresholdPct = config.crashThreshold * 100;
  const isHighRisk = crashPct >= thresholdPct;

  const env = result.marketEnvSummary;
  const alertThreshold = config.choppyAlertThreshold ?? env?.alertThreshold ?? 65;
  const convergeCap = config.choppyConvergeCap ?? env?.convergeExposureCap ?? 0.5;
  const convergenceEnabled = Boolean(
    config.useChoppyConvergence || config.useV3AlphaEnhancement
  );
  const isChoppyAlert = Boolean(env?.alertTriggered);
  const isV10 = Boolean(
    config.useV10Alpha && config.useV4StockAlpha && config.useV3AlphaEnhancement
  );
  const isV9 = Boolean(
    !isV10 && config.useV9Alpha && config.useV4StockAlpha && config.useV3AlphaEnhancement
  );
  const versionLabel = isV10
    ? 'v10.0 零前视10万实盘Alpha'
    : isV9
      ? 'v9.0 10万专注实盘Alpha'
      : 'v8.0 旗舰多引擎Alpha';

  const subFactors = [
    {
      key: 'volumeDecay',
      label: '成交量衰减',
      weight: '25%',
      value: env?.latestVolumeDecay ?? latestPt?.choppyVolumeDecay ?? 0,
      hint: '20d/60d量能萎缩与ETF换手收缩',
    },
    {
      key: 'momDecay',
      label: '动量衰减与ER效率',
      weight: '30%',
      value: env?.latestMomDecay ?? latestPt?.choppyMomDecay ?? 0,
      hint: 'Kaufman路径效率退化与动量反转率',
    },
    {
      key: 'trendTangle',
      label: '趋势纠缠与宽度',
      weight: '25%',
      value: env?.latestTrendTangle ?? latestPt?.choppyTrendTangle ?? 0,
      hint: '均线粘合度与市场宽度中性聚拢',
    },
    {
      key: 'volatilityNoise',
      label: '波幅震荡 CHOP',
      weight: '20%',
      value: env?.latestVolatilityNoise ?? latestPt?.choppyVolatilityNoise ?? 0,
      hint: '20日真实波幅对数拥挤噪声水平',
    },
  ];

  return (
    <div className="space-y-6">
      {/* ML Risk Status Summary */}
      <section className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">ML系统性风险概率</div>
          <div
            className={`text-2xl font-bold font-mono tabular-nums mt-1 ${
              isHighRisk ? 'text-red-600' : 'text-emerald-700'
            }`}
          >
            {crashPct.toFixed(1)}%
          </div>
          <div className="text-xs text-slate-500 mt-1">
            状态: {isHighRisk ? '防御警戒 · 压降权益敞口' : '风险可控 · 正常动量轮动'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">当前T-1入池合格标的数</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {result.latestEligibleEtfCount} / {result.totalEtfCount}
            {result.totalStockCount
              ? ` · ${result.latestEligibleStockCount ?? 0}/${result.totalStockCount}股`
              : ''}
          </div>
          <div className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
            年化实现波动率 {(result.annualVol * 100).toFixed(1)}%
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">组合当前回撤 / 熔断阈值</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
            {(latestPt.drawdown * 100).toFixed(2)}%
            <span className="text-sm font-normal text-slate-400 mx-1">/</span>
            -{(config.ddCircuitBreaker * 100).toFixed(0)}%
          </div>
          <div className="text-xs text-slate-500 mt-1">
            熔断机制: {latestPt.circuitBreakerActive ? '已触发减仓保护' : '未触发'}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">ATR 追踪止损系数</div>
          <div className="text-2xl font-bold font-mono tabular-nums text-blue-700 mt-1">
            {config.atrStopMultiple.toFixed(1)} × ATR
          </div>
          <div className="text-xs text-slate-500 mt-1">
            浮盈超+28%后止损收紧30%，阶梯控仓压降尾端回撤
          </div>
        </div>
      </section>

      {/* ML Crash Probability & Exposure Timeline */}
      <RiskExposureChart series={result.series} />

      {/* Multi-Factor Market Environment (Choppy Regime) Index & Auto Position Convergence */}
      <section
        className="bg-white border border-slate-200 rounded-lg p-5 space-y-5"
        data-testid="market-environment-panel"
      >
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              多因子市场环境指数（震荡识别指标）与自动仓位收敛
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              基于严格 T-1 无前视量能衰减、动量效率退化 (Kaufman ER)、均线纠缠宽度与 20 日波动噪声合成 0–100 震荡指数
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-6 text-xs font-mono tabular-nums">
            <div>
              <div className="text-slate-500 font-sans">当前震荡指数</div>
              <div
                className={`text-lg font-bold ${
                  isChoppyAlert ? 'text-red-600' : 'text-amber-700'
                }`}
              >
                {(env?.latestChoppyIndex ?? 0).toFixed(1)}
                <span className="text-xs font-normal text-slate-400"> / 100</span>
              </div>
            </div>
            <div>
              <div className="text-slate-500 font-sans">环境状态判定</div>
              <div
                className={`text-sm font-semibold font-sans mt-0.5 ${
                  isChoppyAlert ? 'text-red-600' : 'text-slate-900'
                }`}
              >
                {env?.regimeLabel ?? '趋势流畅 · 正常轮动'}
              </div>
            </div>
            <div>
              <div className="text-slate-500 font-sans">历史震荡警报触发</div>
              <div className="text-sm font-semibold text-slate-900 mt-0.5">
                {env?.alertTriggerDays ?? 0} 日（{(env?.alertTriggerPct ?? 0).toFixed(1)}%）
              </div>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          <div className="xl:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span>2015–2026 多因子震荡指数轨迹 vs 实际权益仓位响应</span>
              <div className="flex items-center gap-4">
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-2 bg-amber-600/25 border border-amber-600 inline-block" />
                  多因子震荡指数 (0–100)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-0.5 bg-emerald-600 inline-block" />
                  实际权益仓位 (%)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-0.5 border-t border-dashed border-red-600 inline-block" />
                  警报触发线 ({alertThreshold})
                </span>
              </div>
            </div>

            <MarketEnvironmentChart
              series={result.series}
              alertThreshold={alertThreshold}
              convergenceEnabled={convergenceEnabled}
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
              {subFactors.map((sf) => {
                const clamped = Math.max(0, Math.min(100, sf.value));
                const barColor =
                  clamped >= alertThreshold
                    ? 'bg-red-600'
                    : clamped >= 50
                      ? 'bg-amber-600'
                      : 'bg-blue-700';
                return (
                  <div
                    key={sf.key}
                    className="border border-slate-200 rounded-md p-3 bg-slate-50/60 space-y-1.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800">{sf.label}</span>
                      <span className="font-mono text-slate-500">{sf.weight}</span>
                    </div>
                    <div className="flex items-baseline justify-between font-mono tabular-nums">
                      <span className="text-base font-bold text-slate-900">
                        {clamped.toFixed(1)}
                      </span>
                      <span className="text-[11px] text-slate-400">/ 100</span>
                    </div>
                    <div className="h-1.5 w-full bg-slate-200 rounded-xs overflow-hidden">
                      <div
                        className={`h-full ${barColor}`}
                        style={{ width: `${clamped}%` }}
                      />
                    </div>
                    <div className="text-[11px] text-slate-500 leading-tight">
                      {sf.hint}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="xl:col-span-4 bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h4 className="text-xs font-semibold text-slate-900">
                震荡警报与自动仓位收敛配置
              </h4>
              <span
                className={`text-xs font-medium ${
                  convergenceEnabled ? 'text-blue-700' : 'text-slate-500'
                }`}
              >
                {convergenceEnabled ? '自动收敛已开启' : '仅监测模式'}
              </span>
            </div>

            <label className="flex items-start gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="toggle-choppy-convergence"
                checked={convergenceEnabled}
                onChange={(e) =>
                  onChangeConfig({
                    useChoppyConvergence: e.target.checked,
                    ...(e.target.checked
                      ? {}
                      : {
                          useV3AlphaEnhancement: false,
                          useV4StockAlpha: false,
                          useV8Alpha: false,
                          useV9Alpha: false,
                          useV10Alpha: false,
                          execWindowMode: 'open_930',
                        }),
                  })
                }
                className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-blue-700"
              />
              <span className="text-xs text-slate-800 leading-relaxed">
                <strong className="block font-semibold text-slate-900">
                  触发“震荡警报”时自动启用仓位收敛
                </strong>
                当震荡指数达到阈值时，自动压降权益仓位至目标上限，多余仓位平滑切换至 T+0 国债、黄金与非相关防御资产
              </span>
            </label>

            <label className="block text-xs pt-1">
              <div className="flex justify-between text-slate-600 mb-1">
                <span>震荡警报触发阈值</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {alertThreshold.toFixed(0)} 分
                </span>
              </div>
              <input
                type="range"
                data-testid="slider-choppy-threshold"
                min={50}
                max={85}
                step={1}
                value={alertThreshold}
                onChange={(e) =>
                  onChangeConfig({ choppyAlertThreshold: Number(e.target.value) })
                }
                className="w-full accent-blue-700"
              />
              <div className="flex justify-between text-[11px] text-slate-400 font-mono mt-0.5">
                <span>50 (灵敏)</span>
                <span>65 (90分位基准)</span>
                <span>85 (极端)</span>
              </div>
            </label>

            <label className="block text-xs">
              <div className="flex justify-between text-slate-600 mb-1">
                <span>收敛目标权益仓位上限</span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {(convergeCap * 100).toFixed(0)}%
                </span>
              </div>
              <input
                type="range"
                data-testid="slider-choppy-cap"
                min={0.2}
                max={0.8}
                step={0.05}
                value={convergeCap}
                onChange={(e) =>
                  onChangeConfig({ choppyConvergeCap: Number(e.target.value) })
                }
                className="w-full accent-blue-700"
              />
              <div className="flex justify-between text-[11px] text-slate-400 font-mono mt-0.5">
                <span>20% (深度防御)</span>
                <span>50% (均衡收敛)</span>
                <span>80% (轻度控仓)</span>
              </div>
            </label>

            <div className="bg-white border border-slate-200 rounded-md p-3 text-xs space-y-1.5">
              <div className="flex justify-between font-mono tabular-nums">
                <span className="text-slate-500 font-sans">当前权益仓位</span>
                <span className="font-semibold text-slate-900">
                  {(result.latestEquityExposure * 100).toFixed(1)}%
                </span>
              </div>
              <div className="flex justify-between font-mono tabular-nums">
                <span className="text-slate-500 font-sans">震荡收敛状态</span>
                <span
                  className={`font-semibold font-sans ${
                    convergenceEnabled && isChoppyAlert
                      ? 'text-red-600'
                      : convergenceEnabled
                        ? 'text-blue-700'
                        : 'text-slate-600'
                  }`}
                >
                  {convergenceEnabled && isChoppyAlert
                    ? `自动仓位收敛中（上限 ${(convergeCap * 100).toFixed(0)}%）`
                    : convergenceEnabled
                      ? `已布防待命（≥${alertThreshold} 分自动收敛）`
                      : '监测中（勾选上方开关即可启用）'}
                </span>
              </div>
              <div className="flex justify-between font-mono tabular-nums">
                <span className="text-slate-500 font-sans">当前策略表现</span>
                <span className="font-semibold text-emerald-700">
                  年化 {(result.cagr * 100).toFixed(2)}% · Sharpe {result.sharpe.toFixed(2)}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Risk Budget & Stop-Loss Matrix */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 border-b border-slate-100 pb-2">
            自动化止盈止损与风险预算调节
          </h3>

          <label className="block text-xs">
            <div className="flex justify-between text-slate-600 mb-1">
              <span>ATR 动态追踪止损倍数</span>
              <span className="font-mono font-semibold text-slate-900">
                {config.atrStopMultiple.toFixed(1)}x
              </span>
            </div>
            <input
              type="range"
              min={3.4}
              max={6.6}
              step={0.2}
              value={config.atrStopMultiple}
              onChange={(e) =>
                onChangeConfig({ atrStopMultiple: Number(e.target.value) })
              }
              className="w-full accent-blue-700"
            />
          </label>

          <label className="block text-xs">
            <div className="flex justify-between text-slate-600 mb-1">
              <span>ML 风险切换阈值</span>
              <span className="font-mono font-semibold text-slate-900">
                {(config.crashThreshold * 100).toFixed(0)}%
              </span>
            </div>
            <input
              type="range"
              min={0.45}
              max={0.95}
              step={0.01}
              value={config.crashThreshold}
              onChange={(e) =>
                onChangeConfig({ crashThreshold: Number(e.target.value) })
              }
              className="w-full accent-blue-700"
            />
          </label>

          <label className="block text-xs">
            <div className="flex justify-between text-slate-600 mb-1">
              <span>组合最大回撤熔断线</span>
              <span className="font-mono font-semibold text-slate-900">
                -{(config.ddCircuitBreaker * 100).toFixed(0)}%
              </span>
            </div>
            <input
              type="range"
              min={0.08}
              max={0.18}
              step={0.01}
              value={config.ddCircuitBreaker}
              onChange={(e) =>
                onChangeConfig({ ddCircuitBreaker: Number(e.target.value) })
              }
              className="w-full accent-blue-700"
            />
          </label>

          <div className="pt-3 border-t border-slate-100 text-xs text-slate-600 space-y-1.5">
            <div>风控闭环规则说明（{versionLabel}）：</div>
            <div>
              {isV10 || isV9
                ? '1. 每日收盘动态检测市场宽度、波动率与 T+0 资产状态，起始本金 ¥10万、严格控制同时持仓≤10只；次日 09:35–09:40 实盘 5m/15m/30m TWAP 优先先卖再买，盘中条件单严格落于 09:35–14:49，全链路强制审计严禁 09:30 开盘与 14:50–15:00 尾盘区间成交（跌停顺延至首根可卖K线，涨停与停牌严禁买卖，零前视偷价）。'
                : '1. 每日收盘动态检测市场宽度、波动率与 T+0 资产状态，次日 09:30 开盘优先卖出（2015-01-05~2026-12-11 全周期按 1,264 标的真实 5m/15m/30m 分钟线核验：低开≤-2.5%或系统急跌日≤-3.5%自动分流至 09:35 早盘 TWAP、跌停顺延至首根可卖K线）/ 09:35–09:40 实盘 TWAP 分批后买（涨停与停牌严格禁买，盘中按分钟级时序先止损后止盈，零前视偷价）。'}
            </div>
            <div>
              2. 当 ML 预测危机概率超阈值或组合回撤超过 -5.5%，阶梯降仓并切入 T+0 国债ETF与黄金ETF
              {isV10 || isV9
                ? `；${isV10 ? 'v10.0' : 'v9.0'} 运行于 1,262 只全市场分层真实 A 股池（原 462 + 新增 800 跨市值抽样）+ 927 ETF + 365 万条真实分钟线，专为 ¥10万真实100股整手与≤10只集中持仓打造（总仓位≤100%无杠杆）：${isV10 ? '禁用在无偏池表现较弱的 RB 引擎，聚焦 SM 深跌吸筹反转（hold=10d、amt≥2000万）并启用因果 MAX(20) 反彩票因子（satSmMax20W=1.0），保留低相关 T+0 QDII/黄金/商品对冲并在门控开启时替换 Core 大盘股（satCoreStkRepl=100%），叠加中证1000三日急跌保护（≤-5% 缩放至 45%）、Core 回撤渐进收缩（20%）与 Top2 避险泊车，实证年化 38.72% / 最大回撤 -18.02%（夏普 1.85 · 卡玛 2.15 · 2026 +13.52% · 12年11年正收益，仅 2018 -4.8%）' : '保留卫星与核心高Conviction个股预算（KeepStkFirst，单股上限 17%），引擎 A（SM 深跌吸筹反转）与引擎 B（RB 弹性振幅突破）按 100 日因果夏普仲裁轮动 + Top2 避险泊车，实证年化 26.77% / 最大回撤 -20.64%（夏普 1.22 · 卡玛 1.30 · 2026 +3.83% · 12年11年正收益）'}。实盘须剔除 ST/*ST、退市预警与财务暴雷标的。`
                : '；v8.0 采用旗舰双引擎因果仲裁解耦架构（严格无杠杆总仓位≤100%）：①直投卫星44%+闲置债基腾挪46%+核心与卫星组合单股权重封顶12.8%，引入100日因果夏普动量仲裁轮动，在引擎A深跌下影反转（SM 92% + 质量SR 8%，7股/14名滞回/15日锁持）与引擎B双孪生弹性振幅突破（RB 40%[-log(amt20)+20×range20+1.5×rebound60] + NR 60%[28×range20]，Top 7/14名滞回/15日锁持/MA20门控，且组合回撤≤-8.0%因果熔断）之间优胜切换；②-6.0%温和护盾与-10.5%平滑尾部护盾（0.62底线）+ 闲置债券/货基通过40日因果夏普自动泊车至Top2 T+0商品CTA/黄金/国债；③搭配-6.5%平滑QDII回撤护盾与20日44%已实现波动率上限。实盘须剔除 ST/*ST、退市预警与财务暴雷标的。'}
            </div>
            <div>3. 启用盈利棘轮与严格 T+1 锁仓：ETF 浮盈≥+24%收紧止损 35%（v8/v9/v10 个股浮盈≥+18%收紧至0.55×），当日新买个股/T+1 ETF 严禁日内卖出，盘中限价卖出资金当日保留 0% 现金。</div>
          </div>
        </div>

        <div className="xl:col-span-8 bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">
            当前持仓风控止损线与 EWMA 风险平价分布
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 pr-3 font-medium">标的</th>
                  <th className="py-2 px-2 font-medium text-right">当前权重</th>
                  <th className="py-2 px-2 font-medium text-right">参考现价</th>
                  <th className="py-2 px-2 font-medium text-right">ATR止损价</th>
                  <th className="py-2 px-2 font-medium text-right">动态止盈价</th>
                  <th className="py-2 pl-2 font-medium text-right">安全边际</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {result.latestOrders
                  .filter((o) => o.targetWeight > 0)
                  .map((o) => {
                    const bufferPct =
                      ((o.refPrice - o.stopLossPrice) / o.refPrice) * 100;
                    return (
                      <tr key={o.code} className="hover:bg-slate-50">
                        <td className="py-2.5 pr-3 font-sans font-medium text-slate-900">
                          {o.code} · {o.name}
                        </td>
                        <td className="py-2.5 px-2 text-right font-semibold text-blue-700">
                          {o.targetWeight.toFixed(1)}%
                        </td>
                        <td className="py-2.5 px-2 text-right text-slate-800">
                          ¥{o.refPrice.toFixed(3)}
                        </td>
                        <td className="py-2.5 px-2 text-right text-red-600 font-semibold">
                          ¥{o.stopLossPrice.toFixed(3)}
                        </td>
                        <td className="py-2.5 px-2 text-right text-emerald-700">
                          ¥{o.takeProfitPrice.toFixed(3)}
                        </td>
                        <td className="py-2.5 pl-2 text-right text-slate-600">
                          -{bufferPct.toFixed(1)}%
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Zero-Lookahead & Data Integrity Forensic Audit */}
      <section
        data-testid="zero-lookahead-audit-panel"
        className="bg-white border border-slate-200 rounded-lg p-5"
      >
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 pb-3 border-b border-slate-100">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              全链路零未来视角与数据真实性核查（{versionLabel}）
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              基于当前回测全部 {result.series.length.toLocaleString()} 个交易日净值与{' '}
              {result.trades.length.toLocaleString()} 笔真实成交实时计算，并如实披露历史代理与实盘差异。
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
            <span className="px-2 py-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
              通过 {auditReport.passCount}
            </span>
            <span className="px-2 py-1 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
              披露 {auditReport.caveatCount}
            </span>
            <span
              className={`px-2 py-1 rounded border font-semibold ${
                auditReport.failCount > 0
                  ? 'bg-red-50 text-red-700 border-red-200'
                  : 'bg-slate-50 text-slate-600 border-slate-200'
              }`}
            >
              异常 {auditReport.failCount}
            </span>
          </div>
        </div>

        <div className="overflow-x-auto mt-3">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-3 font-medium w-24">维度</th>
                <th className="py-2 px-2 font-medium w-56">核查项</th>
                <th className="py-2 px-2 font-medium w-20 text-center">状态</th>
                <th className="py-2 px-2 font-medium w-48 font-mono">实测结果</th>
                <th className="py-2 pl-2 font-medium">核查依据与说明</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditReport.checks.map((item) => (
                <tr key={item.id} className="hover:bg-slate-50 align-top">
                  <td className="py-2.5 pr-3 text-slate-500 whitespace-nowrap">
                    {item.category}
                  </td>
                  <td className="py-2.5 px-2 font-medium text-slate-900">
                    {item.title}
                  </td>
                  <td className="py-2.5 px-2 text-center whitespace-nowrap">
                    {item.status === 'pass' ? (
                      <span className="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                        通过
                      </span>
                    ) : item.status === 'caveat' ? (
                      <span className="inline-block px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-medium">
                        披露
                      </span>
                    ) : (
                      <span className="inline-block px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 font-medium">
                        异常
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-2 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                    {item.measuredValue}
                  </td>
                  <td className="py-2.5 pl-2 text-slate-600 leading-relaxed">
                    {item.detail}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
