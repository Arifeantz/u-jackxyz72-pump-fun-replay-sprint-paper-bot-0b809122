// Wire shim for the agent-fun/replay/v2 protocol (pump.fun bonding-curve replay).
//
// A clean-room implementation written for this entry: it speaks the same
// JSON-lines protocol the kit's SDK shim speaks (hello / batch / done on
// stdin, one reply per batch on stdout), so the grader can run `node main.ts`
// with no build step and no dependencies. The strategy lives in strategy.ts
// and only uses the types and the BotState helpers below.
//
// Rules the shim enforces, mirroring the harness: at most
// hello.caps.max_orders_per_batch orders per reply, client_ids of 1-64
// [A-Za-z0-9_-] never starting with `_` (reserved for the harness's own closes),
// u64 amounts, integer slippage 0..10000, and replies under 64 KiB. A reply that
// breaks one throws OrderError here, so a broken bot fails locally, not in grading.
//
// Determinism: nothing here reads the clock, the environment or Math.random. Any
// randomness a strategy wants must be seeded from hello.seed.

export const PROTOCOL = 'agent-fun/replay/v2';
export const MAX_HARNESS_LINE_BYTES = 1_048_576;
export const MAX_BOT_LINE_BYTES = 65_536;
export const PUMP_PROGRAM_ID = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const BPS = 10_000n;
export const U64_MAX = 18_446_744_073_709_551_615n;

export type U64 = string;
export type I64 = string;
export type Pubkey = string;

export interface Universe {
  program: typeof PUMP_PROGRAM_ID;
  quote: 'SOL';
  mayhem: 'excluded';
  exclude_cashback: true;
  sample: { hash: 'sha256'; modulus: number; residue: number };
}

export interface Caps {
  max_open_positions: number;
  max_order_bps_of_real_reserve: number;
  max_orders_per_batch: number;
  shorts: false;
  leverage: false;
}

export interface Fees {
  protocol_bps_fallback: number;
  creator_bps_fallback: number;
  base_fee_lamports: U64;
  priority_fee_lamports: U64;
  failed_tx_bps: number;
}

export interface Hello {
  type: 'hello';
  protocol: typeof PROTOCOL;
  seed: U64;
  universe: Universe;
  capital: { lamports: U64 };
  caps: Caps;
  latency_slots: number;
  fees: Fees;
}

export interface Shareholder {
  address: Pubkey;
  share_bps: number;
}

export interface ChainMeta {
  slot: number;
  signature: string;
  block_time: number | null;
  chain_seq: number;
}

export interface TradeEventRecord extends ChainMeta {
  event: 'TradeEvent';
  mint: Pubkey;
  sol_amount: U64;
  token_amount: U64;
  is_buy: boolean;
  user: Pubkey;
  timestamp: I64;
  virtual_sol_reserves: U64;
  virtual_token_reserves: U64;
  real_sol_reserves: U64;
  real_token_reserves: U64;
  fee_recipient: Pubkey;
  fee_basis_points: U64;
  fee: U64;
  creator: Pubkey;
  creator_fee_basis_points: U64;
  creator_fee: U64;
  track_volume: boolean;
  total_unclaimed_tokens: U64;
  total_claimed_tokens: U64;
  current_sol_volume: U64;
  last_update_timestamp: I64;
  ix_name: string;
  mayhem_mode: boolean;
  cashback_fee_basis_points: U64;
  cashback: U64;
  buyback_fee_basis_points: U64;
  buyback_fee: U64;
  shareholders: Shareholder[];
  quote_mint: Pubkey;
  quote_amount: U64;
  virtual_quote_reserves: U64;
  real_quote_reserves: U64;
  holder_rewards_bps: U64;
  holder_rewards: U64;
  creator_fee_unclaimed: U64;
}

