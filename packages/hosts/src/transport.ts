export interface HttpResponse {
  status: number;
  headers: Headers;
  data: any;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
}

/** One HTTP call. `path` is relative to the API base, or an absolute URL (pagination links). */
export interface Transport {
  request(method: string, path: string, options?: RequestOptions): Promise<HttpResponse>;
}

import { abusePause, isSecondaryLimit, writeDelay } from "@crewreview/core";

export type HostErrorKind = "auth" | "not-found" | "rate-limit" | "invalid" | "server" | "network";

export class HostError extends Error {
  constructor(
    readonly kind: HostErrorKind,
    readonly status: number,
    message: string,
    /** For rate limits: when to try again (ms since epoch). */
    readonly retryAt?: number,
  ) {
    super(message);
  }
}

function kindOf(status: number, headers: Headers, secondary = false): HostErrorKind {
  if (secondary) return "rate-limit";
  if (status === 401) return "auth";
  if (status === 429 || (status === 403 && headers.get("x-ratelimit-remaining") === "0")) return "rate-limit";
  if (status === 403) return "auth";
  if (status === 404) return "not-found";
  if (status >= 500) return "server";
  return "invalid";
}

function buildUrl(base: string, path: string, query?: RequestOptions["query"]): string {
  const url = new URL(/^https?:\/\//.test(path) ? path : `${base.replace(/\/$/, "")}${path}`);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  return url.toString();
}

export interface HttpTransportOptions {
  baseUrl: string;
  /** Builds the auth header from the token. */
  auth: (token: string) => Record<string, string>;
  token?: string;
  userAgent?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Clock and sleep, for tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** A write: anything that changes the host. GraphQL goes over POST, so only its mutations count. */
function isWrite(method: string, path: string, body: unknown): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  if (method === "POST" && /graphql/i.test(path)) {
    const q = (body as { query?: unknown } | undefined)?.query;
    return typeof q === "string" && /\bmutation\b/.test(q);
  }
  return true;
}

/**
 * One account's writes go out one at a time, a second apart. When the host says "slower" (a secondary limit), every
 * write of the account stops until the pause ends: a request made now would only extend it. Reads are not held.
 */
export class WritePacer {
  private tail: Promise<unknown> = Promise.resolve();
  private lastEnd: number | undefined;
  private until = 0;
  private flags = 0;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  /** When writes may resume, if they are paused. */
  pausedUntil(): number | undefined {
    return this.until > this.now() ? this.until : undefined;
  }

  run<T>(send: () => Promise<T>): Promise<T> {
    const job = this.tail.then(async () => {
      const paused = this.pausedUntil();
      if (paused !== undefined) throw new HostError("rate-limit", 429, "the host asked to slow down: writes are paused", paused);
      const wait = writeDelay(this.lastEnd, this.now());
      if (wait > 0) await this.sleep(wait);
      try {
        const out = await send();
        this.flags = 0;
        return out;
      } catch (e) {
        if (e instanceof HostError && e.kind === "rate-limit") {
          this.flags += 1;
          const at = this.now();
          this.until = at + abusePause(this.flags, e.retryAt !== undefined ? e.retryAt - at : undefined);
          throw new HostError(e.kind, e.status, e.message, this.until);
        }
        throw e;
      } finally {
        this.lastEnd = this.now();
      }
    });
    this.tail = job.catch(() => {});
    return job;
  }
}

const pacers = new Map<string, WritePacer>();

/** The pacer of an account on a host: every transport made with the same token shares it. */
export function pacerFor(baseUrl: string, token: string | undefined, now?: () => number, sleep?: (ms: number) => Promise<void>): WritePacer {
  const key = `${baseUrl}\n${token ?? ""}`;
  let p = pacers.get(key);
  if (!p) pacers.set(key, (p = new WritePacer(now, sleep)));
  return p;
}

/** Talks to a host's REST/GraphQL API. The token stays in this process; it's never passed to an agent. */
export function httpTransport(o: HttpTransportOptions): Transport {
  const doFetch = o.fetch ?? fetch;
  const pacer = pacerFor(o.baseUrl, o.token, o.now, o.sleep);
  const send: Transport["request"] = async (method, path, options = {}) => {
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": o.userAgent ?? "crewreview",
      ...(o.token ? o.auth(o.token) : {}),
    };
    if (options.body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await doFetch(buildUrl(o.baseUrl, path, options.query), {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(o.timeoutMs ?? 30_000),
      });
    } catch (e) {
      throw new HostError("network", 0, e instanceof Error ? e.message : String(e));
    }
    const text = await res.text();
    let data: any = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {}
    if (!res.ok) {
      const msg = typeof data === "object" && data ? (data.message ?? data.error ?? JSON.stringify(data)) : String(data);
      const reset = Number(res.headers.get("x-ratelimit-reset") ?? res.headers.get("ratelimit-reset"));
      // Retry-After is a number of seconds (a date is rare and is left out).
      const after = Number(res.headers.get("retry-after"));
      const codes = typeof data === "object" && data && Array.isArray(data.errors) ? data.errors.flatMap((x: any) => (typeof x?.code === "string" ? [x.code] : [])) : [];
      const secondary = isSecondaryLimit({ status: res.status, message: String(msg), codes, retryAfter: after > 0 });
      // A secondary limit is not the hourly quota: the reset header is for that one and would say "in an hour".
      const retryAt = after > 0 ? (o.now ?? Date.now)() + after * 1000 : reset && !secondary ? reset * 1000 : undefined;
      throw new HostError(kindOf(res.status, res.headers, secondary), res.status, `${method} ${path}: ${res.status} ${String(msg).slice(0, 300)}${codes.length ? ` (${codes.join(", ")})` : ""}`, retryAt);
    }
    return { status: res.status, headers: res.headers, data };
  };
  return {
    request: (method, path, options) => (isWrite(method, path, options?.body) ? pacer.run(() => send(method, path, options)) : send(method, path, options)),
  };
}

