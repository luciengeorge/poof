import { sleep, retryDelayMs } from "./http-backoff.ts";
import { isDryRun } from "./state.ts";
import { tradingEnv } from "./risk-runtime.ts";
import { fakeT212Fetch } from "./t212-fake.ts";
import { ACCOUNT_SNAPSHOT_READ_SKEW_TOLERANCE_MS } from "./execution.ts";
import { coordinationEnabled, executionLease, executionScope } from "./execution-context.ts";
import { coordinatedBrokerRequest } from "./coordinated-transport.ts";

export type T212Env = "demo" | "live";
export type TimeValidity = "DAY" | "GTC";

const HOSTS: Record<T212Env, string> = {
  demo: "https://demo.trading212.com/api/v0",
  live: "https://live.trading212.com/api/v0",
};

export interface T212Config {
  apiKey: string;
  apiSecret: string;
  env: T212Env;
  fetchImpl?: typeof fetch;
}

export interface CashBalance {
  total: number;
  free: number;
  blocked: number;
  invested: number;
  pieCash: number;
  result: number;
  ppl: number;
}

export interface T212Position {
  ticker: string;
  quantity: number;
  averagePrice: number;
  currentPrice: number;
  ppl: number;
  maxBuy: number;
  maxSell: number;
  pieQuantity: number;
}

/** Cash and positions read together for values that must be internally consistent. */
export interface BrokerAccountSnapshot {
  cash: CashBalance;
  positions: T212Position[];
  /** When both broker reads that make up this snapshot had completed. */
  takenAt: number;
  cashReadAt: number;
  positionsReadAt: number;
}

export interface T212Order {
  id: number;
  ticker: string;
  quantity: number;
  [k: string]: unknown;
}

export interface Instrument {
  ticker: string;
  name: string;
  currencyCode: string;
  type: string;
  [k: string]: unknown;
}

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  resetAt: number;
  period: number;
  used: number;
}

export class T212Error extends Error {
  status: number;
  body: string;
  rateLimited: boolean;
  constructor(status: number, body: string) {
    super(`Trading 212 API error ${status}: ${body}`);
    this.name = "T212Error";
    this.status = status;
    this.body = body;
    this.rateLimited = status === 429;
  }
}

function buildAuthHeader(apiKey: string, apiSecret: string): string {
  return "Basic " + Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
}

// T212's cash/portfolio endpoints are tightly rate-limited (~1 req/5s), and a single cycle
// re-reads them several times (get_account, review_performance, manage_positions,
// submit_orders). Cache the bodies briefly so redundant reads don't trip the 429 backoff;
// callers that need a guaranteed-current snapshot (the risk gate) can force a fresh fetch.
const SNAPSHOT_CACHE_TTL_MS = 8000;

interface CacheEntry<T> {
  value: T;
  expires: number;
}

export class T212Client {
  private readonly env: T212Env;
  private readonly base: string;
  private readonly auth: string;
  private readonly fetchImpl: typeof fetch;
  private rateLimit: RateLimitInfo | null = null;
  private cashCache: CacheEntry<CashBalance> | null = null;
  private portfolioCache: CacheEntry<T212Position[]> | null = null;
  private snapshotCache: CacheEntry<BrokerAccountSnapshot> | null = null;
  /** The key's account cannot change within a process; the info endpoint is heavily rate limited. */
  private verifiedAccount: string | null = null;

  constructor(cfg: T212Config) {
    this.env = cfg.env;
    this.base = HOSTS[cfg.env];
    this.auth = buildAuthHeader(cfg.apiKey, cfg.apiSecret);
    const send = cfg.fetchImpl ?? fetch;
    // Coordination, FX resolution and backoff can all yield after client acquisition.
    // Check at the physical boundary on every attempt, without another await.
    this.fetchImpl = (input, init) => {
      if (singleton?.client === this) assertBrokerMode();
      return send(input, init);
    };
  }

  lastRateLimit(): RateLimitInfo | null {
    return this.rateLimit;
  }