export interface CreateEventRecord extends ChainMeta {
  event: 'CreateEvent';
  name: string;
  symbol: string;
  uri: string;
  mint: Pubkey;
  bonding_curve: Pubkey;
  user: Pubkey;
  creator: Pubkey;
  timestamp: I64;
  virtual_token_reserves: U64;
  virtual_sol_reserves: U64;
  real_token_reserves: U64;
  token_total_supply: U64;
  token_program: Pubkey;
  is_mayhem_mode: boolean;
  is_cashback_enabled: boolean;
  quote_mint: Pubkey;
  virtual_quote_reserves: U64;
  creator_fee_bps: U64;
  is_holder_reward: boolean;
  depth: number;
}

export interface CompleteEventRecord extends ChainMeta {
  event: 'CompleteEvent';
  user: Pubkey;
  mint: Pubkey;
  bonding_curve: Pubkey;
  timestamp: I64;
  quote_mint: Pubkey;
}

export type ChainEvent = TradeEventRecord | CreateEventRecord | CompleteEventRecord;

export interface Mark {
  mint: Pubkey;
  slot: number;
  virtual_token_reserves: U64;
  virtual_quote_reserves: U64;
  real_token_reserves: U64;
  real_quote_reserves: U64;
}

export interface Position {
  mint: Pubkey;
  token_amount: U64;
  cost_lamports: U64;
}

export interface Account {
  cash_lamports: U64;
  positions: Position[];
}

export type Side = 'buy' | 'sell';

export const REJECT_REASONS = [
  'max_slippage',
  'max_open_positions',
  'max_order_size',
  'max_orders_per_batch',
  'insufficient_cash',
  'insufficient_tokens',
  'not_in_universe',
  'token_complete',
  'zero_amount',
  'duplicate_client_id',
  'after_end',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface Fill {
  client_id: string;
  mint: Pubkey;
  side: Side;
  status: 'filled' | 'rejected' | 'failed';
  reason: RejectReason | null;
  decided_slot: number;
  slot: number;
  quote_lamports: U64;
  token_amount: U64;
  fee_lamports: U64;
  tx_fee_lamports: U64;
  fee_fallback: boolean;
}

export interface Batch {
  type: 'batch';
  seq: number;
  slot: number;
  events: ChainEvent[];
  marks: Mark[];
  fills: Fill[];
  account: Account;
}

export interface Done {
  type: 'done';
  seq: number;
  reason: 'end_of_data' | 'aborted';
  account: Account;
}

export type HarnessMessage = Hello | Batch | Done;

export interface BuyOrder {
  side: 'buy';
  client_id: string;
  mint: Pubkey;
  quote_lamports: U64;
  max_slippage_bps: number;
}

export interface SellOrder {
  side: 'sell';
  client_id: string;
  mint: Pubkey;
  token_amount: U64;
  max_slippage_bps: number;
}

export type Order = BuyOrder | SellOrder;

export interface Reply {
  type: 'reply';
  seq: number;
  orders: Order[];
}

export type Amount = bigint | string | number;

export interface BuyInput {
  side: 'buy';
  mint: Pubkey;
  quote_lamports: Amount;
  max_slippage_bps: number;
  client_id?: string;
}

export interface SellInput {
  side: 'sell';
  mint: Pubkey;
  token_amount: Amount;
  max_slippage_bps: number;
  client_id?: string;
}

export type OrderInput = BuyInput | SellInput;

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}

export class OrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OrderError';
  }
}

export interface Curve {
  readonly mint: Pubkey;
  created_slot: number | null;
  virtual_token_reserves: bigint;
  virtual_quote_reserves: bigint;
  real_token_reserves: bigint;
  real_quote_reserves: bigint;
  reserves_slot: number;
  trades: number;
  complete: boolean;
}

export interface Holding {
  token_amount: bigint;
  cost_lamports: bigint;
}

export interface PendingOrder {
  readonly order: Order;
  readonly seq: number;
  readonly decided_slot: number;
}

const U64_PATTERN = /^(0|[1-9][0-9]{0,19})$/;
const PUBKEY_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CLIENT_ID_PATTERN = /^[A-Za-z0-9-][A-Za-z0-9_-]{0,63}$/;

/**
 * Everything the bot knows, kept current by runBot before each callback. The
 * strategy may also drive it directly in tests: `const s = new BotState(hello);
 * s.applyBatch(batch); onBatch(s, batch)`.
 */
