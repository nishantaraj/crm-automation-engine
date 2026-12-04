import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LADDER, FINAL_TEMPLATE, addDays, ceiling, decide, finalDay } from '../Src/reminder-ladder.ts';
import type { LadderInput, SendRecord } from '../Src/types.ts';

const ANCHOR = new Date('2026-03-01T09:00:00Z');
const START = new Date('2026-05-01T09:00:00Z');

function input(over: Partial<LadderInput> = {}): LadderInput {
  return {
    now: ANCHOR,
    anchor: ANCHOR,
    programmeStart: START,
    history: [],
    recipient: 'applicant@example.com',
    programme: 'DEMO-101',
    ...over,
  };
}

const sent = (template: string, at: Date): SendRecord => ({
  recipient: 'applicant@example.com',
  programme: 'DEMO-101',
  template,
  sentAt: at,
});

test('the first nudge is due immediately', () => {
  const d = decide(input());
  assert.equal(d.send, true);
  assert.equal(d.send && d.stage.key, 'nudge');
});

test('a late run sends the most recent due stage, never a stale one', () => {
  // Nothing ran for twelve days. Day 2, 5 and 7 all passed; only day 9-12 is open.
  const d = decide(input({ now: addDays(ANCHOR, 10) }));
  assert.equal(d.send, true);
  assert.equal(d.send && d.stage.key, 'c2_day2');
});

test('a late run never fires the stages it missed as a burst', () => {
  let now = addDays(ANCHOR, 10);
  const history: SendRecord[] = [];
  const fired: string[] = [];
  for (let i = 0; i < 5; i++) {
    const d = decide(input({ now, history }));
    if (!d.send) break;
    fired.push(d.stage.key);
    history.push(sent(d.stage.template, now));
    now = new Date(now.getTime() + 60_000); // same day, a minute later
  }
  assert.deepEqual(fired, ['c2_day2'], 'exactly one stage per open window');
});

test('the minimum gap holds even when a stage is due', () => {
  const now = addDays(ANCHOR, 2);
  const d = decide(input({ now, history: [sent('reminder_general', new Date(now.getTime() - 3_600_000))] }));
  assert.equal(d.send, false);
  assert.equal(d.send === false && d.reason, 'min_gap_not_elapsed');
});

test('a manual send counts towards the minimum gap', () => {
  const now = addDays(ANCHOR, 2);
  const manual = sent('handwritten_note', new Date(now.getTime() - 2 * 3_600_000));
  const d = decide(input({ now, history: [manual] }));
  assert.equal(d.send, false);
});

test('nothing is sent after the final day', () => {
  const d = decide(input({ now: addDays(START, -1) }));
  assert.equal(d.send, false);
  assert.equal(d.send === false && d.reason, 'past_final_day');
});

test('the hard stop is the programme start less the stop window', () => {
  assert.equal(finalDay(input(), DEFAULT_LADDER).toISOString(), addDays(START, -7).toISOString());
});

test('an earlier registration deadline wins over the hard stop', () => {
  const deadline = addDays(START, -20);
  assert.equal(finalDay(input({ deadline }), DEFAULT_LADDER).toISOString(), deadline.toISOString());
});

test('the final notice is never the first thing a person hears from us', () => {
  const d = decide(input({ now: addDays(START, -7) }));
  assert.equal(d.send, false);
  assert.equal(d.send === false && d.reason, 'final_would_be_first_contact');
});

test('the final notice waits for the first contact to age', () => {
  const now = addDays(START, -7);
  const history = [sent('reminder_general', new Date(now.getTime() - 2 * 3_600_000))];
  const d = decide(input({ now, history }));
  assert.equal(d.send, false);
  assert.equal(d.send === false && d.reason, 'min_gap_not_elapsed');
});

test('the final notice sends once the first contact has aged', () => {
  const now = addDays(START, -7);
  const history = [sent('reminder_general', addDays(now, -5))];
  const d = decide(input({ now, history }));
  assert.equal(d.send, true);
  assert.equal(d.send && d.stage.template, FINAL_TEMPLATE);
  assert.equal(d.send && d.isFinal, true);
});

