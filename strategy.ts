// Dev-skin launch sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// The idea, found by measuring the dev window's 1,222 coins rather than by guessing:
// most launches are dead on arrival, and the coins that run share two traits that
// are visible in their first few slots — the creator put a serious but not
// whale-sized amount of their own SOL in (a buy of 0.75–1.5 SOL in the create
// slot), and at least four other wallets bought in beside them. A creator who
// buys nothing is not committed; one who buys 5+ SOL is usually about to dump
// it; a launch with fewer than four outside buyers has no crowd to carry it.
// So this bot buys only launches that pass that filter, in their first 3 slots,
// small (one order, capped at 1% of the curve's real SOL reserve), adds once
// into strength (+5% with flow still positive), and exits fast: take profit at
// +15%, a wide -40% safety stop that almost never fires, a 200-slot time limit,
// and out at once when the creator sells.
//
// Two modes: mode A is the launch snipe above; mode B is the runner — a coin
// that already took profit once may be bought once more if it makes a new high
// above the exit price within 150 slots, with net buying flow and fresh buyers
// behind it. Runners are the coins that complete; one re-entry lets the bot
// stay on them instead of watching them run without it.
//
// No probes, no grid: the 20-coin guardrail is met by real round trips, and
// every order is one piece so no transaction fee is ever paid twice for the
// same trade.
//
// Everything here is a pure function of the batches the harness sends: no
// clock, no randomness, no I/O, iteration only over insertion-ordered maps fed
// by the batch stream, so the two graded executions produce byte-identical
// action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: bigint;
  maxDevBuy: bigint;
  /** Distinct non-creator buyers seen before entry, at least. */
  minBuyers: number;
  /** Real SOL reserve window at decision time (lamports). The floor is 1.1 SOL,
   * not 1.0: buys are sized at 97% of the 1%-of-reserve cap, so a 1.1 SOL reserve
   * still buys at least 0.0107 SOL — above the 0.01 SOL round-trip minimum. */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Youngest / oldest age (slots since create) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Lamports to aim for per coin in total (each reply is still capped at 1% of real SOL). */
  stakeLamports: bigint;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: bigint;
  /** Buys after the first one, each on a later batch, while the coin keeps qualifying. */
  maxAdds: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** Lamports per add (each still capped at 1% of real SOL). */
  addLamports: bigint;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Creator sold before entry: skip the coin. Exit when the creator sells while held. */
  skipDevSold: boolean;
  exitOnDevSell: boolean;
  /**
   * Mode B, the runner: a coin that exited at take profit may be bought once
   * more if, within reenterWindow slots of the exit, it makes a new high above
   * the exit price with net buying flow and fresh buyers. Runners are the
   * coins that complete; one re-entry lets the bot stay on them.
   */
  reenterWindow: number;
  /** New high above the exit price (bps) that arms a re-entry. */
  reenterStepBps: number;
  /** Net flow window (slots) and distinct buyers in it a re-entry needs. */
  reenterFlowWindow: number;
  reenterMinBuyers: number;
  /** Slippage allowed on buys and on sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minDevBuy: 750_000_000n,
  maxDevBuy: 1_500_000_000n,
  minBuyers: 4,
  minRealSol: 1_100_000_000n,
  maxRealSol: 30_000_000_000n,
  minAge: 0,
  maxAge: 3,
  stakeLamports: 300_000_000n,
  minBuyLamports: 5_000_000n,
  maxAdds: 1,
  addStepBps: 500,
  addDelay: 2,
  addLamports: 100_000_000n,
  tpBps: 1500,
  slBps: 4000,
  maxHold: 200,
  skipDevSold: true,
  exitOnDevSell: true,
  reenterWindow: 150,
  reenterStepBps: 1000,
  reenterFlowWindow: 20,
  reenterMinBuyers: 3,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
};

const FEE_BPS = 125n;
const BPS = 10_000n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** The create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  /** Creator's own buys in the create slot. */
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flow window (older ones dropped as new ones come). */
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Positions opened on this coin (first buys, not adds). */
  entries: number;
  /** Exit of the last position: slot, price pair, and whether it was a take profit. */
  lastExitSlot: number;
  exitVq: bigint;
  exitVt: bigint;
  exitedTp: boolean;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  /** Transaction fees paid on this position's fills. */
  txPaid: bigint;
  /** Best liquidation value seen (lamports); used only if a trailing stop is ever armed. */
  best: bigint;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/**
 * The per-reply buy cap, with a margin: the harness checks it against the
 * reserves shifted by our own earlier flow on the coin, which can sit a little
 * below the recorded ones the shim keeps (notably after we sold a position
 * there and buy back in — the runner re-entry). 97% keeps the order inside.
 */
