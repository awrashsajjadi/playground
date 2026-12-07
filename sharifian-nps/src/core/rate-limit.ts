// In-memory sliding-window limiter (single process is enough for ~500 customers).

export interface LimitResult {
  ok: boolean;
  retryAfterSec: number;
}

export class RateLimiter {
  readonly limit: number;
  readonly windowMs: number;
  private readonly hits = new Map<string, number[]>();
  private calls = 0;

  /** limit <= 0 disables the limiter. */
  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** Counts this call and says whether it is within the limit. */
  hit(key: string, now: number): LimitResult {
    const result = this.check(key, now);
    if (result.ok && this.limit > 0) {
      const list = this.hits.get(key);
      if (list) list.push(now);
      else this.hits.set(key, [now]);
    }
    return result;
  }

  /** Whether `key` is still within the limit, without counting this call. */
  check(key: string, now: number): LimitResult {
    if (this.limit <= 0) return { ok: true, retryAfterSec: 0 };
    if (++this.calls % 1000 === 0) this.prune(now);
    const since = now - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > since);
    this.hits.set(key, recent);
    if (recent.length >= this.limit) {
      const oldest = recent[0] ?? now;
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000)) };
    }
    return { ok: true, retryAfterSec: 0 };
  }

  reset(key?: string): void {
    if (key === undefined) this.hits.clear();
    else this.hits.delete(key);
  }

  private prune(now: number): void {
    const since = now - this.windowMs;
    for (const [key, list] of this.hits) {
      if ((list[list.length - 1] ?? 0) <= since) this.hits.delete(key);
    }
  }
}
