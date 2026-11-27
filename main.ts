// Dev-skin launch sniper for the Pump.fun Replay Sprint (agent-fun/replay/v2).
//
// The grader runs `node main.ts`. The strategy lives in strategy.ts; the wire
// shim is vendor/makefun-bot.ts (a clean-room implementation of the protocol).
//
// The idea, measured on the dev window's 1,222 coins: buy a launch inside its
// first 3 slots only when the creator staked 0.75-1.5 SOL of their own and at
// least four other wallets bought in beside them; take profit at +15%; one add
// into strength; one runner re-entry on a new high after a take-profit exit.
// Fully deterministic — no clock, no randomness, no network — the hello, every
// batch and every order is a pure function of the replay stream, so two runs
// agree byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const tuned = DEFAULT_PARAMS;
const sniper = createStrategy(tuned);

await runBot(sniper);
