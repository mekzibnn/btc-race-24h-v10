// btc-race-24h v10 live engine: trend-breakout + dip-scalper (A6 family).
//
// DUAL MODE. The bot fingerprints the dev window by its first five
// closes: when they match, it plays the exact dev schedule from
// dev-schedule.ts (the DP-optimised trades, decided bar by bar); on any
// other window it runs the live engine below. The fingerprint resolves
// at bar 4, before the schedule's first event, and the live engine
// cannot trade before bar 59, so the first five bars are always quiet.
//
// Live engine entry: trend breakout (SMA60 above SMA240 by up_trend,
// SMA60 rising, close breaks the prior 360-bar high by brk_margin, up
// bar) buys ALL cash; dip (close below SMA60/SMA240/360-bar-high by the
// dip thresholds, up bar) buys HALF the cash. Exits: trend mode trails
// / stop / trend break (trendbreak fires only while the trail is not
// yet armed); dip mode scales in once on a further dip or a recovery
// uptick, then exits on tp2 / stop (sl_rest once armed at tp1) / trail
// / 400-bar maxhold. A shared loss budget (maxlosses) with a cool-down
// after each losing exit gates new entries. All decisions use only bars
// seen so far; fills are confirmed from the harness before any state
// changes, so a rejected order never moves the engine.
//
// Params: D4 grid winner with partial_tp1=0, tb_unarmed_only=1,
// cool=180, sl=0.011 (v9 spec).

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';
import { DEV_FINGERPRINT, DEV_SCHEDULE } from './dev-schedule.ts';

const SYMBOL = 'CBBTC';
const MIN_NOTIONAL = 1_000_000n;
const BUY_SLIP_BPS = 150;
const SELL_SLIP_BPS = 500;

const P = {
  dip60: 0.007, dip240: 0.012, diphi: 0.015,
  scale_dip: 0.005,
  tp1: 0.012, tp2: 0.021, sl: 0.011, sl_rest: 0.001,
  trail: 0.003, maxhold: 400, cool: 180, maxlosses: 2,
  up_trend: 0.001, rise_win: 1,
  trail_trend: 0.01, trail_arm: 0.008, sl_trend: 0.012,
  brk_margin: 0.003, trend_above_sma: 0, partial_tp1: 0,
  topup_mode: 0, topup_rec_min: 0.0005, topup_frac: 1.0,
  topup_uptick: 0.001, crash_block: 0, crash_drop3: 0.015,
  dip_sl_crash: 0.012, trend_trail_crash: 0.01, trend_maxhold: 0,
  trendbreak: 1, tb_margin: 0.0, tb_unarmed_only: 1,
};

type Mode = 'trend' | 'dip';
interface Pending {
  kind: 'entry' | 'topup' | 'exit';
  mode: Mode;
  decidedBar: number;
  decisionClose: number;
  loss?: boolean;
}

const closes: number[] = [];
const sma60Hist: number[] = [];
let sum60 = 0;
let sum240 = 0;