  private captureRateLimit(h: Headers): void {
    const num = (k: string): number => {
      const v = h.get(k);
      return v === null ? NaN : Number(v);
    };
    const limit = num("x-ratelimit-limit");
    if (!Number.isNaN(limit)) {
      this.rateLimit = {
        limit,
        remaining: num("x-ratelimit-remaining"),
        resetAt: num("x-ratelimit-reset"),
        period: num("x-ratelimit-period"),
        used: num("x-ratelimit-used"),
      };
    }
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (coordinationEnabled()) {
      if (method !== "GET") await this.prepareExecution();
      for (let attempt = 0; ; attempt++) {
        let responseHeaders: Headers | undefined;
        try {
          return await coordinatedBrokerRequest<T>({ env: this.env, method, path, body,
            modeChanged: () => singleton?.client === this && brokerModeChanged(),
            send: async signal => {
              // Invalidate before every write attempt, including unknown outcomes.
              if (method !== "GET") { this.cashCache = null; this.portfolioCache = null; this.snapshotCache = null; }
              const response = await this.fetchImpl(`${this.base}${path}`, { method, signal,
                headers: { Authorization: this.auth, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
                body: body !== undefined ? JSON.stringify(body) : undefined });
              responseHeaders = response.headers;
              this.captureRateLimit(response.headers);
              return response;
            }, error: (status, text) => new T212Error(status, text),
            get: (readPath, signal) => this.fetchImpl(`${this.base}${readPath}`, { method: "GET", signal, headers: { Authorization: this.auth } }) });
        } catch (error) {
          // GETs can retry safely, but each physical attempt renews ownership and
          // obtains a new durable admission. No POST, including a 429, retries here.
          if (method !== "GET" || !(error instanceof T212Error) || error.status !== 429 || attempt >= 3) throw error;
          await sleep(retryDelayMs(responseHeaders ?? new Headers(), attempt));
        }
      }
    }
    // The T212 API is tightly rate-limited (some endpoints 1 req / few seconds). Back off
    // and retry on 429 honoring Retry-After / the reset window, so a cycle's several reads
    // don't fail on a transient limit.
    const maxRetries = 3;
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          Authorization: this.auth,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      this.captureRateLimit(res.headers);
      const text = await res.text();
      if (res.ok) return (text ? JSON.parse(text) : undefined) as T;
      if (res.status === 429 && attempt < maxRetries) {
        await sleep(retryDelayMs(res.headers, attempt));
        continue;
      }
      throw new T212Error(res.status, text);
    }
  }

  /** Before the first order of a scope: the key must belong to the configured GBP account, and the
   * isolated ledger must adopt (or exactly confirm) the broker's holdings with nothing pending.
   * Any failure blocks every automatic order, SELLs included, for the rest of the scope. */
  prepareExecution(): Promise<void> {
    const scope = executionScope();
    if (!scope.inventory) return Promise.resolve();
    const inventory = scope.inventory;
    return scope.preflight ??= (async () => {
      if (this.verifiedAccount !== scope.identity.account) {
        const info = await this.request<{ id?: unknown; currencyCode?: unknown } | null>("GET", "/equity/account/info");
        if (typeof info?.id !== "number" || String(info.id) !== scope.identity.account || info.currencyCode !== "GBP")
          throw new Error("Broker account identity unverified; automatic orders are blocked");
        this.verifiedAccount = scope.identity.account;
      }
      const pending = await this.getPendingOrders();
      const pendingReadAt = Date.now();
      const positions = await this.getPortfolio({ fresh: true });
      const positionsReadAt = Date.now();
      await inventory.baseline({ ...await executionLease(scope), pendingReadAt, positionsReadAt,
        pendingCount: Array.isArray(pending) ? pending.length : -1,
        positions: positions.map(p => ({ ticker: p.ticker, quantity: p.quantity, averagePrice: p.averagePrice })) });
    })();
  }

