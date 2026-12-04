import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CAPS, alreadySent, blockedReason, freshReplyText, isInternal, readsAsOptOut, withinCaps,
} from '../Src/guards.ts';
import type { SendLogRow } from '../Src/guards.ts';

const row = (over: Partial<SendLogRow> = {}): SendLogRow => ({
  recipient: 'family@example.com',
  template: 'reminder_general',
  subjectId: 'STU-1',
  sentAt: new Date('2026-03-01T09:00:00Z'),
  status: 'sent',
  ...over,
});

const NOW = new Date('2026-03-01T12:00:00Z');

test('a guard that cannot read its log refuses to send', () => {
  const throwing = () => {
    throw new Error('connection reset');
  };
  const v = alreadySent(throwing, { recipient: 'a@example.com', template: 't', subjectId: 'S' });
  assert.equal(v.allowed, false);
  assert.equal(v.allowed === false && v.reason, 'log_unreadable');
});

test('duplicate rows do not make the guard read as "nothing found"', () => {
  // The original bug: two rows made a single-row read error, and the error
  // was treated as "never sent", so the message re-sent on every run.
  const read = () => [row(), row()];
  const v = alreadySent(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-1' });
  assert.equal(v.allowed, false);
  assert.equal(v.allowed === false && v.reason, 'already_sent');
});

test('one message per subject and template, ever', () => {
  const read = () => [row()];
  assert.equal(alreadySent(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-1' }).allowed, false);
  assert.equal(alreadySent(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-2' }).allowed, true);
  assert.equal(alreadySent(read, { recipient: 'family@example.com', template: 'reminder_deadline', subjectId: 'STU-1' }).allowed, true);
});

test('failed and skipped rows do not block a genuine retry', () => {
  const read = () => [row({ status: 'failed' }), row({ status: 'skipped' })];
  assert.equal(alreadySent(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-1' }).allowed, true);
});

test('address matching is exact, not substring', () => {
  // "a@example.com" is a substring of "notaa@example.com".
  assert.equal(isInternal('notaa@other.com', ['other.com']), true);
  const read = () => [row({ recipient: 'aa@example.com' })];
  const v = alreadySent(read, { recipient: 'notaa@example.com', template: 'reminder_general', subjectId: 'STU-1' });
  assert.equal(v.allowed, true, 'a different address must not be treated as the same one');
});

test('two siblings may share one family address', () => {
  const read = () => [row({ subjectId: 'STU-1' })];
  const v = withinCaps(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-2', now: NOW });
  assert.equal(v.allowed, true, 'a per-address quota would punish the honest case');
});

test('a runaway loop on one subject trips the cap', () => {
  const read = () => Array.from({ length: DEFAULT_CAPS.perSubjectCap }, () => row());
  const v = withinCaps(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-1', now: NOW });
  assert.equal(v.allowed, false);
  assert.equal(v.allowed === false && v.reason, 'subject_cap_reached');
});

test('an unreasonable volume at one address trips the volume cap', () => {
  const read = () =>
    Array.from({ length: DEFAULT_CAPS.perAddressVolumeCap }, (_, i) => row({ subjectId: `STU-${i}` }));
  const v = withinCaps(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-999', now: NOW });
  assert.equal(v.allowed, false);
  assert.equal(v.allowed === false && v.reason, 'address_volume_cap_reached');
});

test('rows outside the window do not count', () => {
  const old = new Date(NOW.getTime() - 48 * 3_600_000);
  const read = () => Array.from({ length: 50 }, () => row({ sentAt: old }));
  assert.equal(withinCaps(read, { recipient: 'family@example.com', template: 'reminder_general', subjectId: 'STU-1', now: NOW }).allowed, true);
});

test('quoted history is stripped before looking for opt-out language', () => {
  const reply = [
    'Thanks, this looks great. Please send the invoice.',
    '',
    'On 1 March 2026, Admissions wrote:',
    '> Click here to unsubscribe from these emails.',
  ].join('\n');
  assert.equal(readsAsOptOut(reply), false, 'our own footer must not suppress an interested person');
  assert.ok(freshReplyText(reply).includes('invoice'));
});

test('a genuine opt-out is still caught', () => {
  assert.equal(readsAsOptOut('Please remove me from this list.'), true);
  assert.equal(readsAsOptOut('unsubscribe'), true);
});

test('blockedReason names the reason rather than returning a bare false', () => {
  const base = {
    internalDomains: ['company.example'],
    suppressed: false,
    rebooked: false,
    lastContactAt: null,
    now: NOW,
    quietDays: 3,
  };
  assert.equal(blockedReason({ ...base, address: null }), 'no_address');
  assert.equal(blockedReason({ ...base, address: 'ops@company.example' }), 'internal');
  assert.equal(blockedReason({ ...base, address: 'a@example.com', suppressed: true }), 'suppressed');
  assert.equal(blockedReason({ ...base, address: 'a@example.com', rebooked: true }), 'booked_again');
  assert.equal(
    blockedReason({ ...base, address: 'a@example.com', lastContactAt: new Date(NOW.getTime() - 3_600_000) }),
    'contacted_recently',
  );
  assert.equal(blockedReason({ ...base, address: 'a@example.com' }), null);
});