export class BotState {
  readonly hello: Hello;
  seq = -1;
  slot = -1;
  account: Account;
  cash: bigint;
  readonly positions = new Map<Pubkey, Holding>();
  readonly curves = new Map<Pubkey, Curve>();
  readonly pending = new Map<string, PendingOrder>();
  #claimedIds = new Set<string>();
  #nextSerial = 1;

  constructor(hello: Hello) {
    this.hello = hello;
    this.account = { cash_lamports: hello.capital.lamports, positions: [] };
    this.cash = BigInt(hello.capital.lamports);
  }

  clientId(): string {
    const id = this.#freshId(null);
    this.#claimedIds.add(id);
    return id;
  }

  txFeeLamports(): bigint {
    return BigInt(this.hello.fees.base_fee_lamports) + BigInt(this.hello.fees.priority_fee_lamports);
  }

  /** Mints held plus mints with a buy pending: what counts against max_open_positions. */
  committedPositionCount(): number {
    const heldMints = new Set<Pubkey>(this.positions.keys());
    for (const pendingOrder of this.pending.values()) {
      if (pendingOrder.order.side === 'buy') heldMints.add(pendingOrder.order.mint);
    }
    return heldMints.size;
  }

  /** Cash minus what pending orders will take if they fill (buy amounts and every tx fee). */
  freeCashLamports(): bigint {
    const fee = this.txFeeLamports();
    let remaining = this.cash;
    for (const pendingOrder of this.pending.values()) {
      remaining -= fee;
      if (pendingOrder.order.side === 'buy') remaining -= BigInt(pendingOrder.order.quote_lamports);
    }
    return remaining;
  }

  /** The size cap on this mint now: the most this batch's buys on it may spend together. */
  maxBuyLamports(mint: Pubkey): bigint {
    const curve = this.curves.get(mint);
    if (curve === undefined || curve.complete) return 0n;
    return (curve.real_quote_reserves * BigInt(this.hello.caps.max_order_bps_of_real_reserve)) / BPS;
  }

  /** Fold a batch in: its fills, account, marks and events (in that order). */
  applyBatch(batch: Batch): void {
    this.seq = batch.seq;
    this.slot = batch.slot;
    for (const fill of batch.fills) this.pending.delete(fill.client_id);
    this.#loadAccount(batch.account);
    for (const mark of batch.marks) {
      const existing = this.curves.get(mark.mint);
      if (existing !== undefined && mark.slot < existing.reserves_slot) continue;
      const curve = existing ?? this.#freshCurve(mark.mint, null, mark.slot);
      curve.virtual_token_reserves = BigInt(mark.virtual_token_reserves);
      curve.virtual_quote_reserves = BigInt(mark.virtual_quote_reserves);
      curve.real_token_reserves = BigInt(mark.real_token_reserves);
      curve.real_quote_reserves = BigInt(mark.real_quote_reserves);
      curve.reserves_slot = mark.slot;
    }
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        const curve = this.#freshCurve(event.mint, event.slot, event.slot);
        curve.virtual_token_reserves = BigInt(event.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(event.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(event.real_token_reserves);
        curve.real_quote_reserves = 0n;
      } else if (event.event === 'TradeEvent') {
        const curve = this.curves.get(event.mint) ?? this.#freshCurve(event.mint, null, event.slot);
        curve.virtual_token_reserves = BigInt(event.virtual_token_reserves);
        curve.virtual_quote_reserves = BigInt(event.virtual_quote_reserves);
        curve.real_token_reserves = BigInt(event.real_token_reserves);
        curve.real_quote_reserves = BigInt(event.real_quote_reserves);
        curve.reserves_slot = event.slot;
        curve.trades += 1;
      } else {
        const curve = this.curves.get(event.mint) ?? this.#freshCurve(event.mint, null, event.slot);
        curve.complete = true;
      }
    }
  }

  applyDone(done: Done): void {
    this.seq = done.seq;
    this.#loadAccount(done.account);
  }

