import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StageRefused, advance, deriveByContact, deriveStage } from '../Src/lifecycle.ts';
import type { Deal, Touch } from '../Src/lifecycle.ts';

const at = (d: string): Date => new Date(`2026-03-${d}T09:00:00Z`);
const touch = (stage: Touch['stage'], day: string, contactKey = 'lead@example.com'): Touch => ({
  contactKey,
  stage,
  at: at(day),
});

test('the most advanced stage reached wins, not the latest one', () => {
  const stage = deriveStage([touch('opportunity', '01'), touch('meeting_scheduled', '20')]);
  assert.equal(stage, 'opportunity');
});

test('an unsubscribe is terminal and is not undone by a later booking', () => {
  const stage = deriveStage([touch('unsubscribed', '01'), touch('meeting_scheduled', '20')]);
  assert.equal(stage, 'unsubscribed');
});

test('a contact with only side states takes the latest one', () => {
  assert.equal(deriveStage([touch('dead', '01'), touch('reactivation', '10')]), 'reactivation');
});

test('no history is a new lead', () => {
  assert.equal(deriveStage([]), 'new_lead');
});

test('contacts are grouped case-insensitively', () => {
  const byContact = deriveByContact([
    touch('meeting_done', '01', 'Lead@Example.com'),
    touch('opportunity', '02', 'lead@example.com  '),
    touch('new_lead', '03', 'other@example.com'),
  ]);
  assert.equal(byContact.size, 2);
  assert.equal(byContact.get('lead@example.com'), 'opportunity');
});

const deal: Deal = {
  stage: 'booked',
  proposalSentAt: null,
  datesAgreedInWriting: false,
  decisionMakerName: null,
  paidAt: null,
};

test('a deal advances one stage at a time', () => {
  assert.equal(advance(deal, 'met').stage, 'met');
  assert.throws(() => advance(deal, 'proposal_sent'), StageRefused);
});

test('a deal never moves backwards', () => {
  assert.throws(() => advance({ ...deal, stage: 'met' }, 'booked'), StageRefused);
});

test('every blocker is collected before refusing, not just the first', () => {
  const ready: Deal = { ...deal, stage: 'decision_maker_engaged', decisionMakerName: 'A contact' };
  try {
    advance(ready, 'terms_agreed');
    assert.fail('expected a refusal');
  } catch (err) {
    assert.ok(err instanceof StageRefused);
    assert.equal(err.blockers.length, 1);
    assert.match(err.message, /in writing/);
  }
});

test('the refusal is readable by a person, not a code', () => {
  try {
    advance({ ...deal, stage: 'registration_open' }, 'won');
    assert.fail('expected a refusal');
  } catch (err) {
    assert.ok(err instanceof StageRefused);
    assert.match(err.message, /payment received/);
  }
});

test('a complete deal walks the whole pipeline', () => {
  let d: Deal = {
    stage: 'booked',
    proposalSentAt: at('05'),
    datesAgreedInWriting: true,
    decisionMakerName: 'A contact',
    paidAt: at('20'),
  };
  for (const next of ['met', 'proposal_sent', 'decision_maker_engaged', 'terms_agreed', 'registration_open', 'won', 'delivered'] as const) {
    d = advance(d, next);
  }
  assert.equal(d.stage, 'delivered');
});

test('an unknown stage is refused rather than silently ignored', () => {
  assert.throws(() => advance(deal, 'closed_won' as never), StageRefused);
});