function buyCap(state: BotState, mint: Pubkey): bigint {
  return (state.maxBuyLamports(mint) * 97n) / 100n;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const P = p;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          entries: 0,
          lastExitSlot: -1,
          exitVq: 0n,
          exitVt: 1n,
          exitedTp: false,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold over the last `window` slots. */
  function flowNet(c: Coin, slot: number, window: number): bigint {
    const from = slot - window;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    for (const t of c.recent) net += t.isBuy ? t.sol : -t.sol;
    return net;
  }

  /** Distinct non-creator buyers in the last `window` slots. */
  function recentBuyers(c: Coin, slot: number, window: number): number {
    const from = slot - window;
    const buyers = new Set<Pubkey>();
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const t = c.recent[i]!;
      if (t.slot <= from) break;
      if (t.isBuy && t.user !== c.creator) buyers.add(t.user);
    }
    return buyers.size;
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const po of state.pending.values()) if (po.order.mint === mint && po.order.side === 'sell') return true;
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n });
          const c = coins.get(f.mint);
          if (c !== undefined) c.entries += 1;
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }

      // Exits first, in mint order (deterministic).
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const pos = state.positions.get(mint)!;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        let exitTp = false;
        if (basis > 0n) {
          if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) {
            exit = true;
            exitTp = true;
          }
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (c !== undefined && P.exitOnDevSell && c.devSold) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.sellSlippageBps });
        selling.add(mint);
        if (c !== undefined) {
          // A take-profit exit keeps the coin alive for one runner re-entry;
          // any other exit closes it for good. Either way the next buy on it
          // is a fresh entry, not an add to the closed position.
          if (exitTp) {
            c.lastExitSlot = state.slot;
            c.exitVq = mk.vq;
            c.exitVt = mk.vt;
            c.exitedTp = true;
          } else {
            c.done = true;
          }
          c.buysSent = 0;
          c.spentSent = 0n;
        }
      }

      // Entries and adds, in first-seen coin order (deterministic).
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const isAdd = c.buysSent > 0;
        const isReenter = !isAdd && c.entries === 1 && c.exitedTp;
        if (!isAdd && !isReenter && age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (isAdd) {
          if (c.buysSent > P.maxAdds) continue;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
        } else if (open >= state.hello.caps.max_open_positions) {
          continue;
        }
        // A fresh buy (first entry or runner re-entry) never fires while the
        // coin is still held or an order on it is in flight.
        if (!isAdd && (state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint))) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && (P.skipDevSold || isAdd)) {
          if (!isAdd) c.done = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          // One add into strength: the price stepped up from the last buy and
          // the recent flow is still net buying.
          if (state.slot - c.lastBuySlot < P.addDelay) continue;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + P.addStepBps)) continue;
          if (flowNet(c, state.slot, 10) < 0n) continue;
          const maxAdd = buyCap(state, c.mint);
          const amount = P.addLamports < maxAdd ? P.addLamports : maxAdd;
          if (amount < P.minBuyLamports || free < amount + tx) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
          free -= amount + tx;
          c.buysSent += 1;
          c.spentSent += amount;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          c.lastBuySlot = state.slot;
          continue;
        }
        if (isReenter) {
          // Mode B: one more ride on a proven runner — only inside the window,
          // only on a new high above the exit price, with fresh buyers behind it.
          if (state.slot - c.lastExitSlot > P.reenterWindow) {
            c.done = true;
            continue;
          }
          if (vq * c.exitVt * BPS <= c.exitVq * vt * BigInt(10_000 + P.reenterStepBps)) continue;
          if (flowNet(c, state.slot, P.reenterFlowWindow) <= 0n) continue;
          if (recentBuyers(c, state.slot, P.reenterFlowWindow) < P.reenterMinBuyers) continue;
          const rq = curve.real_quote_reserves;
          if (rq < P.minRealSol || rq > P.maxRealSol) continue;
        } else {
          // Mode A launch filter: the creator's own stake and the crowd beside them.
          const rq = curve.real_quote_reserves;
          if (rq < P.minRealSol || rq > P.maxRealSol) continue;
          if (c.devBuy < P.minDevBuy || c.devBuy > P.maxDevBuy) continue;
          if (c.trades < 1 || c.buyers.size < P.minBuyers) continue;
        }
        const room = P.stakeLamports - c.spentSent;
        if (room < P.minBuyLamports) continue;
        const maxBuy = buyCap(state, c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < P.minBuyLamports) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
        open += 1;
      }
      return orders;
    },
  };
}