export interface RecordedCall {
  method: string;
  path: string;
  query?: RequestOptions["query"];
  body?: unknown;
}

type Fixture = unknown | { status: number; data?: unknown; headers?: Record<string, string> };

/**
 * A transport that answers from a table, for contract tests without network. Keys are "METHOD path" and may end
 * with "?key=value" to match a query parameter. Every call is recorded.
 */
export function fixtureTransport(table: Record<string, Fixture>): Transport & { calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    async request(method, path, options = {}) {
      calls.push({ method, path, query: options.query, body: options.body });
      const candidates = Object.keys(table).filter((k) => {
        const [m, rest] = [k.slice(0, k.indexOf(" ")), k.slice(k.indexOf(" ") + 1)];
        if (m !== method) return false;
        const [p, q] = rest.split("?");
        if (p !== path) return false;
        if (!q) return true;
        return q.split("&").every((kv) => {
          const [key, value] = kv.split("=");
          return String(options.query?.[key!] ?? "") === value;
        });
      });
      // The most specific key (with a query) wins.
      const key = candidates.sort((a, b) => b.length - a.length)[0];
      if (key === undefined) throw new HostError("not-found", 404, `no fixture for ${method} ${path}`);
      const f = table[key] as any;
      const isWrapped = f && typeof f === "object" && typeof f.status === "number" && ("data" in f || "headers" in f);
      const status = isWrapped ? f.status : 200;
      const headers = new Headers(isWrapped ? (f.headers ?? {}) : {});
      const data = isWrapped ? f.data : f;
      if (status >= 400) throw new HostError(kindOf(status, headers), status, `${method} ${path}: ${status}`);
      return { status, headers, data };
    },
  };
}

/** Follow pagination until `next` returns nothing or `max` items are collected. */
export async function paginate<T>(
  t: Transport,
  path: string,
  query: RequestOptions["query"],
  next: (res: HttpResponse) => { path: string; query?: RequestOptions["query"] } | undefined,
  max = 1000,
): Promise<T[]> {
  const out: T[] = [];
  let req: { path: string; query?: RequestOptions["query"] } | undefined = { path, query };
  while (req && out.length < max) {
    const res = await t.request("GET", req.path, { query: req.query });
    if (!Array.isArray(res.data)) break;
    out.push(...(res.data as T[]));
    req = res.data.length === 0 ? undefined : next(res);
  }
  return out.slice(0, max);
}
