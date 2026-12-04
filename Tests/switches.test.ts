import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FRESH_CIRCUIT, RunLease, SlidingWindow, circuitStatus, clientIp, followUpEnabled,
  paymentAllowed, recordOutcome, releasable, sendingEnabled,
} from '../Src/switches.ts';

const boom = () => {
  throw new Error('database unavailable');
};

test('sending fails closed when the switch cannot be read', () => {
  assert.equal(sendingEnabled(boom), false);
  assert.equal(sendingEnabled(() => true), true);
  assert.equal(sendingEnabled(() => false), false);
});

test('follow-ups fail open, because silence is the failure there', () => {
  assert.equal(followUpEnabled(boom), true);
  assert.equal(followUpEnabled(() => false), false, 'an explicit off is still obeyed');
});

test('payments fail open, because a hiccup must never block a real payment', () => {
  assert.equal(paymentAllowed(boom), true);
  assert.equal(paymentAllowed(() => false), false);
});

test('the backlog firewall holds back everything created before the resume', () => {
  const resumed = new Date('2026-03-10T00:00:00Z');
  const now = new Date('2026-03-11T00:00:00Z');
  assert.equal(releasable(new Date('2026-02-01T00:00:00Z'), () => resumed, now), false);
  assert.equal(releasable(new Date('2026-03-10T06:00:00Z'), () => resumed, now), true);
});

test('an unreadable resume time cannot release the backlog either', () => {
  const now = new Date('2026-03-11T00:00:00Z');
  assert.equal(releasable(new Date('2026-02-01T00:00:00Z'), boom, now), false);
  assert.equal(releasable(new Date('2026-02-01T00:00:00Z'), () => null, now), false);
});

test('the circuit trips only after consecutive failures', () => {
  let s = FRESH_CIRCUIT;
  for (let i = 0; i < 24; i++) s = recordOutcome(s, { ok: false, error: 'smtp timeout' }, 25);
  assert.equal(s.paused, false);
  s = recordOutcome(s, { ok: false, error: 'smtp timeout' }, 25);
  assert.equal(s.paused, true);
  assert.equal(s.reason, 'smtp timeout');
});

test('one success resets the run of failures', () => {
  let s = FRESH_CIRCUIT;
  for (let i = 0; i < 24; i++) s = recordOutcome(s, { ok: false }, 25);
  s = recordOutcome(s, { ok: true }, 25);
  assert.equal(s.consecutiveFailures, 0);
  for (let i = 0; i < 24; i++) s = recordOutcome(s, { ok: false }, 25);
  assert.equal(s.paused, false, 'the counter restarted');
});

test('the timestamp always moves forward so a compare-and-swap can detect a race', () => {
  let s = FRESH_CIRCUIT;
  const stamps: number[] = [];
  for (let i = 0; i < 50; i++) {
    s = recordOutcome(s, { ok: i % 2 === 0 });
    stamps.push(s.updatedAt);
  }
  for (let i = 1; i < stamps.length; i++) assert.ok(stamps[i] > stamps[i - 1]);
});

test('paused and failing are told apart', () => {
  assert.equal(circuitStatus(FRESH_CIRCUIT, true), 'healthy');
  assert.equal(circuitStatus(FRESH_CIRCUIT, false), 'paused');
  assert.equal(circuitStatus({ ...FRESH_CIRCUIT, consecutiveFailures: 3 }, true), 'failing');
  assert.equal(circuitStatus({ ...FRESH_CIRCUIT, paused: true }, true), 'paused');
});

test('a run lease stops a job overlapping itself', () => {
  const lease = new RunLease();
  const now = new Date('2026-03-01T00:00:00Z');
  assert.equal(lease.claim('reminders', 'run-a', now), true);
  assert.equal(lease.claim('reminders', 'run-b', now), false);
});

test('an expired run cannot clear its successor lock', () => {
  const lease = new RunLease();
  const t0 = new Date('2026-03-01T00:00:00Z');
  lease.claim('reminders', 'run-a', t0, 1_000);
  const t1 = new Date(t0.getTime() + 5_000);
  assert.equal(lease.claim('reminders', 'run-b', t1), true, 'the lease expired');
  assert.equal(lease.release('reminders', 'run-a'), false, 'the old owner may not release it');
  assert.equal(lease.release('reminders', 'run-b'), true);
});

test('the sliding window limits and then recovers', () => {
  const w = new SlidingWindow(3, 60_000);
  const t = (s: number) => new Date(Date.UTC(2026, 2, 1, 0, 0, s));
  assert.deepEqual([w.take('k', t(0)), w.take('k', t(1)), w.take('k', t(2)), w.take('k', t(3))], [true, true, true, false]);
  assert.equal(w.take('k', t(61)), true, 'the window has moved on');
  assert.equal(w.take('other', t(3)), true, 'keys are independent');
});

test('the caller address is read from the rightmost forwarded entry', () => {
  // Everything left of the proxy-appended value is caller-supplied.
  assert.equal(clientIp({ 'x-forwarded-for': '203.0.113.9, 198.51.100.7' }), '198.51.100.7');
  assert.equal(clientIp({ 'cf-connecting-ip': '198.51.100.7', 'x-forwarded-for': '203.0.113.9' }), '198.51.100.7');
  assert.equal(clientIp({}), null);
});
