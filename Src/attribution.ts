/**
 * Attribution: frozen acquisition, immutable payment touches.
 *
 * Two different questions get collapsed into one number everywhere:
 *   - where did this person come from?   (frozen once, at first contact)
 *   - what drove THIS payment?           (recorded per payment, never replaced)
 *
 * And one rule that is tempting to break: a missing tag is stored as unknown,
 * never as "direct". A default of "direct" fills a report with traffic that
 * never happened, and nothing afterwards can tell the real rows from the
 * invented ones.
 */

export type Touch = {
  readonly source: string;
  readonly medium: string;
  readonly campaign: string;
};

export const UNKNOWN: Touch = { source: 'unknown', medium: 'unknown', campaign: 'unknown' };

const EMPTYISH = new Set(['', 'unknown', 'direct', 'website', 'none', 'null', 'not set', 'n/a']);

/** Normalise an incoming tag. Anything empty-ish becomes an honest unknown. */
export function normalise(raw: Partial<Touch> | null | undefined): Touch {
  const clean = (v: string | undefined): string => {
    const s = (v ?? '').trim().toLowerCase();
    return EMPTYISH.has(s) ? 'unknown' : s;
  };
  return { source: clean(raw?.source), medium: clean(raw?.medium), campaign: clean(raw?.campaign) };
}

export function isUnknown(t: Touch): boolean {
  return t.source === 'unknown' && t.medium === 'unknown' && t.campaign === 'unknown';
}

export type Attribution = {
  /** Frozen at first contact. Written once. */
  readonly acquisition: Touch | null;
  /** Keyed on the payment intent. Never overwritten. */
  readonly payments: Readonly<Record<string, Touch>>;
  readonly primaryIntentId: string | null;
};

export const EMPTY: Attribution = { acquisition: null, payments: {}, primaryIntentId: null };

export class ConcurrentEdit extends Error {
  constructor() {
    super('Concurrent application edit');
    this.name = 'ConcurrentEdit';
  }
}

/** Freeze acquisition once. A second attempt is a no-op, not an overwrite. */
export function freezeAcquisition(current: Attribution, incoming: Partial<Touch> | null): Attribution {
  if (current.acquisition) return current;
  return { ...current, acquisition: normalise(incoming) };
}

/**
 * Compare-and-swap over the whole record, not just a timestamp. The timestamp
 * alone is not enough where an update trigger may be missing.
 */
export function commit(
  read: () => { value: Attribution; version: string },
  write: (next: Attribution, expectedVersion: string) => boolean,
  change: (a: Attribution) => Attribution,
  attempts = 4,
): Attribution {
  for (let i = 0; i < attempts; i++) {
    const { value, version } = read();
    const next = change(value);
    if (next === value) return value;
    if (write(next, version)) return next;
  }
  throw new ConcurrentEdit();
}

/** Each intent is immutable evidence. A retry cannot replace another payment. */
export function recordPayment(current: Attribution, intentId: string, incoming: Partial<Touch> | null): Attribution {
  if (intentId in current.payments) return current;
  const payments = { ...current.payments, [intentId]: normalise(incoming) };
  return {
    ...current,
    payments,
    primaryIntentId: current.primaryIntentId ?? intentId,
  };
}

/**
 * One complete touch, never a field-by-field blend of two campaigns.
 * Blending produces a combination that never happened.
 */
export function resolvePaymentTouch(current: Attribution, intentId: string): Touch {
  const direct = current.payments[intentId];
  if (direct && !isUnknown(direct)) return direct;
  return UNKNOWN;
}

/**
 * What to show as the origin of a payment: the frozen acquisition source,
 * falling back to the payment's own complete touch ONLY when acquisition is
 * entirely unknown. Never written back to the record.
 */
export function displayTouch(current: Attribution, intentId: string): Touch {
  const acq = current.acquisition;
  if (acq && !isUnknown(acq)) return acq;
  const pay = current.payments[intentId];
  return pay && !isUnknown(pay) ? pay : UNKNOWN;
}

const AUTOMATED_SOURCES = new Set(['lifecycle', 'reminder-engine']);
const AUTOMATED_MEDIA = new Set(['email', 'whatsapp']);

/**
 * "Paid because of a reminder" is defined narrowly on purpose, and is NEVER
 * inferred from the acquisition source - even when that source is itself an
 * automated campaign, which is exactly when the inference would flatter us.
 */
export function creditedToAutomation(current: Attribution, intentId: string): boolean {
  const t = current.payments[intentId];
  if (!t || isUnknown(t)) return false;
  return AUTOMATED_SOURCES.has(t.source) && AUTOMATED_MEDIA.has(t.medium);
}

export type ApplicationMatch = { readonly applicationId: string; readonly programme: string };

/**
 * Ambiguity returns nothing. A report that says "unattributable" is usable; a
 * report that silently picks one of two possibilities is not.
 */
export function attributeToApplication(
  candidates: readonly ApplicationMatch[],
  programme: string,
): string | null {
  const matches = candidates.filter((c) => c.programme === programme);
  return matches.length === 1 ? matches[0].applicationId : null;
}

export type Segment = 'individual' | 'institutional';

const INSTITUTIONAL = [
  'principal', 'head', 'director', 'coordinator', 'teacher', 'dean',
  'counsellor', 'owner', 'founder', 'administrator', 'manager',
];

/** Derived from the stated role, in one place, so no report re-implements it. */
export function segmentFor(designation: string | null | undefined): Segment {
  const d = (designation ?? '').toLowerCase();
  return INSTITUTIONAL.some((role) => d.includes(role)) ? 'institutional' : 'individual';
}

/**
 * An individual converts zero or one times. An institutional contact converts
 * in bulk. Crediting a school's whole intake to one parent is the error that
 * discredits a dashboard permanently.
 */
export function conversionCount(
  segment: Segment,
  opts: { ownApplicationPaid: boolean; institutionPaidInWindow: number },
): number {
  return segment === 'individual' ? (opts.ownApplicationPaid ? 1 : 0) : opts.institutionPaidInWindow;
}
