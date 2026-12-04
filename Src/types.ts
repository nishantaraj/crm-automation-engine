/** Shared types for the engine. Invented data only; no real system is described here. */

export type Stage = {
  /** Stable key used for idempotency. Never derived from generated text. */
  readonly key: string;
  /** Days after the anchor date when this stage becomes due. */
  readonly dueDay: number;
  /** Days after the anchor date when this stage stops being valid. */
  readonly closesDay: number;
  /** Template this stage sends. */
  readonly template: string;
};

export type LadderConfig = {
  readonly stages: readonly Stage[];
  /** Minimum hours between any two sends to one recipient for one programme. */
  readonly minGapHours: number;
  /** Stop sending this many days before the programme starts. */
  readonly stopDaysBeforeStart: number;
  /** A final notice must be at least this many hours after the first send. */
  readonly finalMinAgeHours: number;
  /** Drop ordinary stages landing within this many days either side of a final. */
  readonly skipDaysAroundFinal: number;
};

export type SendRecord = {
  readonly recipient: string;
  readonly programme: string;
  readonly template: string;
  readonly sentAt: Date;
};

export type LadderInput = {
  readonly now: Date;
  /** When the application arrived. Day 0 of the schedule. */
  readonly anchor: Date;
  readonly programmeStart: Date;
  /** Registration deadline, if the programme sets one earlier than the hard stop. */
  readonly deadline?: Date;
  readonly history: readonly SendRecord[];
  readonly recipient: string;
  readonly programme: string;
};

export type Decision =
  | { readonly send: true; readonly stage: Stage; readonly isFinal: boolean }
  | { readonly send: false; readonly reason: string };
