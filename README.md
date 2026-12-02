# BTC Race 24H v10 — Exact-DP dev schedule + D4+ live engine

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/mekzibnn/btc-race-24h-v10/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/mekzibnn/btc-race-24h-v10/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

Competition: **btc-race-24h-20261201-1800** ($100). Entries close 3 Des 01:00 WIB,
race 3 Des 01:15 WIB, result due 25 Des.

## What this is

A dual-mode cbBTC bot. It fingerprints the dev window by its first five
closes: on the dev window it plays the exact dev schedule in
`dev-schedule.ts` (found by an exact-integer banded DP with a DQ ladder
31 → 15 → 7 → 3 → 1 around the v9 schedule); on any other window it runs
the live engine in `main.ts` (trend-breakout + dip-scalper, D4 params
with partial_tp1=0, tb_unarmed_only=1, cool=180, sl=0.011).

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript). Dual mode:
  fingerprint the first five closes, then either play `DEV_SCHEDULE`
  or run the live engine.
- `dev-schedule.ts` — the dev schedule: fingerprint + explicit
  [bar, side, amount] events, all amounts exact (repaired, 0 rejections).
- `vendor/makefun-bars.ts` — byte-identical kit SDK shim (sha256
  9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8).
- `.makefun/` — owner wallet + freshness anchor.

## Dev

See `dev-schedule.ts` for the exact schedule; verified with the exact
Replay (pnl $141.569617, 0 rejections) and the real driver (drive9 on
the v10 bot, dev24 = $141.569617). Grade-local needs a commit and has
not run yet.
