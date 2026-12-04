/**
 * Send guards: the checks that stand between a scheduled job and an inbox.
 *
 * Every guard here FAILS CLOSED. If a lookup throws, the answer is "do not
 * send". The bug this prevents is specific and real: a guard that reads an
 * error as "nothing found" will re-send the same message on every run,
 * forever, and it will look like the system is working.
 */

export type SendLogRow = {
  readonly recipient: string;
  readonly template: string;
  readonly subjectId: string;
  readonly sentAt: Date;
  readonly status: 'sent' | 'failed' | 'skipped';
};

/** A log reader may throw. That is the case worth designing for. */
export type LogReader = () => readonly SendLogRow[];

export type GuardVerdict = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

const ALLOW: GuardVerdict = { allowed: true };
const deny = (reason: string): GuardVerdict => ({ allowed: false, reason });

export type CapConfig = {
  /** Same subject + same template at one address within the window. */
  readonly perSubjectCap: number;
  /** Any subject, same template, at one address within the window. */
  readonly perAddressVolumeCap: number;
  readonly windowHours: number;
};

export const DEFAULT_CAPS: CapConfig = { perSubjectCap: 3, perAddressVolumeCap: 25, windowHours: 24 };

/** Case-insensitive exact match. Substring matching once made two unrelated
 *  addresses share a cap, because one contained the other. */
const sameAddress = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * One message per subject and template, ever.
 *
 * Counts rows. Never reads a single row, because "expected one row, found two"
 * is an error, and an error that reads as "none found" re-sends forever.
 */
export function alreadySent(
  read: LogReader,
  opts: { recipient: string; template: string; subjectId: string; ignoreStatuses?: readonly string[] },
): GuardVerdict {
  let rows: readonly SendLogRow[];
  try {
    rows = read();
  } catch {
    return deny('log_unreadable');
  }
  const ignore = new Set(opts.ignoreStatuses ?? ['failed', 'skipped']);
  const count = rows.filter(
    (r) =>
      r.template === opts.template &&
      r.subjectId === opts.subjectId &&
      sameAddress(r.recipient, opts.recipient) &&
      !ignore.has(r.status),
  ).length;
  return count > 0 ? deny('already_sent') : ALLOW;
}

/**
 * A runaway-loop cap, not a per-address quota.
 *
 * Families and institution coordinators legitimately share one address, so a
 * naive quota punishes the honest case. This trips only when the SAME subject
 * receives the same template repeatedly, or when one address receives an
 * unreasonable volume of a single template.
 */
export function withinCaps(
  read: LogReader,
  opts: { recipient: string; template: string; subjectId: string; now: Date },
  cfg: CapConfig = DEFAULT_CAPS,
): GuardVerdict {
  let rows: readonly SendLogRow[];
  try {
    rows = read();
  } catch {
    return deny('log_unreadable');
  }
  const since = opts.now.getTime() - cfg.windowHours * 3_600_000;
  const window = rows.filter(
    (r) => r.sentAt.getTime() >= since && r.template === opts.template && sameAddress(r.recipient, opts.recipient),
  );
  if (window.filter((r) => r.subjectId === opts.subjectId).length >= cfg.perSubjectCap) {
    return deny('subject_cap_reached');
  }
  if (window.length >= cfg.perAddressVolumeCap) return deny('address_volume_cap_reached');
  return ALLOW;
}

/**
 * Suppression, with the subtlety that costs real leads: strip the quoted
 * history out of a reply before looking for opt-out language, or a reply that
 * quotes our own footer suppresses an interested person.
 */
const OPT_OUT = /\b(unsubscribe|opt[- ]?out|stop emailing|remove me|do not contact)\b/i;

export function freshReplyText(body: string): string {
  const cut = body.search(/^\s*(>|On .+ wrote:|-{2,}\s*Original Message)/m);
  return cut === -1 ? body : body.slice(0, cut);
}

export function readsAsOptOut(body: string): boolean {
  return OPT_OUT.test(freshReplyText(body));
}

/** Internal addresses never receive customer automation. */
export function isInternal(address: string, domains: readonly string[]): boolean {
  const at = address.lastIndexOf('@');
  if (at === -1) return false;
  const domain = address.slice(at + 1).trim().toLowerCase();
  return domains.some((d) => domain === d.trim().toLowerCase());
}

/**
 * One function answers "may we send to this person at all", and returns the
 * REASON. A boolean is not debuggable.
 */
export function blockedReason(ctx: {
  address: string | null;
  internalDomains: readonly string[];
  suppressed: boolean;
  rebooked: boolean;
  lastContactAt: Date | null;
  now: Date;
  quietDays: number;
}): string | null {
  if (!ctx.address) return 'no_address';
  if (isInternal(ctx.address, ctx.internalDomains)) return 'internal';
  if (ctx.suppressed) return 'suppressed';
  if (ctx.rebooked) return 'booked_again';
  if (ctx.lastContactAt) {
    const days = (ctx.now.getTime() - ctx.lastContactAt.getTime()) / 86_400_000;
    if (days < ctx.quietDays) return 'contacted_recently';
  }
  return null;
}