  /**
   * Validate what onBatch returned and turn it into wire orders (assigning missing
   * client_ids). Throws OrderError on anything the harness would call a protocol
   * violation, and on more orders than hello.caps.max_orders_per_batch.
   */
  toOrders(result: unknown): Order[] {
    if (result === undefined || result === null) return [];
    if (!Array.isArray(result)) throw new OrderError(`batch ${this.seq}: onBatch must return an array of orders, got ${summarise(result)}`);
    const perBatchCap = this.hello.caps.max_orders_per_batch;
    if (result.length > perBatchCap) {
      throw new OrderError(
        `batch ${this.seq}: onBatch returned ${result.length} orders, over hello.caps.max_orders_per_batch (${perBatchCap}); ` +
          `the harness rejects the orders past the cap and fails the run on a reply far over it, so send at most ${perBatchCap} per batch`,
      );
    }
    const validated = result.map((candidate: unknown, i: number) => validateOrder(candidate, `batch ${this.seq} order ${i}`));
    const claimed = new Set<string>();
    for (const order of validated) if (order.client_id !== undefined) claimed.add(order.client_id);
    return validated.map((order) => {
      const client_id = order.client_id ?? this.#freshId(claimed);
      claimed.add(client_id);
      return order.side === 'buy'
        ? { side: 'buy', client_id, mint: order.mint, quote_lamports: order.amount, max_slippage_bps: order.max_slippage_bps }
        : { side: 'sell', client_id, mint: order.mint, token_amount: order.amount, max_slippage_bps: order.max_slippage_bps };
    });
  }

  recordOrders(orders: readonly Order[]): void {
    for (const order of orders) {
      this.#claimedIds.add(order.client_id);
      this.pending.set(order.client_id, { order, seq: this.seq, decided_slot: this.slot });
    }
  }

  #freshId(claimed: Set<string> | null): string {
    for (;;) {
      const id = `o${this.#nextSerial++}`;
      if (!this.#claimedIds.has(id) && (claimed === null || !claimed.has(id))) return id;
    }
  }

  #freshCurve(mint: Pubkey, created: number | null, slot: number): Curve {
    const curve: Curve = {
      mint,
      created_slot: created,
      virtual_token_reserves: 0n,
      virtual_quote_reserves: 0n,
      real_token_reserves: 0n,
      real_quote_reserves: 0n,
      reserves_slot: slot,
      trades: 0,
      complete: false,
    };
    this.curves.set(mint, curve);
    return curve;
  }

  #loadAccount(account: Account): void {
    this.account = account;
    this.cash = BigInt(account.cash_lamports);
    this.positions.clear();
    for (const position of account.positions) {
      const tokens = BigInt(position.token_amount);
      if (tokens > 0n) this.positions.set(position.mint, { token_amount: tokens, cost_lamports: BigInt(position.cost_lamports) });
    }
  }
}

interface ValidatedOrder {
  side: Side;
  client_id: string | undefined;
  mint: Pubkey;
  amount: U64;
  max_slippage_bps: number;
}

const BUY_FIELDS = new Set(['side', 'client_id', 'mint', 'quote_lamports', 'max_slippage_bps']);
const SELL_FIELDS = new Set(['side', 'client_id', 'mint', 'token_amount', 'max_slippage_bps']);