  async getCash(opts?: { fresh?: boolean }): Promise<CashBalance> {
    if (!opts?.fresh && this.cashCache && this.cashCache.expires > Date.now()) {
      return this.cashCache.value;
    }
    const value = await this.request<CashBalance>("GET", "/equity/account/cash");
    this.cashCache = { value, expires: Date.now() + SNAPSHOT_CACHE_TTL_MS };
    this.snapshotCache = null;
    return value;
  }

  async getPortfolio(opts?: { fresh?: boolean }): Promise<T212Position[]> {
    if (!opts?.fresh && this.portfolioCache && this.portfolioCache.expires > Date.now()) {
      return this.portfolioCache.value;
    }
    const value = await this.request<T212Position[]>("GET", "/equity/portfolio");
    this.portfolioCache = { value, expires: Date.now() + SNAPSHOT_CACHE_TTL_MS };
    this.snapshotCache = null;
    return value;
  }

  /**
   * Read cash and portfolio as one broker snapshot. Reconciliation must use this method instead
   * of independently cached endpoint reads, which can otherwise straddle an order submission.
   * `fresh: true` bypasses every cache and genuinely refetches both endpoint bodies.
   */
  async getBrokerSnapshot(opts?: { fresh?: boolean }): Promise<BrokerAccountSnapshot> {
    if (!opts?.fresh && this.snapshotCache && this.snapshotCache.expires > Date.now()) {
      return this.snapshotCache.value;
    }
    const readAt = async <T>(request: Promise<T>): Promise<{ value: T; readAt: number }> => ({
      value: await request,
      readAt: Date.now(),
    });
    const readCash = () => readAt(this.request<CashBalance>("GET", "/equity/account/cash"));
    const readPositions = () => readAt(this.request<T212Position[]>("GET", "/equity/portfolio"));
    let [cash, positions] = await Promise.all([readCash(), readPositions()]);
    // A 429 backoff on the portfolio (limited to about one read per 5 s, and the exit check reads
    // it just before) leaves the pair seconds apart, and reconcileAccountValueGbp then skips its
    // divergence check. Re-read cash once so the pair is adjacent again. Never re-read the
    // portfolio here: straight after a read it would hit the same limit and widen the gap.
    if (positions.readAt - cash.readAt > ACCOUNT_SNAPSHOT_READ_SKEW_TOLERANCE_MS) {
      cash = await readCash();
    }
    const takenAt = Math.max(cash.readAt, positions.readAt);
    const snapshot = {
      cash: cash.value,
      positions: positions.value,
      takenAt,
      cashReadAt: cash.readAt,
      positionsReadAt: positions.readAt,
    };
    const expires = Date.now() + SNAPSHOT_CACHE_TTL_MS;
    this.cashCache = { value: snapshot.cash, expires };
    this.portfolioCache = { value: snapshot.positions, expires };
    this.snapshotCache = { value: snapshot, expires };
    return snapshot;
  }

  getPosition(ticker: string): Promise<T212Position> {
    return this.request("GET", `/equity/portfolio/${encodeURIComponent(ticker)}`);
  }

  getInstruments(): Promise<Instrument[]> {
    return this.request("GET", "/equity/metadata/instruments");
  }

  getPendingOrders(): Promise<T212Order[]> {
    return this.request("GET", "/equity/orders");
  }

  placeMarketOrder(input: {
    ticker: string;
    quantity: number;
  }): Promise<T212Order> {
    return this.request("POST", "/equity/orders/market", input);
  }

  placeLimitOrder(input: {
    ticker: string;
    quantity: number;
    limitPrice: number;
    timeValidity: TimeValidity;
  }): Promise<T212Order> {
    return this.request("POST", "/equity/orders/limit", input);
  }

  async cancelOrder(id: number): Promise<void> {
    await this.request<void>("DELETE", `/equity/orders/${id}`);
  }
}

// Per-process singleton so every tool invoked within one serverless invocation (one cycle)
// shares the same client, and thus the same getCash/getPortfolio cache. Only memoized for
// the default (no injected fetchImpl) path; callers that pass a fetchImpl (tests) always get
// a fresh client.
let singleton: { client: T212Client; env: T212Env; fake: boolean; dryRun: boolean } | null = null;

