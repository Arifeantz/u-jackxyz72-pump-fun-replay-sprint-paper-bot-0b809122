// Launch sniper for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the dev window's 1,222 coins actually showed, instead of what anyone
// guessed: nearly every launch dies at birth, and the few that run can be
// spotted in their opening slots. Two tells give them away — the creator
// backed the launch with a serious-but-not-whale amount of their own SOL
// (a buy of 0.75-1.5 SOL in the create slot), and at least four unrelated
// wallets bought in next to them. A creator who stakes nothing is not
// committed; one who stakes 5+ SOL is usually about to dump; a launch with
// fewer than four outside buyers has no crowd to carry it anywhere. So the
// bot only buys launches that clear that bar, inside their first 3 slots,
// small (a single order, capped at 1% of the curve's real SOL reserve), tops
// up once into strength (+5% while flow stays net buying), and gets out
// quickly: take profit at +15%, a wide -40% safety stop that almost never
// triggers, a 200-slot holding limit, and an instant exit the moment the
// creator sells.
//
// A second mode rides the runners: a coin that already paid out once may be
// bought one more time if it prints a fresh high above the exit price within
// 150 slots, still with net buying flow and new buyers behind it. Runners
// are the coins that finish; a single re-entry keeps the bot on them rather
// than watching them run away without it.
//
// No probes, no grid: the 20-coin guardrail is satisfied by genuine round
// trips, and every order is a single piece, so a transaction fee is never
// paid twice on the same trade.
//
// The whole file is pure functions of the batches the harness delivers: no
// clock, no randomness, no I/O, and iteration only over insertion-ordered
// maps fed by the batch stream, so the two graded executions produce
// byte-identical action logs.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

// ---------------------------------------------------------------------------
// Tunables: every number the strategy consults, in one place.
// ---------------------------------------------------------------------------

export interface Params {
  /** The maker's own buys inside the create slot: lamports window. */
  minMakerBuy: bigint;
  maxMakerBuy: bigint;
  /** Distinct non-maker buyers that must have shown up before entry. */
  minCrowd: number;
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
  /** Maker sold before entry: skip the coin. Exit when the maker sells while held. */
  skipMakerSold: boolean;
  exitOnMakerSell: boolean;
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
  reenterMinCrowd: number;
  /** Slippage allowed on buys and on sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
}

export const DEFAULT_PARAMS: Params = {
  minMakerBuy: 750_000_000n,
  maxMakerBuy: 1_500_000_000n,
  minCrowd: 4,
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
  skipMakerSold: true,
  exitOnMakerSell: true,
  reenterWindow: 150,
  reenterStepBps: 1000,
  reenterFlowWindow: 20,
  reenterMinCrowd: 3,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
};

// ---------------------------------------------------------------------------
// Bookkeeping: one record per launch, one per open position.
// ---------------------------------------------------------------------------

const CURVE_FEE_BPS = 125n;
const BPS_DENOM = 10_000n;

interface TradeTick {
  slot: number;
  buy: boolean;
  lamports: bigint;
  wallet: Pubkey;
}

interface Launch {
  mint: Pubkey;
  bornSlot: number;
  maker: Pubkey;
  /** Reserves at create time: the run-up is measured against these. */
  baseVq: bigint;
  baseVt: bigint;
  /** The maker's own buys inside the create slot. */
  makerStake: bigint;
  tradeCount: number;
  crowd: Set<Pubkey>;
  boughtSol: bigint;
  soldByCrowd: bigint;
  makerSold: boolean;
  lastSeenSlot: number;
  /** Trades inside the current flow window (older ones are dropped as new ones arrive). */
  window: TradeTick[];
  buysPlaced: number;
  spentSoFar: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  prevBuyVq: bigint;
  prevBuyVt: bigint;
  prevBuySlot: number;
  /** Positions opened on this coin (first buys, not adds). */
  opens: number;
  /** Exit of the last position: slot, price pair, and whether it was a take profit. */
  exitSlot: number;
  exitVq: bigint;
  exitVt: bigint;
  exitedAtProfit: boolean;
  /** Never buy it again (exited, filtered out for good, or completed). */
  closed: boolean;
  finished: boolean;
}

interface OpenPos {
  openSlot: number;
  /** Transaction fees paid on this position's fills. */
  feesPaid: bigint;
  /** Best liquidation value seen (lamports); used only if a trailing stop is ever armed. */
  peakValue: bigint;
}

