/**
 * Kill switches, a circuit breaker, run leases and a rate limiter.
 *
 * The theme: what a control does when it CANNOT BE READ is a design decision,
 * not an accident, and the right answer differs per control. Both directions
 * are correct somewhere. Mixing them up by accident is the bug.
 */

export type SwitchRead = () => boolean;

/** Fails closed: a missing or unreadable switch means do not send. */
export function sendingEnabled(read: SwitchRead): boolean {
  try {
    return read() === true;
  } catch {
    return false;
  }
}

/** Fails open: a database hiccup must not silently stop every follow-up forever. */
export function followUpEnabled(read: SwitchRead): boolean {
  try {
    return read() !== false;
  } catch {
    return true;
  }
}

/** Fails open: a database hiccup can never block a genuine payment. */
export function paymentAllowed(read: SwitchRead): boolean {
  try {
    return read() !== false;
  } catch {
    return true;
  }
}

/**
 * The backlog firewall.
 *
 * When sending resumes, anything created before that moment is backlog and is
 * never released automatically. Switching mail back on must not flush weeks of
 * queued messages at a customer list. An unreadable resume time returns NOW,
 * so a hiccup cannot release the backlog either.
 */
export function releasable(createdAt: Date, readResumedAt: () => Date | null, now: Date): boolean {
  let resumed: Date;
  try {
    resumed = readResumedAt() ?? now;
  } catch {
    resumed = now;
  }
  return createdAt.getTime() >= resumed.getTime();
}

export type CircuitState = {
  readonly consecutiveFailures: number;
  readonly paused: boolean;
  readonly reason?: string;
  readonly updatedAt: number;
};

export const FRESH_CIRCUIT: CircuitState = { consecutiveFailures: 0, paused: false, updatedAt: 0 };

/**
 * Consecutive provider failures past a threshold pause everything.
 * `updatedAt` is bumped monotonically so a compare-and-swap writer can detect
 * a concurrent update and retry rather than guessing.
 */
export function recordOutcome(
  state: CircuitState,
  outcome: { ok: boolean; error?: string },
  limit = 25,
): CircuitState {
  const stamp = Math.max(state.updatedAt + 1, Date.now());
  if (outcome.ok) return { consecutiveFailures: 0, paused: false, updatedAt: stamp };
  const failures = state.consecutiveFailures + 1;
  return failures >= limit
    ? { consecutiveFailures: failures, paused: true, reason: (outcome.error ?? 'unknown').slice(0, 200), updatedAt: stamp }
    : { consecutiveFailures: failures, paused: state.paused, reason: state.reason, updatedAt: stamp };
}

/** Paused and failing look identical in a log, and need opposite reactions. */
export function circuitStatus(state: CircuitState, switchOn: boolean): 'paused' | 'failing' | 'healthy' {
  if (!switchOn || state.paused) return 'paused';
  return state.consecutiveFailures > 0 ? 'failing' : 'healthy';
}

/**
 * A run lease. A scheduled job that overlaps itself double-sends.
 * Release verifies the owner token, so an expired run cannot clear its
 * successor's lock.
 */
export class RunLease {
  #held = new Map<string, { owner: string; expiresAt: number }>();

  claim(key: string, owner: string, now: Date, ttlMs = 300_000): boolean {
    const current = this.#held.get(key);
    if (current && current.expiresAt > now.getTime()) return false;
    this.#held.set(key, { owner, expiresAt: now.getTime() + ttlMs });
    return true;
  }

  release(key: string, owner: string): boolean {
    const current = this.#held.get(key);
    if (!current || current.owner !== owner) return false;
    this.#held.delete(key);
    return true;
  }
}

/** A sliding window limiter with bounded memory. */
export class SlidingWindow {
  #hits = new Map<string, number[]>();
  readonly limit: number;
  readonly windowMs: number;
  readonly maxKeys: number;

  constructor(limit: number, windowMs: number, maxKeys = 5_000) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.maxKeys = maxKeys;
  }

  take(key: string, now: Date): boolean {
    const cutoff = now.getTime() - this.windowMs;
    const kept = (this.#hits.get(key) ?? []).filter((t) => t > cutoff);
    if (kept.length >= this.limit) {
      this.#hits.set(key, kept);
      return false;
    }
    kept.push(now.getTime());
    this.#hits.set(key, kept);
    if (this.#hits.size > this.maxKeys) this.#evict(cutoff);
    return true;
  }

  #evict(cutoff: number): void {
    for (const [k, v] of this.#hits) if (v.every((t) => t <= cutoff)) this.#hits.delete(k);
  }
}

/**
 * Read the caller address from the RIGHTMOST forwarded entry. Everything to
 * the left of the proxy-appended value is caller-supplied and spoofable.
 */
export function clientIp(headers: Record<string, string | undefined>): string | null {
  const direct = headers['cf-connecting-ip'];
  if (direct) return direct.trim();
  const chain = headers['x-forwarded-for'];
  if (!chain) return null;
  const parts = chain.split(',').map((p) => p.trim()).filter(Boolean);
  return parts.at(-1) ?? null;
}
