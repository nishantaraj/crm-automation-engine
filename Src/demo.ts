/**
 * A seventy-day simulation of one application, printed day by day.
 *
 * Invented data. Run with: npm run demo
 */
import { DEFAULT_LADDER, addDays, ceiling, decide } from './reminder-ladder.ts';
import type { SendRecord } from './types.ts';
import { DEFAULT_CAPS, alreadySent, withinCaps } from './guards.ts';
import { FRESH_CIRCUIT, circuitStatus, recordOutcome, sendingEnabled } from './switches.ts';
import type { SendLogRow } from './guards.ts';

const ANCHOR = new Date('2026-03-01T09:00:00Z');
const START = new Date('2026-05-01T09:00:00Z');
const RECIPIENT = 'family@example.com';
const PROGRAMME = 'DEMO-101';
const SUBJECT = 'STU-0042';

const history: SendRecord[] = [];
const log: SendLogRow[] = [];
let circuit = FRESH_CIRCUIT;
let switchOn = true;

const read = (): readonly SendLogRow[] => log;

console.log(`Application ${SUBJECT} on ${PROGRAMME}. Ceiling: ${ceiling(DEFAULT_LADDER)} messages.\n`);

for (let day = 0; day <= 70; day++) {
  const now = addDays(ANCHOR, day);

  // A provider outage on days 30 to 34.
  if (day === 30) switchOn = false;
  if (day === 35) switchOn = true;

  if (!sendingEnabled(() => switchOn)) {
    if (day === 30) console.log(`day ${String(day).padStart(2)}  -- sending switched off (${circuitStatus(circuit, switchOn)})`);
    continue;
  }

  const verdict = decide({ now, anchor: ANCHOR, programmeStart: START, history, recipient: RECIPIENT, programme: PROGRAMME });
  if (!verdict.send) continue;

  const dupe = alreadySent(read, { recipient: RECIPIENT, template: verdict.stage.template, subjectId: SUBJECT });
  const caps = withinCaps(read, { recipient: RECIPIENT, template: verdict.stage.template, subjectId: SUBJECT, now }, DEFAULT_CAPS);
  const blocked = !dupe.allowed ? dupe : !caps.allowed ? caps : null;

  if (blocked && blocked.allowed === false) {
    console.log(`day ${String(day).padStart(2)}  skip ${verdict.stage.key.padEnd(10)} (${blocked.reason})`);
    continue;
  }

  circuit = recordOutcome(circuit, { ok: true });
  history.push({ recipient: RECIPIENT, programme: PROGRAMME, template: verdict.stage.template, sentAt: now });
  log.push({ recipient: RECIPIENT, template: verdict.stage.template, subjectId: SUBJECT, sentAt: now, status: 'sent' });
  console.log(
    `day ${String(day).padStart(2)}  SEND ${verdict.stage.key.padEnd(10)} ${verdict.stage.template}${verdict.isFinal ? '  (final)' : ''}`,
  );
}

console.log(`\n${history.length} messages sent over 70 days, ceiling ${ceiling(DEFAULT_LADDER)}.`);
