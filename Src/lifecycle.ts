/**
 * Lead lifecycle: a derived stage, and a stage machine that collects every
 * blocker before refusing.
 *
 * Two ideas worth stealing:
 *
 * 1. A person's stage is DERIVED from their records, not stored on a person
 *    row. Storing it means two sources of truth and a nightly job to argue
 *    between them.
 * 2. An advance collects ALL blockers and raises one readable message.
 *    Failing on the first blocker makes a user fix one thing, retry, and be
 *    told about the next. That is four round trips to learn four facts.
 */

export const STAGES = [
  'new_lead',
  'meeting_scheduled',
  'meeting_done',
  'nurturing',
  'opportunity',
  'converted',
  'post_conversion',
] as const;

export type LifecycleStage = (typeof STAGES)[number];
export type SideState = 'dead' | 'reactivation' | 'unsubscribed';
export type AnyStage = LifecycleStage | SideState;

const RANK = new Map<AnyStage, number>(STAGES.map((s, i) => [s, i]));

export type Touch = {
  readonly contactKey: string;
  readonly stage: AnyStage;
  readonly at: Date;
};

/**
 * Group touches by contact and take the MOST ADVANCED stage reached.
 * Terminal states win outright: an unsubscribe is not undone by a later
 * booking, and that asymmetry has to be explicit or it gets lost.
 */
export function deriveStage(touches: readonly Touch[]): AnyStage {
  if (touches.length === 0) return 'new_lead';
  if (touches.some((t) => t.stage === 'unsubscribed')) return 'unsubscribed';

  let best: AnyStage = 'new_lead';
  let bestRank = -1;
  for (const t of touches) {
    const rank = RANK.get(t.stage);
    if (rank !== undefined && rank > bestRank) {
      bestRank = rank;
      best = t.stage;
    }
  }
  if (bestRank === -1) {
    // Only side states present. The latest one wins.
    return [...touches].sort((a, b) => b.at.getTime() - a.at.getTime())[0].stage;
  }
  return best;
}

export function deriveByContact(touches: readonly Touch[]): Map<string, AnyStage> {
  const grouped = new Map<string, Touch[]>();
  for (const t of touches) {
    const key = t.contactKey.trim().toLowerCase();
    const list = grouped.get(key);
    if (list) list.push(t);
    else grouped.set(key, [t]);
  }
  return new Map([...grouped].map(([k, v]) => [k, deriveStage(v)]));
}

export const DEAL_STAGES = [
  'booked',
  'met',
  'proposal_sent',
  'decision_maker_engaged',
  'terms_agreed',
  'registration_open',
  'won',
  'delivered',
] as const;

export type DealStage = (typeof DEAL_STAGES)[number];

export type Deal = {
  readonly stage: DealStage;
  readonly proposalSentAt: Date | null;
  readonly datesAgreedInWriting: boolean;
  readonly decisionMakerName: string | null;
  readonly paidAt: Date | null;
};

export class StageRefused extends Error {
  readonly blockers: readonly string[];
  constructor(blockers: readonly string[]) {
    super(blockers.join(' '));
    this.name = 'StageRefused';
    this.blockers = blockers;
  }
}

/** Every requirement for entering a stage, in one place and in plain words. */
function blockersFor(deal: Deal, target: DealStage): string[] {
  const out: string[] = [];
  if (target === 'proposal_sent' && !deal.proposalSentAt) {
    out.push('Record the date the proposal was sent.');
  }
  if (target === 'decision_maker_engaged' && !deal.decisionMakerName) {
    out.push('Name the decision maker you spoke to.');
  }
  if (target === 'terms_agreed' && !deal.datesAgreedInWriting) {
    out.push('Dates must be agreed in writing.');
  }
  if (target === 'won' && !deal.paidAt) {
    out.push('Won is recorded at payment received - set the paid date.');
  }
  return out;
}

/**
 * Advance exactly one stage. Skipping stages is how a pipeline report starts
 * describing a process nobody follows.
 */
export function advance(deal: Deal, target: DealStage): Deal {
  const from = DEAL_STAGES.indexOf(deal.stage);
  const to = DEAL_STAGES.indexOf(target);
  if (to === -1) throw new StageRefused([`Unknown stage "${target}".`]);
  if (to <= from) throw new StageRefused(['A deal moves forward one stage at a time.']);
  if (to > from + 1) {
    throw new StageRefused([`Move to "${DEAL_STAGES[from + 1]}" first - one stage at a time.`]);
  }
  const blockers = blockersFor(deal, target);
  if (blockers.length > 0) throw new StageRefused(blockers);
  return { ...deal, stage: target };
}