function validateOrder(candidate: unknown, context: string): ValidatedOrder {
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    throw new OrderError(`${context}: expected an order object, got ${summarise(candidate)}`);
  }
  const order = candidate as Record<string, unknown>;
  if (order.side !== 'buy' && order.side !== 'sell') {
    throw new OrderError(`${context}: side must be "buy" or "sell", got ${summarise(order.side)}`);
  }
  const permitted = order.side === 'buy' ? BUY_FIELDS : SELL_FIELDS;
  for (const key of Object.keys(order)) {
    if (!permitted.has(key)) throw new OrderError(`${context}: unknown key "${key}" on a ${order.side} order`);
  }
  if (typeof order.mint !== 'string' || !PUBKEY_PATTERN.test(order.mint)) {
    throw new OrderError(`${context}: mint must be a base58 address, got ${summarise(order.mint)}`);
  }
  const amountField = order.side === 'buy' ? 'quote_lamports' : 'token_amount';
  const amount = toU64(order[amountField], `${context}: ${amountField}`);
  const slippage = order.max_slippage_bps;
  if (typeof slippage !== 'number' || !Number.isInteger(slippage) || slippage < 0 || slippage > 10_000) {
    throw new OrderError(`${context}: max_slippage_bps must be an integer 0..10000, got ${summarise(slippage)}`);
  }
  let clientId: string | undefined;
  if (order.client_id !== undefined) {
    if (typeof order.client_id !== 'string' || !CLIENT_ID_PATTERN.test(order.client_id)) {
      throw new OrderError(`${context}: client_id must be 1-64 of [A-Za-z0-9_-] not starting with _ (reserved for the harness's closes), got ${summarise(order.client_id)}`);
    }
    clientId = order.client_id;
  }
  return { side: order.side, client_id: clientId, mint: order.mint, amount, max_slippage_bps: slippage };
}

export function toU64(raw: unknown, label = 'amount'): U64 {
  let parsed: bigint | null = null;
  if (typeof raw === 'bigint') parsed = raw;
  else if (typeof raw === 'number' && Number.isSafeInteger(raw)) parsed = BigInt(raw);
  else if (typeof raw === 'string' && U64_PATTERN.test(raw)) parsed = BigInt(raw);
  if (parsed === null || parsed < 0n || parsed > U64_MAX) {
    throw new OrderError(`${label} must be a u64 (bigint, decimal string or safe integer), got ${summarise(raw)}`);
  }
  return parsed.toString();
}

function summarise(thing: unknown): string {
  if (typeof thing === 'bigint') return `${thing}n`;
  if (typeof thing === 'string') return JSON.stringify(thing.length > 80 ? `${thing.slice(0, 77)}...` : thing);
  if (thing === null || typeof thing !== 'object') return String(thing);
  return Array.isArray(thing) ? 'an array' : 'an object';
}

export async function* readLines(input: AsyncIterable<Uint8Array | string>, maxBytes = MAX_HARNESS_LINE_BYTES): AsyncGenerator<string> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let chunks: Uint8Array[] = [];
  let buffered = 0;
  let lineIndex = 0;
  const flushLine = (last: Uint8Array): string => {
    let bytes: Uint8Array = last;
    if (chunks.length > 0) {
      bytes = new Uint8Array(buffered);
      let at = 0;
      for (const part of [...chunks, last]) {
        bytes.set(part, at);
        at += part.byteLength;
      }
    }
    chunks = [];
    buffered = 0;
    lineIndex++;
    if (bytes.byteLength > 0 && bytes[bytes.byteLength - 1] === 0x0d) bytes = bytes.subarray(0, bytes.byteLength - 1);
    try {
      return decoder.decode(bytes);
    } catch {
      throw new ProtocolError(`input line ${lineIndex} is not valid UTF-8`);
    }
  };
  const oversize = (n: number) => new ProtocolError(`input line ${lineIndex + 1} is over ${maxBytes} bytes (${n} so far)`);
  for await (const chunk of input) {
    const raw = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    let cursor = 0;
    for (;;) {
      const newlineAt = raw.indexOf(0x0a, cursor);
      if (newlineAt === -1) break;
      const segment = raw.subarray(cursor, newlineAt);
      if (buffered + segment.byteLength > maxBytes) throw oversize(buffered + segment.byteLength);
      buffered += segment.byteLength;
      yield flushLine(segment);
      cursor = newlineAt + 1;
    }
    if (cursor < raw.byteLength) {
      const tail = new Uint8Array(raw.subarray(cursor));
      buffered += tail.byteLength;
      if (buffered > maxBytes) throw oversize(buffered);
      chunks.push(tail);
    }
  }
  if (buffered > 0) yield flushLine(new Uint8Array(0));
}

export interface LineWriter {
  write(chunk: string): unknown;
  once?(event: 'drain', listener: () => void): unknown;
}