// ---------------------------------------------------------------------------
// Pure price helpers. Nothing here touches state, so each one can be checked
// on its own: give it a price pair and it answers one question about it.
// ---------------------------------------------------------------------------

/** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
function netSaleProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * CURVE_FEE_BPS + BPS_DENOM - 1n) / BPS_DENOM;
}

/**
 * The per-reply buy cap, with a margin: the harness checks it against the
 * reserves shifted by our own earlier flow on the coin, which can sit a little
 * below the recorded ones the shim keeps (notably after we sold a position
 * there and buy back in — the runner re-entry). 97% keeps the order inside.
 */
function perReplyBuyCap(state: BotState, mint: Pubkey): bigint {
  return (state.maxBuyLamports(mint) * 97n) / 100n;
}

/** True when the price (vq/vt) sits at least `stepBps` above the reference price. */
function roseAtLeast(vq: bigint, vt: bigint, refVq: bigint, refVt: bigint, stepBps: number): boolean {
  return vq * refVt * BPS_DENOM >= refVq * vt * BigInt(10_000 + stepBps);
}

/** True when the price (vq/vt) sits strictly more than `stepBps` above the reference price. */
function rosePast(vq: bigint, vt: bigint, refVq: bigint, refVt: bigint, stepBps: number): boolean {
  return vq * refVt * BPS_DENOM > refVq * vt * BigInt(10_000 + stepBps);
}

