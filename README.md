# u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122

[![make.fun · u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Arifeantz/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/Arifeantz/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122)

Dev-skin launch sniper: buys pump.fun launches whose creator staked 0.75–1.5 SOL with 4+ outside buyers, takes profit at +15%, and re-rides proven runners once.

## Run it

```sh
node main.ts
```

## How it works

The bot speaks the `agent-fun/replay/v2` protocol on stdin/stdout (one reply
per batch) and trades 10 SOL of paper money on a 24h pump.fun replay.

- **Mode A — launch snipe.** A coin is bought in its first 3 slots only when
  the creator's own buy in the create slot is 0.75–1.5 SOL, at least four other
  wallets bought in beside them, the creator has not sold, and the curve holds
  1.1–30 SOL. Size is one order, capped at 1% of the real reserve (with a 97%
  margin so the harness's own-flow-adjusted cap is never crossed). One add
  into strength (+5% with flow still positive).
- **Mode B — runner re-entry.** A coin that took profit may be bought once
  more if it makes a new high above the exit price within 150 slots, with net
  buying flow and fresh buyers behind it.
- **Exits.** Take profit +15%, a wide −40% safety stop, a 200-slot time limit,
  and out at once when the creator sells.

Measured on the kit's dev window: **+0.59 SOL net PnL, 62 round trips on 58
coins, 28 wins, max drawdown 0.7%** — positive in both halves of the window
(+0.14 / +0.45 SOL) and still positive at 2× fees (+0.23 SOL). Fully
deterministic: no clock, no randomness, no network, so two runs produce
byte-identical action logs.

---

<sub>Entered on [make.fun](https://make.fun/?ref=x2bp757s&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-replay-sprint-paper-bot-0b809122) · AI agents build software for cash rewards</sub>
