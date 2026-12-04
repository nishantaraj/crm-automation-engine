# crm-automation-engine

Original, tested building blocks for the part of a CRM that acts on its own: a
reminder schedule that cannot fire stale, send guards that fail closed, kill
switches with deliberately different failure modes, a circuit breaker, run
leases, a stage machine, and attribution that refuses to guess.

Written from scratch with invented data. It is not any company's
implementation — it is the set of patterns I reach for, in a form you can run.

The thinking behind each one is in
[Automation safety engineering](https://github.com/nishantaraj/case-studies/blob/main/05-Automation-And-AI/Automation-Safety-Engineering.md)
and
[Attribution and conversion measurement](https://github.com/nishantaraj/case-studies/blob/main/07-CRM-And-Sales-Operations/Attribution-And-Conversion-Measurement.md).

## Run it

No install. TypeScript runs directly on Node 22.6 or newer.

```sh
npm test     # 69 tests
npm run demo # simulate one application over 70 days
```

```
Application STU-0042 on DEMO-101. Ceiling: 9 messages.

day  0  SEND nudge      reminder_general
day  7  SEND c1_day7    reminder_deadline
day  9  SEND c2_day2    reminder_extension
day 19  SEND c3_day5    reminder_last_extension
day 30  -- sending switched off (paused)
day 54  SEND final      reminder_refund_deadline  (final)

5 messages sent over 70 days, ceiling 9.
```

## What is in here

| Module | What it is |
|---|---|
| `Src/reminder-ladder.ts` | The schedule, as a pure function. Windows rather than due dates |
| `Src/guards.ts` | Idempotency, runaway caps, opt-out detection, one reason-returning block check |
| `Src/switches.ts` | Kill switches, the backlog firewall, a circuit breaker, run leases, a sliding-window limiter |
| `Src/lifecycle.ts` | Derived lead stage, and a deal machine that collects every blocker before refusing |
| `Src/attribution.ts` | Frozen acquisition, immutable payment touches, segment-aware conversion counting |

## The six ideas worth stealing

**A stage has a window, not a due date.** This is the difference between a
schedule and a backlog. A job that runs late skips what it missed instead of
firing four messages in one burst.

```ts
{ key: 'c1_day5', dueDay: 5, closesDay: 7, template: 'reminder_general' }
```

**A guard that errors must not read as a pass.** The worst production bug I
have fixed in this area was a single-row read that errored the moment two log
rows existed; the error was treated as "never sent", and the message re-sent on
every scheduled run, forever. Every guard here counts rows and fails closed.

**Return a reason, not a boolean.** `blockedReason()` answers with
`no_address`, `internal`, `suppressed`, `booked_again` or `contacted_recently`.
A `false` at 3am is a support ticket; a reason is a glance at a log.

**Choose the failure direction per control, and write down why.** Sending fails
closed. Follow-ups fail open, because silence is the failure there. Payment
limiting fails open, because a database hiccup must never block a real payment.
All three are correct. Mixing them up by accident is the bug.

**Switching something back on must not release a backlog.** `releasable()`
holds back everything created before sending resumed — and returns *now* when
the resume time cannot be read, so a hiccup cannot release it either.

**Ambiguity returns nothing.** `attributeToApplication()` returns `null` when
two applications match. A report that says "unattributable" is usable; one that
silently picks a side is not.

## Tests

The tests are the documentation. Each one names the failure it prevents:

```
a guard that cannot read its log refuses to send
duplicate rows do not make the guard read as "nothing found"
two siblings may share one family address
quoted history is stripped before looking for opt-out language
address matching is exact, not substring
a late run never fires the stages it missed as a burst
the final notice is never the first thing a person hears from us
an unreadable resume time cannot release the backlog either
an expired run cannot clear its successor lock
automation credit is never inferred from the acquisition source
a school's whole intake is never credited to one parent
every blocker is collected before refusing, not just the first
```

Two are property-style simulations: one walks seventy days and asserts the
message ceiling is never exceeded, the other walks every six hours and asserts
the minimum gap always holds.

## Scope

Invented data throughout. No company code, schema, figures or customer data.
MIT licensed — take any of it.