// Changing brokers mid-cycle could mix snapshots and orders across accounts.
// Both the model instructions and the tool factory must fail closed until restart.
export function brokerModeChanged(): boolean {
  return singleton !== null && (
    singleton.env !== tradingEnv() ||
    singleton.fake !== (process.env.BROKER_FAKE === "true") ||
    singleton.dryRun !== isDryRun()
  );
}

export function assertBrokerMode(): void {
  if (brokerModeChanged()) throw new Error("Broker mode changed after initialization. Restart required.");
}

/** Test hook: forget the per-process client, so the next t212FromEnv() reads the env afresh. */
export function resetT212Singleton(): void {
  singleton = null;
}

/**
 * The client every tool uses. `BROKER_FAKE=true` swaps the network for the canned wire in
 * t212-fake.ts. It exists for the CI eval suite, which ran for months against a live credential
 * the demo host could not authenticate, so every broker read returned 401 and the suite never
 * reached an order. A public repo's nightly job should not hold a live brokerage key
 * for work that only needs a few canned GETs, so CI now carries no broker credential at all.
 *
 * The fake is refused unless DRY_RUN is on AND the memory scope is demo. The second condition is
 * because the broker host is not the only thing TRADING212_ENV decides: tradingEnv() also picks
 * which Convex rows a cycle reads and writes. With the scope on live, a fake balance would reach
 * the live riskState baseline (peakEquity, day-start equity, and so the drawdown breaker), and
 * manage_positions would reconcile live open BUYs against a fake portfolio and book them closed.
 * The check calls tradingEnv() itself, so it and the memory scope can never disagree.
 */
export function t212FromEnv(fetchImpl?: typeof fetch): T212Client {
  const useFake = !fetchImpl && process.env.BROKER_FAKE === "true";
  // THE INTERLOCK. A fake broker reports a balance that does not exist. If it were ever reachable
  // with real order placement armed, the risk gate and the position sizer would size a REAL order
  // off fantasy cash. So the fake is refused outright unless the kill switch is on, rather than
  // being quietly ignored: a silent downgrade to the real broker in CI would reintroduce the exact
  // failure this exists to remove. Both checks run before the memoised client is returned, so a
  // fake built earlier in the process is never handed out once either condition stops holding.
  if (useFake && !isDryRun()) {
    throw new Error(
      "BROKER_FAKE=true requires DRY_RUN=true. Refusing to serve a fake broker " +
        "balance while real order placement is armed.",
    );
  }
  // Anything but exactly "demo" is refused, not only "live": fail closed on a scope we do not know.
  if (useFake && tradingEnv() !== "demo") {
    throw new Error(
      "BROKER_FAKE=true requires TRADING212_ENV=demo (or unset). Refusing to let a fake broker " +
        "balance reach non-demo risk state or reconcile non-demo positions.",
    );
  }
  const env = tradingEnv();
  if (env !== "demo" && env !== "live") throw new Error("Invalid TRADING212_ENV");
  if (!fetchImpl && singleton) {
    assertBrokerMode();
    return singleton.client;
  }
  let client: T212Client;
  if (useFake) {
    // Demo host, forced rather than read, so even a URL the fake ignores is never live.
    client = new T212Client({
      apiKey: "broker-fake",
      apiSecret: "broker-fake",
      env: "demo",
      fetchImpl: fakeT212Fetch(),
    });
  } else {
    const apiKey = process.env.TRADING212_API_KEY;
    // Accept either name: TRADING212_API_SECRET (docs) or TRADING212_SECRET_KEY.
    const apiSecret =
      process.env.TRADING212_API_SECRET ?? process.env.TRADING212_SECRET_KEY;
    if (!apiKey || !apiSecret) {
      throw new Error(
        "TRADING212_API_KEY and TRADING212_API_SECRET (or TRADING212_SECRET_KEY) must be set",
      );
    }
    client = new T212Client({ apiKey, apiSecret, env, fetchImpl });
  }
  if (!fetchImpl) singleton = { client, env, fake: useFake, dryRun: isDryRun() };
  return client;
}