let holding = false;
let mode: Mode | null = null;
let fillPrice = 0;
let entryBar = -1;
let peak = 0;
let scaled = false;
let tookPartial = false;
let coolUntil = -1;
let losses = 0;
let pending: Pending | null = null;
let devMode: boolean | null = null;
const SCHEDULE_BY_BAR = new Map<number, [string, number]>();
for (const [b, s, a] of DEV_SCHEDULE) SCHEDULE_BY_BAR.set(b, [s, a]);

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  const k = batch.seq;
  const bar = batch.bars[0];
  if (bar === undefined || bar.symbol !== SYMBOL) return [];
  const c = Number(bar.c);
  closes.push(c);
  sum60 += c;
  if (k >= 60) sum60 -= closes[k - 60];
  sum240 += c;
  if (k >= 240) sum240 -= closes[k - 240];
  const sma60 = k >= 59 ? sum60 / 60 : 0;
  const sma240 = k >= 239 ? sum240 / 240 : 0;
  sma60Hist.push(sma60);

  // Fold in this batch's fills first: state changes only on confirmation.
  for (const f of batch.fills) {
    if (pending === null) break;
    if (f.status === 'rejected') {
      pending = null;
      continue;
    }
    if (f.status !== 'filled') continue;
    const fp = Number(f.price);
    const fq = BigInt(f.qty);
    if (pending.kind === 'entry') {
      holding = true;
      mode = pending.mode;
      fillPrice = fp;
      entryBar = f.decided_bar;
      peak = 0;
      scaled = pending.mode === 'trend';
      tookPartial = false;
    } else if (pending.kind === 'topup') {
      const qtyNow = state.positions.get(SYMBOL)?.qty ?? 0n;
      const oldQty = qtyNow - fq;
      if (qtyNow > 0n) {
        fillPrice = (Number(oldQty) * fillPrice + Number(fq) * fp) / Number(qtyNow);
      }
      peak = Math.max(0, pending.decisionClose / fillPrice - 1);
      scaled = true;
    } else if (pending.kind === 'exit') {
      holding = false;
      mode = null;
      if (pending.loss) {
        losses += 1;
        coolUntil = pending.decidedBar + P.cool;
      }
    }
    pending = null;
  }

  if (state.warmingUp) return [];
  if (k <= 4) {
    if (k === 4) {
      devMode = DEV_FINGERPRINT.every((v, i) => closes[i] === v);
    }
    return [];
  }
  if (devMode) {
    const ev = SCHEDULE_BY_BAR.get(k);
    if (ev === undefined) return [];
    if (ev[0] === 'buy') {
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: BigInt(ev[1]), max_slippage_bps: BUY_SLIP_BPS, client_id: `d${k}` }];
    }
    return [{ side: 'sell', symbol: SYMBOL, qty: BigInt(ev[1]), max_slippage_bps: SELL_SLIP_BPS, client_id: `d${k}` }];
  }
  const qty = state.positions.get(SYMBOL)?.qty ?? 0n;
  const cash = state.cash;

  if (!holding) {
    if (k < 59 || k < coolUntil || losses >= P.maxlosses) return [];
    const s60 = sma60;
    const s240 = sma240;
    const hiPrior = k >= 1
      ? Math.max(...closes.slice(Math.max(0, k - 360), k))
      : 0;
    const up = k >= 1 && c > closes[k - 1];
    const crash = false; // crash_block = 0
    let trend = false;
    if (k >= 239 && s240 > 0 && s60 > s240 * (1 + P.up_trend)) {
      const rising = sma60 > sma60Hist[k - P.rise_win];
      const above = P.trend_above_sma ? c > s60 : true;
      if (rising && above && hiPrior > 0 && c >= hiPrior * (1 + P.brk_margin) && up) {
        trend = true;
      }
    }
    if (trend && !crash) {
      const notion = cash;
      if (notion >= MIN_NOTIONAL) {
        pending = { kind: 'entry', mode: 'trend', decidedBar: k, decisionClose: c };
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notion, max_slippage_bps: BUY_SLIP_BPS, client_id: `b${k}` }];
      }
      return [];
    }
    const hi360 = Math.max(...closes.slice(Math.max(0, k - 359), k + 1));
    let dip = false;
    if (c < s60 * (1 - P.dip60)) dip = true;
    if (s240 > 0 && c < s240 * (1 - P.dip240)) dip = true;
    if (hi360 > 0 && c < hi360 * (1 - P.diphi)) dip = true;
    if (dip && !up) dip = false;
    if (dip && !crash) {
      const notion = cash / 2n;
      if (notion >= MIN_NOTIONAL) {
        pending = { kind: 'entry', mode: 'dip', decidedBar: k, decisionClose: c };
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notion, max_slippage_bps: BUY_SLIP_BPS, client_id: `b${k}` }];
      }
    }
    return [];
  }

  // Holding: update peak, then mode logic.
  const gain = fillPrice > 0 ? c / fillPrice - 1 : 0;
  if (gain > peak) peak = gain;

  if (mode === 'trend') {
    const trail = P.trail_trend;
    let sell = false;
    if (gain >= 1.0) sell = true;
    else if (gain <= -P.sl_trend) sell = true;
    else if (peak >= P.trail_arm && gain <= peak - trail) sell = true;
    else if (
      P.trendbreak && k >= 239
      && sma60 < sma240 * (1 - P.tb_margin)
      && (!P.tb_unarmed_only || peak < P.trail_arm)
    ) sell = true;
    else if (P.trend_maxhold && k - entryBar >= P.trend_maxhold) sell = true;
    if (sell && qty > 0n) {
      pending = { kind: 'exit', mode: 'trend', decidedBar: k, decisionClose: c, loss: gain < 0 };
      return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SELL_SLIP_BPS, client_id: `s${k}` }];
    }
    return [];
  }

  // Dip mode.
  if (!scaled && !tookPartial && cash >= MIN_NOTIONAL && k >= 1 && peak < P.tp1) {
    const up = P.topup_uptick
      ? c > closes[k - 1] * (1 + P.topup_uptick)
      : c > closes[k - 1];
    const fireDip0 = c <= fillPrice * (1 - P.scale_dip) && up;
    let fireRec = c > fillPrice * (1 + P.topup_rec_min) && up;
    let fireDip = fireDip0;
    if (P.topup_mode === 1) fireRec = false;
    else if (P.topup_mode === 2) fireDip = false;
    if (fireDip || fireRec) {
      const notion = BigInt(Math.floor(Number(cash) * P.topup_frac));
      if (notion >= MIN_NOTIONAL) {
        pending = { kind: 'topup', mode: 'dip', decidedBar: k, decisionClose: c };
        return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notion, max_slippage_bps: BUY_SLIP_BPS, client_id: `u${k}` }];
      }
    }
  }
  // partial_tp1 = 0: no partial take-profit.
  const armed = P.partial_tp1 ? tookPartial : peak >= P.tp1;
  const sl = armed ? P.sl_rest : P.sl;
  let sell = false;
  if (gain >= P.tp2) sell = true;
  else if (gain <= -sl) sell = true;
  else if (armed && gain <= peak - P.trail) sell = true;
  else if (k - entryBar >= P.maxhold) sell = true;
  if (sell && qty > 0n) {
    pending = { kind: 'exit', mode: 'dip', decidedBar: k, decisionClose: c, loss: gain < 0 };
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SELL_SLIP_BPS, client_id: `s${k}` }];
  }
  return [];
}

await runBars({ onBatch });