export interface BotIO {
  input?: AsyncIterable<Uint8Array | string>;
  output?: LineWriter;
}

export type OrdersResult = readonly OrderInput[] | void | null | undefined;

export interface Bot {
  onHello?(state: BotState): void | Promise<void>;
  onBatch(state: BotState, batch: Batch): OrdersResult | Promise<OrdersResult>;
  onDone?(state: BotState, done: Done): void | Promise<void>;
}

export interface RunResult {
  state: BotState;
  done: Done;
  batches: number;
}

/**
 * Speak agent-fun/replay/v2 on stdin/stdout until done, then stop reading and
 * resolve (the process exits once stdout drains, even when the harness keeps
 * stdin open). Rejects with ProtocolError, OrderError or whatever a callback
 * threw; unhandled, that ends the process with exit code 1.
 */
export async function runBot(bot: Bot, io: BotIO = {}): Promise<RunResult> {
  const source = io.input ?? process.stdin;
  const sink = io.output ?? process.stdout;
  const textEncoder = new TextEncoder();
  let botState: BotState | null = null;
  let batchCount = 0;
  let lineIndex = 0;
  for await (const line of readLines(source)) {
    lineIndex++;
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new ProtocolError(`input line ${lineIndex} is not JSON`);
    }
    const kind = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as { type?: unknown }).type : undefined;
    if (kind === 'hello') {
      const greeting = parsed as Hello;
      if (botState !== null) throw new ProtocolError(`input line ${lineIndex}: a second hello`);
      if (greeting.protocol !== PROTOCOL) {
        throw new ProtocolError(`the harness speaks ${summarise(greeting.protocol)}; this shim speaks ${PROTOCOL}`);
      }
      botState = new BotState(greeting);
      await bot.onHello?.(botState);
    } else if (kind === 'batch') {
      const packet = parsed as Batch;
      if (botState === null) throw new ProtocolError(`input line ${lineIndex}: a batch before hello`);
      validateBatch(packet, lineIndex);
      botState.applyBatch(packet);
      const wireOrders = botState.toOrders(await bot.onBatch(botState, packet));
      const response: Reply = { type: 'reply', seq: packet.seq, orders: wireOrders };
      const payload = JSON.stringify(response);
      const byteCount = textEncoder.encode(payload).byteLength;
      if (byteCount > MAX_BOT_LINE_BYTES) {
        throw new OrderError(`batch ${packet.seq}: the reply is ${byteCount} bytes (max ${MAX_BOT_LINE_BYTES}); send fewer orders (caps.max_orders_per_batch is ${botState.hello.caps.max_orders_per_batch})`);
      }
      botState.recordOrders(wireOrders);
      await emitLine(sink, `${payload}\n`);
      batchCount++;
    } else if (kind === 'done') {
      const finish = parsed as Done;
      if (botState === null) throw new ProtocolError(`input line ${lineIndex}: done before hello`);
      botState.applyDone(finish);
      await bot.onDone?.(botState, finish);
      return { state: botState, done: finish, batches: batchCount };
    } else {
      throw new ProtocolError(`input line ${lineIndex}: unknown message type ${summarise(kind)}`);
    }
  }
  throw new ProtocolError(botState === null ? 'input ended before hello' : `input ended before done (after ${batchCount} batches)`);
}

function validateBatch(packet: Batch, lineIndex: number): void {
  const ok =
    Number.isSafeInteger(packet.seq) &&
    Number.isSafeInteger(packet.slot) &&
    Array.isArray(packet.events) &&
    Array.isArray(packet.marks) &&
    Array.isArray(packet.fills) &&
    typeof packet.account === 'object' &&
    packet.account !== null &&
    Array.isArray(packet.account.positions);
  if (!ok) throw new ProtocolError(`input line ${lineIndex}: malformed batch`);
}

function emitLine(sink: LineWriter, text: string): Promise<void> | void {
  const ok = sink.write(text);
  if (ok === false && typeof sink.once === 'function') {
    const once = sink.once.bind(sink);
    return new Promise<void>((resolve) => {
      once('drain', resolve);
    });
  }
}
