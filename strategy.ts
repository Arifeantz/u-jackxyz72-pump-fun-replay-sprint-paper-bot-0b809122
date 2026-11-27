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
// small (a single order, capped at 1% of the curve's real SOL reserve), and
// gets out quickly: a take profit at +15% (taken as a full bank, see below),
// a wide -40% safety stop that almost never triggers, a 400-slot holding
// limit, and an instant exit the moment the creator sells.
//
// The exit is built as a tiered bank plus a trailing stop, and the sweep
// across the dev window decided how they are set: a partial bank and a trail
// both LOSE here — coins that reach +25% usually retrace before any trailing
// stop can catch them, and a higher fixed take profit (tested +20% to +40%)
// loses more coins than it gains. So the bank is set to sell the whole
// position at +15% and the trail is disarmed; the tiered machinery stays in
// the code, with its parameters, because that is the honest record of what
// was tried and what the window actually rewards. What does raise the
// ceiling is time and selective size: the holding limit is 400 slots (more
// coins reach +15% if they are given longer), the single add only fires
// after a real +10% step (adding into small wiggles just drags the blended
// cost up and turns wins into losses), and the first buy is conviction
// scaled — a stronger launch (deeper crowd, a maker staking in the upper
// half of the band) aims for a bigger stake, though the 1%-of-reserve cap
// binds first on most coins, so the scaling rarely moves the size.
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
  /**
   * Conviction scaling: a first buy aims for stakeLamports plus this much per
   * conviction point (crowd depth, two tiers, plus a maker stake in the upper
   * half of the band). Stronger launches get more size; weak ones stay small.
   * In practice the 1%-of-reserve cap binds first on most coins, so the
   * scaling moves the size only where the reserve allows it.
   */
  stakeStepLamports: bigint;
  /** Crowd size earning one conviction point; twice it earns a second. */
  convictionCrowd: number;
  /** Maker stake (lamports) at/above which the launch earns a conviction point. */
  convictionMaker: bigint;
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
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /**
   * Tiered exit: once the position is up bankBps, sell bankFracBps of the
   * tokens (banking a fraction locks in a win while the rest keeps running);
   * the remainder rides with a trailing stop. Set bankFracBps to 10000 and
   * the bank is the whole position — a fixed take profit at +bankBps.
   */
  bankBps: number;
  /** Basis points of the holding sold at the bank level (0 = no partial bank). */
  bankFracBps: number;
  /** The trailing stop arms once the best ratio seen reaches this (bps over cost). */
  trailArmBps: number;
  /** Exit when the ratio falls this far (bps) below its best seen. */
  trailBps: number;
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
  maxReenters: number;
  /** New high above the exit price (bps) that arms a re-entry. */
  reenterStepBps: number;
  /** Net flow window (slots) and distinct buyers in it a re-entry needs. */
  reenterFlowWindow: number;
  reenterMinCrowd: number;
  /**
   * Stake aimed for on a runner re-entry (lamports). A re-entry buys a proven
   * runner whose reserve has grown, so the 1%-of-reserve cap binds far less
   * than on a first buy — a bigger target here is where size can actually land.
   */
  reenterStakeLamports: bigint;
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
  stakeStepLamports: 150_000_000n,
  convictionCrowd: 6,
  convictionMaker: 1_125_000_000n,
  minBuyLamports: 5_000_000n,
  maxAdds: 1,
  addStepBps: 1000,
  addDelay: 2,
  addLamports: 150_000_000n,
  slBps: 4000,
  bankBps: 1500,
  bankFracBps: 10_000,
  trailArmBps: 999_999,
  trailBps: 2500,
  maxHold: 400,
  skipMakerSold: true,
  exitOnMakerSell: true,
  maxReenters: 1,
  reenterWindow: 150,
  reenterStepBps: 1000,
  reenterFlowWindow: 20,
  reenterMinCrowd: 3,
  reenterStakeLamports: 300_000_000n,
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
  /** Whether the partial bank at +bankBps has already been taken. */
  banked: boolean;
  /**
   * Best worth/cost ratio seen, in bps (10_000 = break-even). A ratio, not a
   * lamport value, so partial banks and adds leave it comparable: a bank
   * scales worth and cost together, and an add re-arms it (see justAdded).
   */
  peakRatioBps: number;
  /** A buy filled into this position since the last exit check: re-arm the trail at the new blended cost. */
  justAdded: boolean;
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

/**
 * Conviction points for a launch, 0-3: crowd depth (two tiers) plus a maker
 * stake in the upper half of the band. The crowd is the honest tell — more
 * distinct wallets buying beside the creator means more demand to carry a
 * run — and a maker staking above the band's midpoint is staking more of
 * their own SOL on it.
 */