test('only one final notice is ever sent', () => {
  const now = addDays(START, -7);
  const history = [sent('reminder_general', addDays(now, -5)), sent(FINAL_TEMPLATE, addDays(now, -1))];
  const d = decide(input({ now, history }));
  assert.equal(d.send, false);
  assert.equal(d.send === false && d.reason, 'final_already_sent');
});

test('nothing ordinary lands next to the final notice', () => {
  // A programme starting soon pulls the final day forward into the ladder.
  // Day 10 has a stage due, but the final day falls on day 12.
  const start = addDays(ANCHOR, 19);
  const d = decide(input({ now: addDays(ANCHOR, 10), programmeStart: start }));
  assert.equal(d.send, false);
  assert.equal(d.send === false && d.reason, 'too_close_to_final');
});

test('a stage already sent in its own window is not repeated', () => {
  const now = addDays(ANCHOR, 3);
  const history = [sent('reminder_general', addDays(ANCHOR, 2))];
  const d = decide(input({ now, history }));
  assert.equal(d.send, false);
  assert.equal(d.send === false && d.reason, 'stage_already_sent');
});

test('the same template may repeat in a later cycle', () => {
  const history = [sent('reminder_general', addDays(ANCHOR, 2)), sent('reminder_general', addDays(ANCHOR, 5))];
  const d = decide(input({ now: addDays(ANCHOR, 10), history }));
  assert.equal(d.send, true, 'a later cycle is a different window');
});

test('another applicant history does not block this one', () => {
  const other: SendRecord = { ...sent('reminder_general', addDays(ANCHOR, 2)), recipient: 'other@example.com' };
  const d = decide(input({ now: addDays(ANCHOR, 2), history: [other] }));
  assert.equal(d.send, true);
});

test('another programme history does not block this one', () => {
  const other: SendRecord = { ...sent('reminder_general', addDays(ANCHOR, 2)), programme: 'DEMO-202' };
  const d = decide(input({ now: addDays(ANCHOR, 2), history: [other] }));
  assert.equal(d.send, true);
});

test('a short payment window yields fewer messages, never a compressed burst', () => {
  const start = addDays(ANCHOR, 12);
  let now = ANCHOR;
  const history: SendRecord[] = [];
  const fired: string[] = [];
  for (let day = 0; day <= 12; day++) {
    now = addDays(ANCHOR, day);
    const d = decide(input({ now, programmeStart: start, history }));
    if (d.send) {
      fired.push(d.stage.key);
      history.push(sent(d.stage.template, now));
    }
  }
  assert.ok(fired.length > 0 && fired.length < ceiling(), 'bounded, and fewer than a full ladder');
  assert.equal(new Set(fired).size, fired.length, 'no stage fired twice');
});

test('one application can never exceed the ceiling, simulated day by day', () => {
  let history: SendRecord[] = [];
  for (let day = 0; day <= 70; day++) {
    const now = addDays(ANCHOR, day);
    const d = decide(input({ now, history }));
    if (d.send) history = [...history, sent(d.stage.template, now)];
  }
  assert.ok(history.length <= ceiling(), `sent ${history.length}, ceiling ${ceiling()}`);
  assert.equal(history.filter((h) => h.template === FINAL_TEMPLATE).length, 1);
});

test('every gap between sends respects the minimum', () => {
  let history: SendRecord[] = [];
  for (let hour = 0; hour <= 70 * 24; hour += 6) {
    const now = new Date(ANCHOR.getTime() + hour * 3_600_000);
    const d = decide(input({ now, history }));
    if (d.send) history = [...history, sent(d.stage.template, now)];
  }
  for (let i = 1; i < history.length; i++) {
    const gap = (history[i].sentAt.getTime() - history[i - 1].sentAt.getTime()) / 3_600_000;
    assert.ok(gap >= DEFAULT_LADDER.minGapHours, `gap of ${gap}h at index ${i}`);
  }
});
