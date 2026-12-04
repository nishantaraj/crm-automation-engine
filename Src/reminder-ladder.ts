/**
 * A payment reminder schedule, as a pure function.
 *
 * No database, no network, no clock of its own: every input is passed in.
 * That is the whole point. A system that sends mail on its own is only
 * trustworthy if its schedule can be tested without sending anything.
 *
 * The central idea is that a stage has a WINDOW, not a due date. A stage is
 * valid only between `dueDay` and `closesDay`. A job that runs late therefore
 * skips what it missed instead of firing four messages in one burst, which is
 * the difference between a schedule and a backlog.
 */
import type { Decision, LadderConfig, LadderInput, SendRecord, Stage } from './types.ts';

const MS_PER_DAY = 86_400_000;
const MS_PER_HOUR = 3_600_000;

/** Calendar day difference in UTC. Dates are compared as days, never as instants. */
export function daysBetween(from: Date, to: Date): number {
  const a = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
  const b = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
  return Math.round((b - a) / MS_PER_DAY);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

/** The default nine-stage ladder: three cycles plus a deadline notice. */
export const DEFAULT_LADDER: LadderConfig = {
  stages: [
    { key: 'nudge', dueDay: 0, closesDay: 2, template: 'reminder_general' },
    { key: 'c1_day2', dueDay: 2, closesDay: 5, template: 'reminder_general' },
    { key: 'c1_day5', dueDay: 5, closesDay: 7, template: 'reminder_general' },
    { key: 'c1_day7', dueDay: 7, closesDay: 8, template: 'reminder_deadline' },
    { key: 'c2_day2', dueDay: 9, closesDay: 12, template: 'reminder_extension' },
    { key: 'c2_day5', dueDay: 12, closesDay: 14, template: 'reminder_extension' },
    { key: 'c2_day7', dueDay: 14, closesDay: 15, template: 'reminder_deadline' },
    { key: 'c3_day5', dueDay: 19, closesDay: 21, template: 'reminder_last_extension' },
  ],
  minGapHours: 20,
  stopDaysBeforeStart: 7,
  finalMinAgeHours: 24,
  skipDaysAroundFinal: 2,
};

export const FINAL_TEMPLATE = 'reminder_refund_deadline';

/** The last day on which anything at all may be sent. */
export function finalDay(input: LadderInput, cfg: LadderConfig): Date {
  const hardStop = addDays(input.programmeStart, -cfg.stopDaysBeforeStart);
  if (input.deadline && input.deadline.getTime() < hardStop.getTime()) return input.deadline;
  return hardStop;
}

function sendsTo(history: readonly SendRecord[], input: LadderInput): SendRecord[] {
  return history
    .filter((h) => h.recipient === input.recipient && h.programme === input.programme)
    .sort((a, b) => a.sentAt.getTime() - b.sentAt.getTime());
}

/**
 * Decide what, if anything, is due right now.
 *
 * Returns a REASON rather than a bare false. A boolean tells an operator
 * nothing at 3am; a reason string is the difference between a support ticket
 * and a glance at a log.
 */
export function decide(input: LadderInput, cfg: LadderConfig = DEFAULT_LADDER): Decision {
  const mine = sendsTo(input.history, input);
  const last = mine.at(-1);

  // Minimum gap applies to every send, including ones a human triggered.
  if (last) {
    const gapHours = (input.now.getTime() - last.sentAt.getTime()) / MS_PER_HOUR;
    if (gapHours < cfg.minGapHours) return { send: false, reason: 'min_gap_not_elapsed' };
  }

  const stop = finalDay(input, cfg);
  const daysToStop = daysBetween(input.now, stop);

  if (daysToStop < 0) return { send: false, reason: 'past_final_day' };

  const alreadyFinal = mine.some((m) => m.template === FINAL_TEMPLATE);

  // The final notice is good for exactly one calendar day, and may never be
  // the first thing a person hears from us.
  if (daysToStop === 0) {
    if (alreadyFinal) return { send: false, reason: 'final_already_sent' };
    if (!last) return { send: false, reason: 'final_would_be_first_contact' };
    const ageHours = (input.now.getTime() - mine[0].sentAt.getTime()) / MS_PER_HOUR;
    if (ageHours < cfg.finalMinAgeHours) return { send: false, reason: 'first_contact_too_recent' };
    return {
      send: true,
      isFinal: true,
      stage: { key: 'final', dueDay: -1, closesDay: -1, template: FINAL_TEMPLATE },
    };
  }

  // Nothing ordinary may land next to a final notice, in either direction, or
  // it reads as a second "final".
  if (Math.abs(daysToStop) <= cfg.skipDaysAroundFinal) {
    return { send: false, reason: 'too_close_to_final' };
  }

  const age = daysBetween(input.anchor, input.now);

  // Walk the stages newest-first so a late run sends the most recent due
  // stage, never a stale one and never several at once.
  for (const stage of [...cfg.stages].reverse()) {
    if (age < stage.dueDay || age >= stage.closesDay) continue;
    if (hasSentStage(mine, stage, input, cfg)) return { send: false, reason: 'stage_already_sent' };
    return { send: true, stage, isFinal: false };
  }

  return { send: false, reason: 'no_stage_due' };
}

/**
 * A stage counts as sent when its template went out inside this stage's own
 * window. Keying on the template alone would block a legitimate repeat in a
 * later cycle; keying on nothing would send the same cycle twice.
 */
function hasSentStage(
  mine: readonly SendRecord[],
  stage: Stage,
  input: LadderInput,
  _cfg: LadderConfig,
): boolean {
  const opens = addDays(input.anchor, stage.dueDay).getTime();
  const closes = addDays(input.anchor, stage.closesDay).getTime();
  return mine.some(
    (m) => m.template === stage.template && m.sentAt.getTime() >= opens && m.sentAt.getTime() < closes,
  );
}

/** How many messages this ladder can ever produce for one application. */
export function ceiling(cfg: LadderConfig = DEFAULT_LADDER): number {
  return cfg.stages.length + 1;
}