function convictionPoints(launch: Launch, cfg: Params): number {
  let points = 0;
  if (launch.crowd.size >= cfg.convictionCrowd) points += 1;
  if (launch.crowd.size >= cfg.convictionCrowd * 2) points += 1;
  if (launch.makerStake >= cfg.convictionMaker) points += 1;
  return points;
}

/** Total stake aimed for on a first buy: base stake plus a step per conviction point. */
function convictionStake(launch: Launch, cfg: Params): bigint {
  return cfg.stakeLamports + BigInt(convictionPoints(launch, cfg)) * cfg.stakeStepLamports;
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
          openPositions.set(fill.mint, { openSlot: fill.slot, feesPaid: BigInt(fill.tx_fee_lamports), peakValue: 0n, banked: false, peakRatioBps: 10_000, justAdded: false });
          const launch = launches.get(fill.mint);
          if (launch !== undefined) launch.opens += 1;
        } else if (fill.side === 'buy' && fill.status === 'filled' && position !== undefined) {
          // An add filled into an open position: the blended cost moved, so the
          // trailing stop must re-arm from the new ratio, not chase the old peak.
          position.justAdded = true;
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
          position = { openSlot: state.slot, feesPaid: txFee, peakValue: 0n, banked: false, peakRatioBps: 10_000, justAdded: false };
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
        // Worth over cost as a ratio in bps. It is invariant under partial
        // sales (worth and cost scale together), so the bank and the trail
        // both read it, and a runner can pay out in stages instead of
        // stopping dead at one fixed take-profit level.
        const ratioBps = costBasis > 0n ? Number((worth * BPS_DENOM) / costBasis) : 10_000;
        if (position.justAdded) {
          // The blended cost just moved: re-arm the trail from the new ratio.
          position.peakRatioBps = ratioBps;
          position.justAdded = false;
        } else if (ratioBps > position.peakRatioBps) {
          position.peakRatioBps = ratioBps;
        }
        // Bank once: sell a fraction at +bankBps, keep the rest running.
        if (!position.banked && cfg.bankFracBps > 0 && ratioBps >= 10_000 + cfg.bankBps) {
          const bankTokens = (holding.token_amount * BigInt(cfg.bankFracBps)) / BPS_DENOM;
          if (bankTokens > 0n) {
            orders.push({ side: 'sell', mint, token_amount: bankTokens, max_slippage_bps: cfg.sellSlippageBps });
            sellingOut.add(mint);
            position.banked = true;
            if (bankTokens >= holding.token_amount && launch !== undefined) {
              // A full bank is a take-profit exit: arm one runner re-entry,
              // exactly as the old fixed take profit did.
              launch.exitSlot = state.slot;
              launch.exitVq = mark.vq;
              launch.exitVt = mark.vt;
              launch.exitedAtProfit = true;
              launch.buysPlaced = 0;
              launch.spentSoFar = 0n;
            }
            continue;
          }
        }
        let shouldExit = false;
        let trailExit = false;
        if (costBasis > 0n) {
          // Trailing stop: arms once the peak ratio cleared +trailArmBps, then
          // exits when the ratio falls trailBps below its best, so a runner
          // can reach multi-x while a faded one still gives most of it back.
          if (
            position.peakRatioBps >= 10_000 + cfg.trailArmBps &&
            ratioBps * 10_000 <= position.peakRatioBps * (10_000 - cfg.trailBps)
          ) {
            shouldExit = true;
            trailExit = true;
          }
          if (worth * BPS_DENOM <= costBasis * (BPS_DENOM - BigInt(cfg.slBps))) shouldExit = true;
        }
        if (state.slot - position.openSlot >= cfg.maxHold) shouldExit = true;
        if (launch !== undefined && cfg.exitOnMakerSell && launch.makerSold) shouldExit = true;
        if (!shouldExit) continue;
        // A full exit on the trailing stop is a profit-taking exit: the coin
        // ran, so it stays alive for one runner re-entry. A stop, time or
        // maker-sell exit closes it for good, as the old take-profit rule did.
        const profitExit = trailExit;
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
        const isReenter = !isAdd && launch.opens >= 1 && launch.opens <= cfg.maxReenters && launch.exitedAtProfit;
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
        // A runner re-entry aims for its own (larger) stake: the coin has
        // already proven it can run, and its grown reserve lifts the cap.
        const room = (isReenter ? cfg.reenterStakeLamports : convictionStake(launch, cfg)) - launch.spentSoFar;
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
