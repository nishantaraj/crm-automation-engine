import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ConcurrentEdit, EMPTY, attributeToApplication, commit, conversionCount, creditedToAutomation,
  displayTouch, freezeAcquisition, isUnknown, normalise, recordPayment, resolvePaymentTouch, segmentFor,
} from '../Src/attribution.ts';
import type { Attribution } from '../Src/attribution.ts';

test('a missing tag is stored as unknown, never as direct', () => {
  assert.ok(isUnknown(normalise(null)));
  assert.ok(isUnknown(normalise({ source: 'direct', medium: '', campaign: 'not set' })));
  assert.equal(normalise({ source: ' Newsletter ' }).source, 'newsletter');
});

test('acquisition is frozen once and a second attempt changes nothing', () => {
  const first = freezeAcquisition(EMPTY, { source: 'search', medium: 'organic', campaign: 'brand' });
  const second = freezeAcquisition(first, { source: 'paid', medium: 'cpc', campaign: 'retarget' });
  assert.equal(second.acquisition?.source, 'search');
  assert.equal(second, first, 'the same object is returned, so nothing is written');
});

test('an honest unknown still counts as frozen', () => {
  const frozen = freezeAcquisition(EMPTY, null);
  const later = freezeAcquisition(frozen, { source: 'paid', medium: 'cpc', campaign: 'x' });
  assert.ok(isUnknown(later.acquisition!), 'a late tag cannot rewrite history');
});

test('each payment intent is immutable evidence', () => {
  let a = recordPayment(EMPTY, 'pi_1', { source: 'lifecycle', medium: 'email', campaign: 'reminder' });
  a = recordPayment(a, 'pi_1', { source: 'paid', medium: 'cpc', campaign: 'other' });
  assert.equal(a.payments['pi_1'].source, 'lifecycle', 'a retry cannot replace the evidence');
});

test('the primary payment stays distinguishable from later instalments', () => {
  let a = recordPayment(EMPTY, 'pi_1', { source: 'search', medium: 'organic', campaign: 'brand' });
  a = recordPayment(a, 'pi_2', { source: 'lifecycle', medium: 'email', campaign: 'instalment' });
  assert.equal(a.primaryIntentId, 'pi_1');
  assert.equal(Object.keys(a.payments).length, 2);
});

test('a touch is taken whole, never blended field by field', () => {
  const a = recordPayment(EMPTY, 'pi_1', { source: 'lifecycle', medium: '', campaign: '' });
  const t = resolvePaymentTouch(a, 'pi_1');
  assert.equal(t.source, 'lifecycle');
  assert.equal(t.medium, 'unknown', 'the gap stays a gap rather than borrowing another campaign');
  assert.ok(isUnknown(resolvePaymentTouch(a, 'pi_missing')));
});

test('display falls back to the payment touch only when acquisition is wholly unknown', () => {
  const known = recordPayment(
    freezeAcquisition(EMPTY, { source: 'search', medium: 'organic', campaign: 'brand' }),
    'pi_1',
    { source: 'paid', medium: 'cpc', campaign: 'retarget' },
  );
  assert.equal(displayTouch(known, 'pi_1').source, 'search');

  const blank = recordPayment(freezeAcquisition(EMPTY, null), 'pi_1', {
    source: 'paid', medium: 'cpc', campaign: 'retarget',
  });
  assert.equal(displayTouch(blank, 'pi_1').source, 'paid');
});

test('automation credit is never inferred from the acquisition source', () => {
  // The acquisition source IS an automated campaign. Crediting the payment to
  // automation on that basis is exactly the flattering inference to refuse.
  const a = recordPayment(
    freezeAcquisition(EMPTY, { source: 'lifecycle', medium: 'email', campaign: 'reminder' }),
    'pi_1',
    null,
  );
  assert.equal(creditedToAutomation(a, 'pi_1'), false);
});

test('automation credit is given when the payment touch itself says so', () => {
  const a = recordPayment(EMPTY, 'pi_1', { source: 'lifecycle', medium: 'email', campaign: 'reminder' });
  assert.equal(creditedToAutomation(a, 'pi_1'), true);
});

test('ambiguity returns nothing rather than guessing', () => {
  const candidates = [
    { applicationId: 'APP-1', programme: 'DEMO-101' },
    { applicationId: 'APP-2', programme: 'DEMO-101' },
    { applicationId: 'APP-3', programme: 'DEMO-202' },
  ];
  assert.equal(attributeToApplication(candidates, 'DEMO-202'), 'APP-3');
  assert.equal(attributeToApplication(candidates, 'DEMO-101'), null);
  assert.equal(attributeToApplication(candidates, 'DEMO-999'), null);
});

test('a role decides the segment, in one place', () => {
  assert.equal(segmentFor('Principal'), 'institutional');
  assert.equal(segmentFor('Head of Sixth Form'), 'institutional');
  assert.equal(segmentFor('Parent'), 'individual');
  assert.equal(segmentFor(null), 'individual');
});

test("a school's whole intake is never credited to one parent", () => {
  assert.equal(conversionCount('individual', { ownApplicationPaid: true, institutionPaidInWindow: 40 }), 1);
  assert.equal(conversionCount('individual', { ownApplicationPaid: false, institutionPaidInWindow: 40 }), 0);
  assert.equal(conversionCount('institutional', { ownApplicationPaid: false, institutionPaidInWindow: 40 }), 40);
});

test('a compare-and-swap retries a concurrent edit and then gives up loudly', () => {
  let stored: Attribution = EMPTY;
  let version = 'v1';
  let collisions = 2;
  const read = () => ({ value: stored, version });
  const write = (next: Attribution, expected: string): boolean => {
    if (collisions > 0) {
      collisions--;
      version = `v${version.slice(1)}x`;
      return false;
    }
    if (expected !== version) return false;
    stored = next;
    return true;
  };
  const out = commit(read, write, (a) => freezeAcquisition(a, { source: 'search' }));
  assert.equal(out.acquisition?.source, 'search');

  collisions = 99;
  assert.throws(() => commit(read, write, (a) => recordPayment(a, 'pi_9', null)), ConcurrentEdit);
});
