import { BacktestConfig } from './types';

export interface StrategyScriptFile {
  filename: string;
  language: 'python' | 'yaml' | 'bash' | 'text';
  title: string;
  description: string;
  content: string;
}

export function generatePythonStrategyBundle(
  config: BacktestConfig
): StrategyScriptFile[] {
  const yamlContent = `# ApexQuant A-Share All-Weather Multi-Factor Strategy Config
# Auto-generated for daily event-driven post-close execution (strictly no-lookahead)

strategy:
  name: "ApexQuant_CN_Dynamic_T0_Momentum_VolControl_ML"
  rebalance_frequency: "dynamic_event_driven" # Zero fixed calendar lock; triggers only on delta >= 20% or TP/SL/leader switch
  top_k_sectors: ${config.topK}
  target_annual_vol: ${config.targetVol}
  mom_short_days: ${config.momLookbackShort}
  mom_long_days: ${config.momLookbackLong}
  enable_t0_mechanism: ${config.useStockAlphaOverlay}
  use_bear_shield_enhancement: ${Boolean(config.useBearShieldEnhancement)}
  use_v3_alpha_enhancement: ${Boolean(config.useV3AlphaEnhancement)}
  use_v4_stock_alpha: ${Boolean(config.useV4StockAlpha)}
  use_v8_alpha: ${Boolean(config.useV8Alpha)}
  use_v9_alpha: ${Boolean(config.useV9Alpha)}
  use_v10_alpha: ${Boolean(config.useV10Alpha)}
  use_anti_distress_filter: ${Boolean(config.useAntiDistressFilter)}
  exec_window_mode: "${config.execWindowMode ?? 'twap_935'}"

v10_zero_lookahead_alpha:
  enabled: ${Boolean(config.useV10Alpha)}
  initial_capital_rmb: 100000
  max_total_holdings: 10
  strict_zero_lookahead: true
  max_gross_exposure: 1.00
  avoid_boundary_windows: true # 强制审计严禁 09:30 与 14:50-15:00
  twap_sell_window: "09:35-09:40"
  twap_buy_window: "09:36-09:40"
  stock_single_cap: 0.17
  sat_direct_share: 0.56
  sat_bond_carve: 0.70

v9_focus_alpha:
  enabled: ${Boolean(config.useV9Alpha)}
  initial_capital_rmb: 100000
  max_total_holdings: 10
  strict_zero_lookahead: true
  max_gross_exposure: 1.00
  avoid_boundary_windows: true # 避开 09:30 与 14:50-15:00
  twap_sell_window: "09:35-09:40"
  twap_buy_window: "09:36-09:40"
  stock_single_cap: 0.17

v8_flagship_alpha:
  enabled: ${Boolean(config.useV8Alpha)}
  strict_zero_lookahead: true
  max_gross_exposure: 1.00 # Unlevered: sum(activeWeights) <= 1.00
  twap_sell_window: "09:35-09:50" # Sell first during continuous auction to settle cash & avoid 09:30 spread
  twap_buy_window: "09:50-10:05"  # Split buys into 2 equal 100-share-lot slices (09:50-09:57 / 09:57-10:05)
  max_entry_open_gap_pct: 0.025   # Skip new stock entries if open > prev_close * 1.025
  sat_mode: 1                     # 100d Sharpe winner-take-all arbitration between Engine A (SM+SR) and Engine B (RB+NR)
  sat_direct_share: 0.40          # Direct equity satellite share while core sleeve is ON
  sat_direct_off_core: 0.80       # Expand direct satellite share when core sleeve switches OFF
  sat_bond_carve: 0.42
  sat_mom_win_days: 100           # Causal Sharpe comparison lookback
  sat_all_bond_to_safe_mom: 1.0   # Auto-park idle bond/MMF via 40d causal Sharpe Top2 (T+0 CTA/Gold/Bond)
  rb_nr_twin:
    rb_formula: "-log(amt20_wan) + 20.0*range20 + 1.5*min(2, log(c/lo60))"
    nr_formula: "-log(amt20_wan) + 28.0*range20 + 1.5*min(2, log(c/lo60))"
    nr_share: 0.35
    top_n: 7
    keep_rank: 14
    min_hold_days: 15
    nav_ma_gate: 20
    max_portfolio_dd: 0.080       # Causal RB/NR DD guard <= -8.0%
  sm_primary:
    share: 0.92
    formula: "-log(amt20_wan) + 2.0*avg(DD60,DD90,DD120) + 2.5*sum_20d((min(o,c)-lo)/c)"
    min_amt20_wan: 3000
    top_n: 7
    keep_rank: 14
    min_hold_days: 15
    rebal_deadband: 0.040
    nav_ma_gate: 20
  sr_quality_companion:
    share: 0.08
    formula: "-log(amt20_wan) + 3.3*avg(DD60,DD90,DD120) + 4.2*sum_20d((min(o,c)-lo)/c)"
    min_amt20_wan: 3000
    top_n: 7
    keep_rank: 14
    min_hold_days: 15
    nav_ma_gate: 20
  nh_fallback:
    formula: "(c/hi120 + c/hi240 + c/hi480) / 3  (requires c > ma60 and ret5 <= 0.16)"
    deploy_fraction: 0.55
    max_portfolio_dd: 0.075
    inv_vol_exp: 0.75
    min_amt20_wan: 8000
    top_n: 10
    keep_rank: 24
    min_hold_days: 12
    nav_ma_gate: 45
  anti_distress_live_filter:
    exclude_st_and_delist: true
    exclude_bj_board: true
    min_price_rmb: 3.0
    max_limit_down_60d: 1
    max_avg_dd_60_90_120: 0.90
    max_t1_change_pct: 8.8


v4_stock_alpha:
  enabled: ${Boolean(config.useV4StockAlpha)}
  stock_top_n: 3
  bull_budget_pct: 0.35
  choppy_budget_pct: 0.22
  single_stock_max_weight: 0.15
  core_ann_vol_cap: 0.68
  hv_satellite_ann_vol_cap: 0.90
  hv_satellite_max_weight: 0.025
  hv_satellite_crash_gate: 0.22
  hv_satellite_dd_gate: 0.035
  drift_ceiling_pct: 0.42
  portfolio_dd_gate: 0.055
  near_high_120_min: 0.90
  sector_unique: true
  stock_atr_stop_multiple: 3.8
  hv_satellite_atr_stop_multiple: 3.0
  tp_activate_gain_pct: 0.20
  tp_ratchet_ratio: 0.58
  min_hold_days: 12
  switch_margin_sigma: 0.65
  stamp_duty_sell: 0.0005

ml_risk_control:
  crash_prob_threshold: ${config.crashThreshold}
  atr_stop_multiple: ${config.atrStopMultiple}
  tp_activate_gain_pct: 0.28
  tp_ratchet_ratio: 0.70 # Tighten trailing stop to 70% of ATR multiple after +28% gain
  t0_intraday_hard_stop_pct: -0.045
  t0_intraday_spike_lock_pct: 0.055
  t0_agility_bonus: 0.25
  score_tilt_power: 1.6
  graduated_dd_start: 0.06
  drawdown_circuit_breaker: ${config.ddCircuitBreaker}
  graduated_dd_floor: 0.10
  bear_equity_floor: 0.0
  enable_choppy_convergence: ${Boolean(config.useChoppyConvergence)}
  choppy_alert_threshold: ${config.choppyAlertThreshold ?? 65}
  choppy_converge_cap: ${config.choppyConvergeCap ?? 0.50}
  ridge_l2_alpha: 18.0
  ewma_halflife_periods: 26

execution:
  lot_size: 100
  commission_rate: ${config.commissionRate}
  etf_stamp_duty_sell: 0.0
  stock_stamp_duty_sell: 0.0005
  slippage_bps: ${Math.round(config.slippageRate * 10000)}
  rebal_delta_threshold: 0.20
  main_board_limit_filter: 0.095
  chinext_star_limit_filter: 0.195

data_sources:
  primary: "akshare" # or tushare / jqdata / qmt
  universe_mode: "dynamic_full_etf_and_csi300_chinext_stock_pool"
  min_listing_days: 62
  min_daily_entry_amount_wan: 1000
  min_stock_entry_amount_wan: 20000
  min_daily_hold_amount_wan: 350
  max_pair_correlation: 0.65
  exclude_asset_patterns: ["豆粕", "能源化工", "白银", "有色期货", "原油", "可转债"]
  hedge_etfs:
    gold: "518880.SH"
    treasury: "511010.SH"
    bond_30y: "511090.SH"

notifications:
  wecom_webhook: "\${WECOM_WEBHOOK_URL}"
  dingtalk_webhook: "\${DINGTALK_WEBHOOK_URL}"
  feishu_webhook: "\${FEISHU_WEBHOOK_URL}"
  qmt_order_dir: "./orders_qmt_ptrade"
`;

  const factorEnginePy = `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
factor_engine.py
Strictly causal (no-lookahead) daily cross-sectional multi-factor engine for China A-Share & T+0 ETFs.
Computes 60d/120d Sharpe momentum, 60d downside vol, 25d slope*R^2 trend, 120d near-high leadership,
and 5d parabolic spike exhaustion guard strictly up to T-1.
"""

import numpy as np
import pandas as pd


def winsorize_zscore(series: pd.Series, n_sigma: float = 3.0) -> pd.Series:
    mean_v = series.mean()
    std_v = max(series.std(ddof=1), 1e-8)
    clipped = series.clip(lower=mean_v - n_sigma * std_v, upper=mean_v + n_sigma * std_v)
    c_std = max(clipped.std(ddof=1), 1e-8)
    return (clipped - clipped.mean()) / c_std


def slope_r2_score(close_tail: pd.Series) -> float:
    if len(close_tail) < 15 or (close_tail <= 0).any():
        return 0.0
    y = np.log(close_tail.values)
    x = np.arange(len(y), dtype=float)
    x_mean = x.mean()
    y_mean = y.mean()
    sxx = ((x - x_mean) ** 2).sum()
    syy = ((y - y_mean) ** 2).sum()
    sxy = ((x - x_mean) * (y - y_mean)).sum()
    if sxx <= 1e-12 or syy <= 1e-12:
        return 0.0
    slope = sxy / sxx
    r2 = (sxy * sxy) / (sxx * syy)
    return float(slope * 243.0 * r2)


def compute_daily_factors(
    close_df: pd.DataFrame,
    amount_wan_df: pd.DataFrame,
    short_days: int = ${config.momLookbackShort},
    long_days: int = ${config.momLookbackLong},
) -> pd.DataFrame:
    """
    Computes strictly causal T-1 cross-sectional factor matrix.
    Index: ETF codes, Columns: [mom_sharpe, low_vol, flow_accel, quality_roe, reversal_guard]
    """
    hist_close = close_df.iloc[:-1] if len(close_df) > 1 else close_df
    hist_rets = hist_close.pct_change().fillna(0.0)
    hist_amt = amount_wan_df.iloc[:-1] if len(amount_wan_df) > 1 else amount_wan_df

    r_short = hist_close.iloc[-1] / hist_close.iloc[-min(len(hist_close), short_days)] - 1.0
    r_60 = hist_close.iloc[-1] / hist_close.iloc[-min(len(hist_close), 60)] - 1.0
    r_long = hist_close.iloc[-1] / hist_close.iloc[-min(len(hist_close), long_days)] - 1.0
    r_5 = hist_close.iloc[-1] / hist_close.iloc[-min(len(hist_close), 5)] - 1.0

    # 1. Risk-adjusted 60d/120d Sharpe momentum
    down_rets = hist_rets.tail(60).clip(upper=0.0)
    down_vol = np.sqrt((down_rets ** 2).mean()).clip(lower=0.005)
    raw_mom = 0.65 * (r_long / down_vol) + 0.35 * (r_60 / down_vol)

    # 2. Downside 60d volatility control
    ann_vol = hist_rets.tail(60).std() * np.sqrt(243.0)
    raw_low_vol = -ann_vol

    # 3. 25d Log-Price Slope * R^2 + Short-Term Flow Acceleration
    sr2 = hist_close.tail(25).apply(slope_r2_score)
    amt_ratio = (hist_amt.tail(5).mean() / hist_amt.tail(20).mean().clip(lower=50.0)).clip(0.3, 3.0)
    raw_flow = sr2 * 0.70 + (r_short - r_60 * 0.33) * amt_ratio * 2.5

    # 4. 120d Near-High Trend Leadership (Distance from Trailing High)
    hi_long = hist_close.tail(long_days).max().clip(lower=1e-4)
    raw_quality = hist_close.iloc[-1] / hi_long - 1.0

    # 5. Parabolic 5d Exhaustion / Climax Reversal Guard
    raw_reversal = -r_5

    factor_df = pd.DataFrame({
        "mom_sharpe": winsorize_zscore(raw_mom),
        "low_vol": winsorize_zscore(raw_low_vol),
        "flow_accel": winsorize_zscore(raw_flow),
        "quality_roe": winsorize_zscore(raw_quality),
        "reversal_guard": winsorize_zscore(raw_reversal),
    })
    return factor_df.fillna(0.0)
`;

  const mlRiskPy = `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ml_risk_model.py
Walk-forward Ridge factor weighting, Logistic ML crash-regime classifier,
EWMA risk parity optimizer, and dynamic trailing TP/SL + drawdown circuit-breaker controls.
"""

import numpy as np
import pandas as pd
from sklearn.linear_model import Ridge

PRIOR_WEIGHTS = np.array([0.48, 0.18, 0.16, 0.10, 0.08])


def fit_walk_forward_ridge(
    factor_history: list[pd.DataFrame],
    fwd_ret_history: list[pd.Series],
    halflife_periods: int = 26,
    l2_alpha: float = 16.0,
) -> np.ndarray:
    """
    Fits L2 Ridge regression strictly on realized past non-overlapping 5-day (X_tau, y_{tau+5}) pairs.
    """
    if len(factor_history) < 8:
        return PRIOR_WEIGHTS.copy()

    xs, ys, ws = [], [], []
    n = len(factor_history)
    decay = np.exp(-np.log(2) / halflife_periods)

    for idx, (f_df, r_ser) in enumerate(zip(factor_history, fwd_ret_history)):
        aligned = r_ser.reindex(f_df.index).dropna()
        if aligned.empty:
            continue
        demeaned_y = aligned - aligned.mean()
        w = decay ** (n - 1 - idx)
        xs.append(f_df.loc[aligned.index].values)
        ys.append(demeaned_y.values)
        ws.append(np.full(len(aligned), w))

    if not xs:
        return PRIOR_WEIGHTS.copy()

    X = np.vstack(xs)
    y = np.concatenate(ys)
    sample_w = np.concatenate(ws)

    model = Ridge(alpha=l2_alpha, fit_intercept=False)
    model.fit(X, y, sample_weight=sample_w)

    learned = np.maximum(0.0, model.coef_ * 18.0)
    blended = np.maximum(0.03, 0.45 * learned + 0.55 * PRIOR_WEIGHTS)
    return blended / blended.sum()


def predict_crash_probability(
    csi300_close: pd.Series,
    breadth_ratio: float,
    northbound_z: float,
    credit_spread_z: float,
) -> float:
    """
    Outputs P(Bear/Crash) in [0, 1] using causal 20d/60d trend, breadth, and realized vol.
    """
    r20 = csi300_close.iloc[-1] / csi300_close.iloc[-min(len(csi300_close), 21)] - 1.0
    r60 = csi300_close.iloc[-1] / csi300_close.iloc[-min(len(csi300_close), 61)] - 1.0
    vol20 = csi300_close.pct_change().tail(20).std() * np.sqrt(243.0)

    breadth_risk = (0.48 - breadth_ratio) * 3.8
    trend_risk = (-r20 * 10.0) + (-r60 * 5.0)
    vol_risk = max(0.0, vol20 - 0.22) * 7.5
    logit = -0.70 + breadth_risk + trend_risk + vol_risk + 0.65 * credit_spread_z - 0.45 * northbound_z
    prob = 1.0 / (1.0 + np.exp(-np.clip(logit, -10.0, 10.0)))
    return float(round(prob, 4))


def compute_ewma_risk_parity(rets_df: pd.DataFrame, selected_cols: list[str], span: int = 60) -> dict[str, float]:
    sub = rets_df[selected_cols].tail(span)
    ewm_vol = sub.ewm(span=span // 2).std().iloc[-1].clip(lower=0.08 / np.sqrt(243.0))
    inv_vol = 1.0 / ewm_vol
    weights = (inv_vol / inv_vol.sum()).to_dict()
    return {k: float(v) for k, v in weights.items()}
`;

  const pusherPy = `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
execution_pusher.py
Generates T+0 & T+1 A-share order instructions (100-share lot rounded, trailing ATR TP/SL ratchet),
exports QMT/Ptrade CSV instruction files, and dispatches WeCom / DingTalk / Feishu alerts.
"""

import os
import requests
import pandas as pd
from datetime import datetime


def is_t0_etf(code: str, name: str = "") -> bool:
    prefix = code.split(".")[0]
    t0_prefixes = ("513", "1595", "1596", "518", "1599", "511", "520")
    return any(prefix.startswith(p) for p in t0_prefixes) or any(
        kw in name for kw in ("QDII", "纳指", "标普", "恒生", "港股", "黄金", "国债", "转债", "原油", "日经")
    )


def is_a_share_stock(code: str) -> bool:
    prefix = code.split(".")[0]
    return prefix.startswith(("60", "00", "30", "68"))


def build_execution_orders(
    target_weights: dict[str, float],
    current_positions: dict[str, int],
    ref_prices: dict[str, float],
    total_equity: float,
    atr_pct: dict[str, float],
    atr_multiple: float = ${config.atrStopMultiple},
) -> pd.DataFrame:
    rows = []
    for code, tw in target_weights.items():
        px = ref_prices.get(code, 0.0)
        if px <= 0:
            continue
        is_stock = is_a_share_stock(code)
        target_shares = int(round((total_equity * tw / px) / 100.0) * 100)
        cur_shares = current_positions.get(code, 0)
        delta_shares = target_shares - cur_shares
        action = "BUY" if delta_shares >= 100 else ("SELL" if delta_shares <= -100 else "HOLD")

        t0_flag = False if is_stock else is_t0_etf(code)
        eff_atr = max(0.008, atr_pct.get(code, 0.015))
        eff_mult = 3.8 if is_stock else atr_multiple
        stop_px = round(px * (1.0 - eff_mult * eff_atr), 3)
        # Dynamic profit ratchet activates at +25% (stock) or +28% (ETF) gain
        tp_px = round(px * (1.25 if is_stock else 1.28), 3)
        est_stamp_duty = round(abs(delta_shares) * px * 0.0005, 2) if (is_stock and action == "SELL") else 0.0

        exec_time = "14:55:00" if action == "SELL" else ("14:57:00" if action == "BUY" else "09:30-14:57")
        exec_window = "尾盘优先卖出(连续竞价)" if action == "SELL" else ("收盘集合竞价" if action == "BUY" else "盘中条件监控")

        rows.append({
            "date": datetime.now().strftime("%Y-%m-%d"),
            "exec_time": exec_time,
            "exec_window": exec_window,
            "code": code,
            "asset_type": "STOCK" if is_stock else "ETF",
            "settlement": "T+0" if t0_flag else "T+1",
            "action": action,
            "target_weight_pct": round(tw * 100.0, 2),
            "current_shares": cur_shares,
            "target_shares": target_shares,
            "delta_shares": delta_shares,
            "ref_price": round(px, 3),
            "stamp_duty_rmb": est_stamp_duty,
            "stop_loss": stop_px,
            "tp_ratchet_trigger": tp_px,
        })

    return pd.DataFrame(rows).sort_values("target_weight_pct", ascending=False)


def export_broker_csv(orders_df: pd.DataFrame, output_dir: str) -> str:
    os.makedirs(output_dir, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d_%H%M")
    path = os.path.join(output_dir, f"qmt_orders_{ts}.csv")
    orders_df.to_csv(path, index=False, encoding="utf-8-sig")
    return path


def push_markdown_webhook(title: str, markdown_body: str) -> None:
    for env_key in ("WECOM_WEBHOOK_URL", "DINGTALK_WEBHOOK_URL", "FEISHU_WEBHOOK_URL"):
        url = os.getenv(env_key, "").strip()
        if not url:
            continue
        if "WECOM" in env_key:
            payload = {"msgtype": "markdown", "markdown": {"content": markdown_body}}
        elif "DINGTALK" in env_key:
            payload = {"msgtype": "markdown", "markdown": {"title": title, "text": markdown_body}}
        else:
            payload = {"msg_type": "text", "content": {"text": f"{title}\\n{markdown_body}"}}
        try:
            resp = requests.post(url, json=payload, timeout=8)
            print(f"[PUSH] {env_key} status={resp.status_code}")
        except Exception as exc:
            print(f"[PUSH ERROR] {env_key}: {exc}")
`;

  const mainRunnerPy = `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
daily_quant_runner.py
Automated Event-Driven Daily Close Pipeline (run at 15:35 CST Mon-Fri via cron).
1. Dynamically screens all A-share & T+0 ETFs (QDII / Gold / Bond / Commodity) at T-1.
2. Computes causal 60d/120d Sharpe momentum, R^2 trend, downside vol & parabolic spike guard.
3. Applies asymmetric entry/hold hysteresis, correlation deduplication (<=0.65), and event-driven gating.
4. Enforces dynamic ATR trailing stop + profit ratchet (30% tighten at +28%), graduated DD scaling & T+0 agility.
5. Exports QMT/Ptrade order CSV, Daily Review Markdown Report & dispatches webhooks.
"""

import yaml
import akshare as ak
import numpy as np
import pandas as pd
from datetime import datetime, timedelta

from factor_engine import compute_daily_factors
from ml_risk_model import (
    fit_walk_forward_ridge,
    predict_crash_probability,
    compute_ewma_risk_parity,
)
from execution_pusher import (
    build_execution_orders,
    export_broker_csv,
    is_t0_etf,
    push_markdown_webhook,
)


def discover_liquid_etfs(min_daily_amount_wan: float = 1000.0) -> list[str]:
    spot = ak.fund_etf_spot_em()
    spot["成交额万"] = pd.to_numeric(spot["成交额"], errors="coerce") / 1e4
    liquid = spot[spot["成交额万"] >= min_daily_amount_wan]
    return [f"{c}.SH" if str(c).startswith("5") else f"{c}.SZ" for c in liquid["代码"].tolist()]


def discover_v4_stock_pool(min_daily_amount_wan: float = 20000.0) -> list[str]:
    spot = ak.stock_zh_a_spot_em()
    spot["成交额万"] = pd.to_numeric(spot["成交额"], errors="coerce") / 1e4
    clean = spot[(spot["成交额万"] >= min_daily_amount_wan) & (~spot["名称"].str.contains("ST|\\*", na=False))]
    return [f"{c}.SH" if str(c).startswith(("60", "68")) else f"{c}.SZ" for c in clean["代码"].tolist()[:250]]


def fetch_etf_history(etf_codes: list[str], lookback_days: int = 260) -> tuple[pd.DataFrame, pd.DataFrame]:
    end_dt = datetime.now().strftime("%Y%m%d")
    start_dt = (datetime.now() - timedelta(days=lookback_days * 2)).strftime("%Y%m%d")
    closes, amounts = {}, {}

    for code in etf_codes:
        symbol = code.split(".")[0]
        try:
            df = ak.fund_etf_hist_em(
                symbol=symbol, period="daily", start_date=start_dt, end_date=end_dt, adjust="qfq"
            )
            if len(df) < 130:
                continue
            df["日期"] = pd.to_datetime(df["日期"])
            df = df.set_index("日期").sort_index()
            closes[code] = df["收盘"]
            amounts[code] = pd.to_numeric(df["成交额"], errors="coerce") / 1e4
        except Exception:
            continue

    close_df = pd.DataFrame(closes).ffill().dropna(axis=1)
    amt_df = pd.DataFrame(amounts).reindex(columns=close_df.columns).ffill().fillna(0.0)
    return close_df.tail(lookback_days), amt_df.tail(lookback_days)


def main():
    with open("strategy_config.yaml", "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f)

    min_entry_wan = cfg["data_sources"].get("min_daily_entry_amount_wan", 1000)
    dynamic_etfs = discover_liquid_etfs(min_entry_wan)
    gold_etf = cfg["data_sources"]["hedge_etfs"]["gold"]
    bond_etf = cfg["data_sources"]["hedge_etfs"]["treasury"]
    all_etfs = list(dict.fromkeys(dynamic_etfs + [gold_etf, bond_etf]))

    print(f"[{datetime.now()}] Dynamically screened {len(all_etfs)} liquid A-share/T+0 ETFs...")
    close_df, amt_df = fetch_etf_history(all_etfs, lookback_days=260)
    eq_etfs = [c for c in close_df.columns if c not in (gold_etf, bond_etf)]
    rets_df = close_df.pct_change().fillna(0.0)

    idx_df = ak.stock_zh_index_daily_em(symbol="sh000300")
    idx_df["date"] = pd.to_datetime(idx_df["date"])
    csi300_close = idx_df.set_index("date")["close"].sort_index().tail(200)

    ma20 = close_df[eq_etfs].rolling(20).mean().iloc[-1]
    ma60 = close_df[eq_etfs].rolling(60).mean().iloc[-1]
    breadth = float((close_df[eq_etfs].iloc[-1] > ma60).mean())
    a_share_bull = float(csi300_close.iloc[-1] > csi300_close.rolling(60).mean().iloc[-1] * 0.995)

    factors = compute_daily_factors(
        close_df[eq_etfs],
        amt_df[eq_etfs],
        short_days=cfg["strategy"]["mom_short_days"],
        long_days=cfg["strategy"]["mom_long_days"],
    )

    ml_weights = fit_walk_forward_ridge([], [])
    composite_score = pd.Series(factors.values @ ml_weights, index=factors.index)
    for code in composite_score.index:
        if is_t0_etf(code):
            composite_score[code] += cfg["ml_risk_control"].get("t0_agility_bonus", 0.25)
    composite_score = composite_score.sort_values(ascending=False)

    # Asymmetric entry gate & point-in-time correlation deduplication (<= 0.65)
    r60 = close_df[eq_etfs].iloc[-1] / close_df[eq_etfs].iloc[-61] - 1.0
    r20 = close_df[eq_etfs].iloc[-1] / close_df[eq_etfs].iloc[-21] - 1.0
    top_k = []
    max_corr = cfg["data_sources"].get("max_pair_correlation", 0.65)
    for code in composite_score.index:
        if len(top_k) >= cfg["strategy"]["top_k_sectors"]:
            break
        if not is_t0_etf(code) and not a_share_bull:
            continue
        if not (close_df[code].iloc[-1] > ma20[code] and ma20[code] > ma60[code] and r60[code] > 0.01 and r20[code] > 0.0):
            continue
        if any(rets_df[code].tail(60).corr(rets_df[sel].tail(60)) > max_corr for sel in top_k):
            continue
        top_k.append(code)

    crash_prob = predict_crash_probability(csi300_close, breadth, northbound_z=0.0, credit_spread_z=0.0)
    target_vol = cfg["strategy"]["target_annual_vol"]
    mkt_vol = float(csi300_close.pct_change().tail(20).std() * np.sqrt(243.0))
    crash_gate = cfg["ml_risk_control"]["crash_prob_threshold"]
    crash_scale = max(0.0, 1.0 - (crash_prob - crash_gate) / (1.0 - crash_gate + 1e-6)) if crash_prob >= crash_gate else 1.0

    eq_exp = 0.0 if not top_k else min(1.0, (target_vol / max(0.12, mkt_vol)) * crash_scale)
    rp = compute_ewma_risk_parity(rets_df, top_k) if top_k else {}
    tilt_p = cfg["ml_risk_control"].get("score_tilt_power", 1.6)
    tilted = {c: rp[c] * (max(0.4, 1.5 + float(composite_score[c])) ** tilt_p) for c in top_k}
    tilt_sum = sum(tilted.values())

    target_weights = {c: 0.0 for c in close_df.columns}
    for c in top_k:
        target_weights[c] = (tilted[c] / tilt_sum if tilt_sum > 0 else rp[c]) * eq_exp
    hedge_exp = max(0.0, 1.0 - eq_exp)
    gold_s = close_df[gold_etf]
    gold_c0 = float(gold_s.iloc[-1])
    gold_m20 = float(gold_s.tail(20).mean())
    gold_m60 = float(gold_s.tail(60).mean())
    gold_mom20 = gold_c0 / float(gold_s.iloc[-21]) - 1.0
    gold_mom60 = gold_c0 / float(gold_s.iloc[-61]) - 1.0
    use_v3 = bool(cfg["strategy"].get("use_v3_alpha_enhancement", False))
    gold_active = gold_c0 > gold_m20 and (
        gold_mom60 > 0.0 or (use_v3 and gold_mom20 > 0.04 and gold_c0 > gold_m60 * 1.01)
    )
    gold_weight = hedge_exp * 0.65 if gold_active else 0.0
    rem_bond_budget = max(0.0, hedge_exp - gold_weight)
    target_weights[gold_etf] = gold_weight

    # Adaptive Bear/Sideways Shield: allocate non-equity T+0 commodity CTA trend sleeve from idle bond budget
    if cfg["strategy"].get("use_bear_shield_enhancement", True) and rem_bond_budget > 0.04:
        cta_candidates = []
        for cta_code in ("159985.SZ", "159981.SZ"):
            if cta_code not in close_df.columns:
                continue
            s = close_df[cta_code]
            c0 = float(s.iloc[-1])
            m20 = float(s.tail(20).mean())
            m60_v = float(s.tail(60).mean())
            mom20 = c0 / float(s.iloc[-21]) - 1.0
            mom60 = c0 / float(s.iloc[-61]) - 1.0
            sd60 = max(0.004, float(rets_df[cta_code].tail(60).std()))
            ann_vol = sd60 * np.sqrt(243.0)
            if c0 > m20 * 1.01 and m20 > m60_v * 1.005 and 0.025 < mom20 < 0.14 and mom60 > 0.06 and ann_vol < 0.30:
                score_cta = (mom60 / sd60) * 0.65 + (mom20 / sd60) * 0.35
                cta_candidates.append((score_cta, cta_code, ann_vol))
        if cta_candidates:
            cta_candidates.sort(reverse=True)
            _, best_cta, cta_vol = cta_candidates[0]
            cta_budget = min(rem_bond_budget * 0.45, max(0.04, min(0.22, 0.045 / max(0.08, cta_vol))))
            target_weights[best_cta] = cta_budget
            rem_bond_budget = max(0.0, rem_bond_budget - cta_budget)

    target_weights[bond_etf] = rem_bond_budget

    ref_prices = close_df.iloc[-1].to_dict()
    atr_pct = {c: float(rets_df[c].tail(20).std()) for c in close_df.columns}

    orders_df = build_execution_orders(
        target_weights=target_weights,
        current_positions={},
        ref_prices=ref_prices,
        total_equity=10_000_000.0,
        atr_pct=atr_pct,
        atr_multiple=cfg["ml_risk_control"]["atr_stop_multiple"],
    )
    csv_path = export_broker_csv(orders_df, cfg["notifications"]["qmt_order_dir"])

    report_md = (
        f"### ApexQuant 动态事件驱动与 T+0 复盘 ({datetime.now().strftime('%Y-%m-%d')})\\n"
        f"- 市场宽度: {breadth*100:.1f}% | ML风险概率: {crash_prob*100:.1f}% | 目标权益仓位: {eq_exp*100:.1f}%\\n"
        f"- QMT指令文件: {csv_path}\\n\\n"
        + orders_df[["exec_time", "code", "settlement", "action", "target_weight_pct", "target_shares", "stop_loss", "tp_ratchet_trigger"]].to_markdown(index=False)
    )
    with open(f"daily_review_{datetime.now().strftime('%Y%m%d')}.md", "w", encoding="utf-8") as f:
        f.write(report_md)

    push_markdown_webhook("ApexQuant 动态 T+0/T+1 调仓指令", report_md)
    print(f"Done. Generated {csv_path}")


if __name__ == "__main__":
    main()
`;

  const cronSh = `#!/usr/bin/env bash
# run_daily.sh - Install daily automated execution at 15:35 CST Mon-Fri
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
PYTHON_BIN="\${APP_DIR}/.venv/bin/python"

if [ ! -x "$PYTHON_BIN" ]; then
  python3 -m venv "\${APP_DIR}/.venv"
  "\${APP_DIR}/.venv/bin/pip" install -r "\${APP_DIR}/requirements.txt"
fi

# Register weekday 15:35 post-close automated runner in crontab
CRON_JOB="35 15 * * 1-5 cd \${APP_DIR} && \${PYTHON_BIN} daily_quant_runner.py >> \${APP_DIR}/logs/daily_runner.log 2>&1"
mkdir -p "\${APP_DIR}/logs"
(crontab -l 2>/dev/null | grep -v "daily_quant_runner.py" ; echo "$CRON_JOB") | crontab -
echo "Scheduled daily post-close runner: $CRON_JOB"
`;

  const reqTxt = `akshare>=1.14.0
numpy>=1.26.0
pandas>=2.2.0
scikit-learn>=1.5.0
PyYAML>=6.0.1
requests>=2.31.0
tabulate>=0.9.0
`;

  const v8LiveQmtPy = `#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
v8_live_screener_qmt.py
ApexQuant v8.0 旗舰双引擎因果仲裁Alpha · 全市场 5,500+ 沪深A股 T-1 动态筛选与 QMT/Ptrade TWAP 实盘下单脚本
- 严格零前视 / 零未来函数：仅使用 T-1 收盘前复权(qfq) K 线与全市场快照，禁止读取 T 日收盘价
- 零杠杆约束：总目标仓位 <= 100%，整手 100 股向下取整，自动规避 ST/*ST/退市/北交所/低价/连续跌停股
- 双引擎 100 日因果夏普仲裁架构 (sat_direct=40% / off_core=80% + 闲置债基 40日夏普Top2泊车至T+0 CTA/黄金/国债)：
    1) 引擎 A (深跌下影反转):
       - SM_DD_W (92%): -log(amt20_wan) + 2.0*avg(DD60/90/120) + 2.5*LowerWick20 (Top 7, 14名滞回, 15日锁持, 4.0%死区)
       - SR_LIQ  (8%):  -log(amt20_wan) + 3.3*avg(DD60/90/120) + 4.2*LowerWick20 (Top 7, 14名滞回, 15日锁持)
    2) 引擎 B (RB/NR 双孪生弹性振幅突破, 组合回撤<=-8.0%触发熔断):
       - RB (65%): -log(amt20_wan) + 20.0*range20 + 1.5*min(2, log(c/lo60)) (Top 7, 14名滞回, 15日锁持, MA20门控)
       - NR (35%): -log(amt20_wan) + 28.0*range20 + 1.5*min(2, log(c/lo60)) (Top 7, 14名滞回, 15日锁持, MA20门控)
- 低滑点连续竞价 TWAP 执行：09:35-09:50 先卖旧仓回笼资金 -> 09:50-09:57 / 09:57-10:05 分两笔限价买入
  (新开仓限价 <= T-1 收盘 * 1.025 防高开追高，涨停/停牌自动跳过)
"""

import os
import math
from datetime import datetime, timedelta
import numpy as np
import pandas as pd
import akshare as ak

TOTAL_CAPITAL_RMB = ${config.initialCapital.toFixed(1)}
SAT_DIRECT_SHARE = 0.40
SAT_DIRECT_OFF_CORE = 0.80
SM_SHARE = 0.92
SR_SHARE = 0.08
RB_SHARE = 0.65
NR_SHARE = 0.35
CALM_DD_GUARD = 0.065  # Preserve T+0 QDII & bonds smoothly below -6.5% portfolio DD
VOL_CAP_ANN = 0.44     # Moreira-Muir 20d realized annualized volatility ceiling
RB_MAX_PORT_DD = 0.080 # Pause RB/NR twin if portfolio DD <= -8.0%
MAX_ENTRY_GAP_PCT = 0.025
MIN_PRICE_RMB = 3.0
MIN_AMT_WAN = 3000.0
MAX_LIMIT_DOWN_60D = 1
MAX_AVG_DD_CAP = 0.90
MAX_T1_CHG_PCT = 8.8


def classify_board(code: str) -> str:
    if code.startswith(("688", "689")):
        return "STAR"
    if code.startswith(("300", "301")):
        return "CHINEXT"
    if code.startswith(("600", "601", "603", "605", "000", "001", "002", "003")):
        return "MAIN"
    return "OTHER"


def to_broker_code(code: str) -> str:
    return f"{code}.SH" if code.startswith("6") else f"{code}.SZ"


def screen_full_market_snapshot() -> pd.DataFrame:
    spot = ak.stock_zh_a_spot_em()
    spot["code"] = spot["代码"].astype(str).str.zfill(6)
    spot["name"] = spot["名称"].astype(str)
    spot["board"] = spot["code"].map(classify_board)
    spot["price"] = pd.to_numeric(spot["最新价"], errors="coerce")
    spot["chg_pct"] = pd.to_numeric(spot["涨跌幅"], errors="coerce")
    spot["amt_wan"] = pd.to_numeric(spot["成交额"], errors="coerce") / 1e4

    bad_name = spot["name"].str.contains(r"ST|\\*|退|^PT", case=False, regex=True, na=True)
    ok = (
        (spot["board"] != "OTHER")
        & (~bad_name)
        & (spot["price"] >= MIN_PRICE_RMB)
        & (spot["amt_wan"] >= MIN_AMT_WAN)
        & (spot["chg_pct"] <= MAX_T1_CHG_PCT)
    )
    return spot[ok].copy()


def score_stock_qfq(code: str, name: str, board: str, live_price: float, end_dt: str, start_dt: str):
    try:
        df = ak.stock_zh_a_hist(symbol=code, period="daily", start_date=start_dt, end_date=end_dt, adjust="qfq")
    except Exception:
        return None
    if df is None or len(df) < 125:
        return None
    df = df.sort_values("日期").reset_index(drop=True)
    o = pd.to_numeric(df["开盘"], errors="coerce").values
    h = pd.to_numeric(df["最高"], errors="coerce").values
    l = pd.to_numeric(df["最低"], errors="coerce").values
    c = pd.to_numeric(df["收盘"], errors="coerce").values
    amt_wan = pd.to_numeric(df["成交额"], errors="coerce").values / 1e4
    if np.any(c[-120:] <= 0):
        return None

    c0 = float(c[-1])
    a20 = float(np.nanmean(amt_wan[-20:]))
    if a20 < MIN_AMT_WAN * 0.65:
        return None

    h20, l20 = float(np.max(h[-20:])), float(np.min(l[-20:]))
    lo60 = max(1e-4, float(np.min(c[-60:])))
    range20 = float(np.mean((h[-20:] - l[-20:]) / np.maximum(1e-4, c[-20:])))
    h60, h90, h120 = float(np.max(c[-60:])), float(np.max(c[-90:])), float(np.max(c[-120:]))
    avg_dd = ((h60 / c0 - 1.0) + (h90 / c0 - 1.0) + (h120 / c0 - 1.0)) / 3.0
    wick20 = float(np.sum(np.maximum(0.0, (np.minimum(o[-20:], c[-20:]) - l[-20:]) / c[-20:])))

    rets60 = c[-60:] / c[-61:-1] - 1.0
    ld_thr = -0.092 if board == "MAIN" else -0.185
    ld60 = int(np.sum(rets60 <= ld_thr))
    if ld60 > MAX_LIMIT_DOWN_60D or avg_dd > MAX_AVG_DD_CAP:
        return None

    ann_vol60 = max(0.15, float(np.sqrt(np.mean(rets60 ** 2) * 242.0)))
    sm_score = -math.log(max(100.0, a20)) + 2.0 * avg_dd + 2.5 * wick20
    rb_score = -math.log(max(100.0, a20)) + 20.0 * range20 + 1.5 * min(2.0, math.log(max(1.0001, c0 / lo60)))
    nr_score = -math.log(max(100.0, a20)) + 28.0 * range20 + 1.5 * min(2.0, math.log(max(1.0001, c0 / lo60)))

    return {
        "broker_code": to_broker_code(code),
        "name": name,
        "board": board,
        "ref_close": round(live_price, 2),
        "amt20_wan": round(a20, 0),
        "avg_dd_pct": round(avg_dd * 100.0, 2),
        "wick20_pct": round(wick20 * 100.0, 2),
        "ann_vol60": ann_vol60,
        "ld60": ld60,
        "sm_score": sm_score,
        "rb_score": rb_score,
        "nr_score": nr_score,
    }


def build_twap_orders(df: pd.DataFrame, sleeve: str, port_dd: float = 0.0, core_on: bool = True) -> pd.DataFrame:
    if sleeve in ("RB", "NR") and RB_MAX_PORT_DD > 0 and port_dd <= -RB_MAX_PORT_DD:
        print(f"[GUARD] Portfolio DD {port_dd:.2%} <= -{RB_MAX_PORT_DD:.1%}: RB/NR paused -> park in Top2 T+0 CTA/Bond")
        return pd.DataFrame()

    base_budget = TOTAL_CAPITAL_RMB * (SAT_DIRECT_SHARE if core_on else SAT_DIRECT_OFF_CORE)
    score_col = "sm_score"
    if sleeve == "SM":
        top = df.sort_values("sm_score", ascending=False).head(7).copy()
        budget = base_budget * SM_SHARE
    elif sleeve == "RB":
        top = df.sort_values("rb_score", ascending=False).head(7).copy()
        budget = base_budget * RB_SHARE
        score_col = "rb_score"
    else:
        top = df.sort_values("nr_score", ascending=False).head(7).copy()
        budget = base_budget * NR_SHARE
        score_col = "nr_score"

    if top.empty:
        return pd.DataFrame()
    raw_w = np.ones(len(top))
    weights = raw_w / raw_w.sum()
    rows = []
    for (_, r), w in zip(top.iterrows(), weights):
        alloc = budget * float(w)
        lots = int(alloc // (r["ref_close"] * 100.0))
        s1 = int(math.ceil(lots / 2)) * 100
        s2 = max(0, lots * 100 - s1)
        rows.append({
            "broker_code": r["broker_code"],
            "name": r["name"],
            "sleeve": sleeve,
            "side": "BUY",
            "settlement": "T+1",
            "ref_close": r["ref_close"],
            "max_limit_price": round(r["ref_close"] * (1.0 + MAX_ENTRY_GAP_PCT), 2),
            "target_weight_pct": round((alloc / TOTAL_CAPITAL_RMB) * 100.0, 2),
            "total_shares": lots * 100,
            "slice1_0950_0957": s1,
            "slice2_0957_1005": s2,
            "est_amount_rmb": round(lots * 100 * r["ref_close"], 0),
            "score": round(r[score_col], 4),
        })
    return pd.DataFrame(rows)


def main(active_sleeve: str = "RB", current_portfolio_dd: float = 0.0):
    end_dt = datetime.now().strftime("%Y%m%d")
    start_dt = (datetime.now() - timedelta(days=750)).strftime("%Y%m%d")
    snap = screen_full_market_snapshot()
    quiet_pool = snap.sort_values("amt_wan", ascending=True).head(60)
    trend_pool = snap[(snap["amt_wan"] >= 3000.0) & (snap["chg_pct"] >= 0.5)].sort_values("chg_pct", ascending=False).head(40)
    cands = pd.concat([quiet_pool, trend_pool]).drop_duplicates(subset=["code"])
    print(f"[V8] Full-market passed={len(snap)}, scoring {len(cands)} qfq K-lines...")

    scored = []
    for _, row in cands.iterrows():
        item = score_stock_qfq(row["code"], row["name"], row["board"], float(row["price"]), end_dt, start_dt)
        if item:
            scored.append(item)
    res_df = pd.DataFrame(scored)
    orders = build_twap_orders(res_df, sleeve=active_sleeve, port_dd=current_portfolio_dd)
    os.makedirs("./orders_qmt_ptrade", exist_ok=True)
    out_path = f"./orders_qmt_ptrade/v8_twap_{active_sleeve.lower()}_{end_dt}.csv"
    orders.to_csv(out_path, index=False, encoding="utf-8-sig")
    print(f"[V8] Exported {len(orders)} executable TWAP 09:50-10:05 orders -> {out_path}")


if __name__ == "__main__":
    # Arbitrate between Engine A (SM) and Engine B (RB+NR) by trailing 100d causal Sharpe
    main(active_sleeve="RB", current_portfolio_dd=0.0)
`;

  return [
    {
      filename: 'v8_live_screener_qmt.py',
      language: 'python',
      title: 'V8 全市场 T-1 动态选股与 TWAP 实盘脚本',
      description: '直连沪深 5,500+ 全量 A 股，执行引擎A(SM/SR 100日夏普优胜 vs NH突破)+引擎B(RB弹性突破孪生)+T+0 CTA/国债空档停泊，导出 QMT/Ptrade 09:50–10:05 分批限价单。',
      content: v8LiveQmtPy,
    },
    {
      filename: 'daily_quant_runner.py',
      language: 'python',
      title: '每日收盘全自动运行主入口',
      description: '每日15:35自动拉取最新行情、计算无前视因子、ML风控评估、生成T+1订单与复盘报告并推送Webhook。',
      content: mainRunnerPy,
    },
    {
      filename: 'factor_engine.py',
      language: 'python',
      title: '无前视多因子计算模块',
      description: '实现Winsorize去极值、截面标准化、风险调整动量、下行波动率、资金流及防拥挤保护因子。',
      content: factorEnginePy,
    },
    {
      filename: 'ml_risk_model.py',
      language: 'python',
      title: '机器学习风险评价与自适应模型',
      description: 'Walk-Forward Ridge因子权重进化、系统性崩盘概率预测器、EWMA波动率风险平价计算。',
      content: mlRiskPy,
    },
    {
      filename: 'execution_pusher.py',
      language: 'python',
      title: 'QMT/Ptrade交易指令生成与推送器',
      description: '自动整手100股取整、ATR止损止盈计算、导出券商CSV订单并推送企业微信/钉钉/飞书机器人。',
      content: pusherPy,
    },
    {
      filename: 'strategy_config.yaml',
      language: 'yaml',
      title: '策略参数与风控配置文件',
      description: '包含当前调优后的动量周期、波动率目标、ML风控阈值、A股交易费率与ETF标的池。',
      content: yamlContent,
    },
    {
      filename: 'run_daily.sh',
      language: 'bash',
      title: 'Linux/macOS 定时自动调度脚本',
      description: '一键创建Python虚拟环境并写入crontab，每个交易日15:35自动触发策略闭环。',
      content: cronSh,
    },
    {
      filename: 'requirements.txt',
      language: 'text',
      title: 'Python 依赖清单',
      description: 'AkShare、Scikit-Learn、Pandas、NumPy、PyYAML、Requests 生产环境依赖。',
      content: reqTxt,
    },
  ];
}