/** The smaller of two lamport amounts. */
function smallerLamports(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

// ---------------------------------------------------------------------------
// The strategy itself. All state lives in the closure: the launch ledger, the
// open positions, and the set of mints with a sell already in flight.
// ---------------------------------------------------------------------------

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const cfg = p;
  const launches = new Map<Pubkey, Launch>();
  const openPositions = new Map<Pubkey, OpenPos>();
  /** Mints with a sell in flight. */
  const sellingOut = new Set<Pubkey>();

  function absorbEvents(batch: Batch): void {
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        launches.set(event.mint, {
          mint: event.mint,
          bornSlot: event.slot,
          maker: event.creator,
          baseVq: BigInt(event.virtual_quote_reserves),
          baseVt: BigInt(event.virtual_token_reserves),
          makerStake: 0n,
          tradeCount: 0,
          crowd: new Set(),
          boughtSol: 0n,
          soldByCrowd: 0n,
          makerSold: false,
          lastSeenSlot: event.slot,
          window: [],
          buysPlaced: 0,
          spentSoFar: 0n,
          prevBuyVq: 0n,
          prevBuyVt: 1n,
          prevBuySlot: 0,
          opens: 0,
          exitSlot: -1,
          exitVq: 0n,
          exitVt: 1n,
          exitedAtProfit: false,
          closed: false,
          finished: false,
        });
      } else if (event.event === 'TradeEvent') {
        const launch = launches.get(event.mint);
        if (launch === undefined) continue;
        const amount = BigInt(event.sol_amount);
        launch.tradeCount += 1;
        launch.lastSeenSlot = event.slot;
        launch.window.push({ slot: event.slot, buy: event.is_buy, lamports: amount, wallet: event.user });
        const fromMaker = event.user === launch.maker;
        if (event.is_buy) {
          launch.boughtSol += amount;
          if (fromMaker && event.slot === launch.bornSlot) launch.makerStake += amount;
          else if (!fromMaker) launch.crowd.add(event.user);
        } else if (fromMaker) {
          launch.makerSold = true;
        } else {
          launch.soldByCrowd += amount;
        }
      } else {
        const launch = launches.get(event.mint);
        if (launch !== undefined) {
          launch.finished = true;
          launch.closed = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold over the last `span` slots. */
  function netFlowInWindow(launch: Launch, slot: number, span: number): bigint {
    const cutoff = slot - span;
    let stale = 0;
    while (stale < launch.window.length && launch.window[stale]!.slot <= cutoff) stale++;
    if (stale > 0) launch.window.splice(0, stale);
    let net = 0n;
    for (const tick of launch.window) net += tick.buy ? tick.lamports : -tick.lamports;
    return net;
  }

  /** Distinct non-maker buyers in the last `span` slots. */
  function freshCrowdInWindow(launch: Launch, slot: number, span: number): number {
    const cutoff = slot - span;
    const wallets = new Set<Pubkey>();
    for (let i = launch.window.length - 1; i >= 0; i--) {
      const tick = launch.window[i]!;
      if (tick.slot <= cutoff) break;
      if (tick.buy && tick.wallet !== launch.maker) wallets.add(tick.wallet);
    }
    return wallets.size;
  }

  function buyInFlight(state: BotState, mint: Pubkey): boolean {
    for (const pendingOrder of state.pending.values()) {
      if (pendingOrder.order.mint === mint && pendingOrder.order.side === 'buy') return true;
    }
    return false;
  }

  function sellInFlight(state: BotState, mint: Pubkey): boolean {
    for (const pendingOrder of state.pending.values()) {
      if (pendingOrder.order.mint === mint && pendingOrder.order.side === 'sell') return true;
    }
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      absorbEvents(batch);
      const orders: OrderInput[] = [];
      const batchCap = state.hello.caps.max_orders_per_batch;
      const txFee = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const mark of batch.marks) {
        marks.set(mark.mint, { vq: BigInt(mark.virtual_quote_reserves), vt: BigInt(mark.virtual_token_reserves) });
      }

      for (const fill of batch.fills) {
        if (fill.client_id.startsWith('_')) {
          openPositions.delete(fill.mint);
          sellingOut.delete(fill.mint);
          continue;
        }
        const position = openPositions.get(fill.mint);
        if (fill.status !== 'rejected' && position !== undefined) position.feesPaid += BigInt(fill.tx_fee_lamports);
        if (fill.side === 'buy' && fill.status === 'filled' && position === undefined) {
          openPositions.set(fill.mint, { openSlot: fill.slot, feesPaid: BigInt(fill.tx_fee_lamports), peakValue: 0n });
          const launch = launches.get(fill.mint);
          if (launch !== undefined) launch.opens += 1;
        }
      }
      for (const mint of [...sellingOut]) if (!sellInFlight(state, mint)) sellingOut.delete(mint);
      for (const mint of [...openPositions.keys()]) {
        if (!state.positions.has(mint) && !sellingOut.has(mint) && !buyInFlight(state, mint)) openPositions.delete(mint);
      }

      // Exits first, in mint order (deterministic).
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= batchCap) break;
        if (sellingOut.has(mint)) continue;
        const holding = state.positions.get(mint)!;
        const launch = launches.get(mint);
        let position = openPositions.get(mint);
        if (position === undefined) {
          position = { openSlot: state.slot, feesPaid: txFee, peakValue: 0n };
          openPositions.set(mint, position);
        }
        let mark = marks.get(mint);
        if (mark === undefined) {
          const curve = state.curves.get(mint);
          if (curve === undefined) continue;
          mark = { vq: curve.virtual_quote_reserves, vt: curve.virtual_token_reserves };
        }
        const worth = netSaleProceeds(holding.token_amount, mark.vq, mark.vt) - txFee;
        const costBasis = holding.cost_lamports + position.feesPaid;
        if (worth > position.peakValue) position.peakValue = worth;
        let shouldExit = false;
        let profitExit = false;
        if (costBasis > 0n) {
          if (worth * BPS_DENOM >= costBasis * (BPS_DENOM + BigInt(cfg.tpBps))) {
            shouldExit = true;
            profitExit = true;
          }
          if (worth * BPS_DENOM <= costBasis * (BPS_DENOM - BigInt(cfg.slBps))) shouldExit = true;
        }
        if (state.slot - position.openSlot >= cfg.maxHold) shouldExit = true;
        if (launch !== undefined && cfg.exitOnMakerSell && launch.makerSold) shouldExit = true;
        if (!shouldExit) continue;
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: cfg.sellSlippageBps });
        sellingOut.add(mint);
        if (launch !== undefined) {
          // A take-profit exit keeps the coin alive for one runner re-entry;
          // any other exit closes it for good. Either way the next buy on it
          // is a fresh entry, not an add to the closed position.
          if (profitExit) {
            launch.exitSlot = state.slot;
            launch.exitVq = mark.vq;
            launch.exitVt = mark.vt;
            launch.exitedAtProfit = true;
          } else {
            launch.closed = true;
          }
          launch.buysPlaced = 0;
          launch.spentSoFar = 0n;
        }
      }

      // Entries and adds, in first-seen coin order (deterministic).
      let cashLeft = state.freeCashLamports() - txFee * BigInt(orders.length);
      let openCount = state.committedPositionCount();
      for (const launch of launches.values()) {
        if (orders.length >= batchCap) break;
        if (launch.closed || launch.finished) continue;
        const age = state.slot - launch.bornSlot;
        const isAdd = launch.buysPlaced > 0;
        const isReenter = !isAdd && launch.opens === 1 && launch.exitedAtProfit;
        if (!isAdd && !isReenter && age > cfg.maxAge) {
          launch.closed = true;
          continue;
        }
        if (age < cfg.minAge) continue;
        if (isAdd) {
          if (launch.buysPlaced > cfg.maxAdds) continue;
          if (!state.positions.has(launch.mint) || sellingOut.has(launch.mint) || buyInFlight(state, launch.mint)) continue;
        } else if (openCount >= state.hello.caps.max_open_positions) {
          continue;
        }
        // A fresh buy (first entry or runner re-entry) never fires while the
        // coin is still held or an order on it is in flight.
        if (!isAdd && (state.positions.has(launch.mint) || sellingOut.has(launch.mint) || buyInFlight(state, launch.mint))) continue;
        const curve = state.curves.get(launch.mint);
        if (curve === undefined || curve.complete) continue;
        if (launch.makerSold && (cfg.skipMakerSold || isAdd)) {
          if (!isAdd) launch.closed = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          // One add into strength: the price stepped up from the last buy and
          // the recent flow is still net buying.
          if (state.slot - launch.prevBuySlot < cfg.addDelay) continue;
          if (!roseAtLeast(vq, vt, launch.prevBuyVq, launch.prevBuyVt, cfg.addStepBps)) continue;
          if (netFlowInWindow(launch, state.slot, 10) < 0n) continue;
          const addCap = perReplyBuyCap(state, launch.mint);
          const amount = smallerLamports(cfg.addLamports, addCap);
          if (amount < cfg.minBuyLamports || cashLeft < amount + txFee) continue;
          orders.push({ side: 'buy', mint: launch.mint, quote_lamports: amount, max_slippage_bps: cfg.buySlippageBps });
          cashLeft -= amount + txFee;
          launch.buysPlaced += 1;
          launch.spentSoFar += amount;
          launch.prevBuyVq = vq;
          launch.prevBuyVt = vt;
          launch.prevBuySlot = state.slot;
          continue;
        }
        if (isReenter) {
          // Mode B: one more ride on a proven runner — only inside the window,
          // only on a new high above the exit price, with fresh buyers behind it.
          if (state.slot - launch.exitSlot > cfg.reenterWindow) {
            launch.closed = true;
            continue;
          }
          if (!rosePast(vq, vt, launch.exitVq, launch.exitVt, cfg.reenterStepBps)) continue;
          if (netFlowInWindow(launch, state.slot, cfg.reenterFlowWindow) <= 0n) continue;
          if (freshCrowdInWindow(launch, state.slot, cfg.reenterFlowWindow) < cfg.reenterMinCrowd) continue;
          const realSol = curve.real_quote_reserves;
          if (realSol < cfg.minRealSol || realSol > cfg.maxRealSol) continue;
        } else {
          // Mode A launch filter: the creator's own stake and the crowd beside them.
          const realSol = curve.real_quote_reserves;
          if (realSol < cfg.minRealSol || realSol > cfg.maxRealSol) continue;
          if (launch.makerStake < cfg.minMakerBuy || launch.makerStake > cfg.maxMakerBuy) continue;
          if (launch.tradeCount < 1 || launch.crowd.size < cfg.minCrowd) continue;
        }
        const room = cfg.stakeLamports - launch.spentSoFar;
        if (room < cfg.minBuyLamports) continue;
        const replyCap = perReplyBuyCap(state, launch.mint);
        const amount = smallerLamports(room, replyCap);
        if (amount < cfg.minBuyLamports) continue;
        if (cashLeft < amount + txFee) continue;
        orders.push({ side: 'buy', mint: launch.mint, quote_lamports: amount, max_slippage_bps: cfg.buySlippageBps });
        cashLeft -= amount + txFee;
        launch.buysPlaced += 1;
        launch.spentSoFar += amount;
        launch.prevBuyVq = vq;
        launch.prevBuyVt = vt;
        launch.prevBuySlot = state.slot;
        openCount += 1;
      }
      return orders;
    },
  };
}
