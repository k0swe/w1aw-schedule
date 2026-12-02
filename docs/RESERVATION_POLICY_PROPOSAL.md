# Proposal: one reservation per band and per mode

**Status: for discussion.** Colorado is considering this policy. This document does not change application behavior, Firestore data, or any event's rules.

## What the policy means

Today, a shift belongs to an event and represents one UTC two-hour slot, band, and mode. Each shift has one `reservedBy` field, so different band/mode pairs are independently bookable. Under the proposed policy, **within one event and one slot**, every occupied shift must have a different band **and** a different mode from every other occupied shift. With `phone`, `cw`, and `digital`, there are at most three occupied shifts per slot, not three guaranteed openings. Existing band/mode restrictions (for example, no phone on 30 m in the current UI) still apply. The limit governs reservations; it does not monitor actual on-air operation or coordinate between events.

| At 14:00 UTC, with 20 m phone already booked | Result |
| --- | --- |
| 20 m CW | Blocked: 20 m is occupied |
| 40 m phone | Blocked: phone is occupied |
| 40 m CW and then 80 m digital | Both allowed if the other eligibility checks pass |
| 20 m CW at 16:00 UTC | Unaffected by the 14:00 reservation |

## Recommendation: opt-in policy and a transactional slot record

1. Add an event-level setting such as `reservationPolicy: 'band-mode-pair' | 'unique-band-and-mode'`. Treat a missing setting as legacy `band-mode-pair`; do not infer a policy from state, callsign, or event slug. Only a trusted admin workflow should enable it. Initially, allow opt-in only **before reservations open**.
2. Keep the existing `events/{eventId}/shifts/{shiftId}` documents and their IDs. The grid still offers the existing band/mode combinations, subject to eligibility and conflicts; agenda and calendar queries can keep reading the same shift documents. Do not generate fewer shift documents: the valid combinations depend on what operators reserve.
3. For opted-in events, use a small server-managed document at `events/{eventId}/reservationSlots/{slotStartUtcMillis}`. Store the occupied shift IDs, bands, modes, and operator UIDs (at most three entries), not copies of profiles or approval notes. Derive the slot key and canonical band/mode from the stored shift, validate the event ID, event bounds, UTC cadence, and catalog, and reject inconsistent shift data. The slot record is the authority for cross-shift conflicts; the shift documents are the schedule's read model. Maintain both in the same Firestore transaction. Initialize empty slot records before opening a new event; after activation, treat a missing record as an integrity error, not proof the slot is free.
4. Use authenticated Firebase callables for reserve, cancel, and admin assign/clear for opted-in events. Read the event, shift, slot state, and any required approval/profile documents before writing. Authorize the actor from Firebase Auth and the event's admin list; read the target operator's approval and necessary profile fields server-side rather than trusting a client-supplied UID for self-service or a client-supplied profile. Make approval, valid band/mode, and time-window checks explicit for all mutation paths; decide whether admin actions may override other eligibility checks, **never** the band/mode limits.

### Reservation and release

- **Reserve:** Check the target cell and look for the proposed band or mode in the slot state. If either is occupied by a different reservation, return a conflict without changing anything. Otherwise write the slot entry and shift reservation together. Competing requests touch the same slot document, so Firestore retries against the latest state instead of allowing two conflicting writes. A retry of a successful identical request should not create a second entry.
- **Cancel:** Verify the caller can cancel the current reservation. Clear the shift and remove only its matching slot entry in the same transaction. An already-empty cancel can be a no-op; require an expected reservation version (or equivalent) for stale cancel/reassignment requests so they cannot remove a newer booking. If the slot and shift disagree, fail closed and flag the discrepancy for reconciliation instead of guessing.
- **Admin reassign:** Route through the same transaction. Replacing the operator in the same cell keeps its band and mode occupied; treat the previous entry as the one being replaced, not as a conflict. Any future move between cells should check the destination and release the source atomically, not as a separate cancel followed by reserve.
- **Multi-shift approval:** This is a separate, per-operator rule. Unless Colorado decides otherwise, preserve today's behavior: without multi-shift approval an operator may hold only one reservation in the slot; with it they may hold more than one, but only on distinct bands and modes. The slot state makes the operator check part of the same transaction. The policy limits occupied shifts to three, not necessarily three distinct people.

The repository already uses Firebase Cloud Functions and a Firestore transaction in [`createEvent`](../functions/src/createEvent.ts); no new scheduling service is needed. A shared slot document deliberately serializes bookings for that event and time only. Monitor contention and surface a retryable error if Firestore exhausts retries. Separate band/mode lock documents are another viable transaction design, but add bookkeeping for per-operator checks and UI availability. Client-only filtering or an after-write trigger cannot prevent conflicting reservations from being accepted.

## Wiring and rollout

- [`ScheduleService`](../web/src/app/schedule/schedule.service.ts) currently updates shift documents directly. For enabled events, route operator and admin mutations to the callables and show actionable conflict errors. In [`schedule-cell`](../web/src/app/schedule/schedule-cell/schedule-cell.component.ts), distinguish **booked** from **blocked by band/mode** and keep eligible cancellation available. Compute conflict indicators from live occupancy for the whole slot, across band groups and mode tabs; for example, use the existing shift data with a slot/day-level listener. Never treat the UI's view as authoritative or add new exposure of approval notes or profile fields.
- In [Firestore rules](../firestore/firestore.rules), deny **all** direct client shift updates for opted-in events, including the existing admin allowance, and deny direct slot-state writes. Keep legacy permissions for legacy events. Gate the entire allow expression, not just the non-admin branch. Deploy the new mutation paths and rules before enabling any event; old clients must fail closed on opted-in events. Keep policy changes server-controlled and validate unknown policy values rather than silently treating them as legacy.
- Audit Admin SDK writers, which bypass those rules. In particular, [`initShifts`](../functions/src/initShifts.ts) currently sets shift documents with empty reservations. For opted-in events, make initialization create missing cells without resetting existing reservations, or prohibit reruns once scheduling opens. Any future bulk cleanup, import, approval-driven release, or repair must use the same invariant or run under a write freeze. Define a consistency check that compares occupied shifts with slot state and reports orphaned or conflicting entries before attempting repair.
- Pilot on a **new or unbooked** Colorado event after explicit coordinator approval. Do not enable this on the December or historical schedules by default. If migrating an already booked event becomes necessary, freeze reservation writes, scan each slot for conflicts, have coordinators resolve conflicts explicitly, seed and verify slot state from the remaining reservations, then switch policy and reopen. Never silently drop bookings. For rollback, freeze writes and reconcile first; only deliberately restore legacy booking semantics if organizers accept that conflicting pairs may then be booked.

## Acceptance checks for a future implementation

- Emulator tests: concurrent requests for the same cell, same band/different mode, and same mode/different band each admit only one winner. Disjoint pairs in the same slot can both succeed after retries; three distinct pairs fill the slot. Separate events and adjacent slots do not block each other.
- Verify exact UTC slot boundaries, event bounds, and the inclusive stored event end. Check release/rebook, stale cancel, admin reassignment, failure atomicity, and the multi-shift cases in both directions. Unauthorized users, unapproved targets, and direct client writes (including admin writes on enabled events) must be rejected as designed.
- UI tests: conflicts show across hidden bands and modes; canceling removes the corresponding blocks; a race lost to another browser shows a useful error. Verify agenda, calendar, and legacy-event behavior are unchanged, and shift initialization cannot clear an opted-in booking.

## Decisions before implementation

- Does Colorado want to preserve the `multiShift` exception, or require distinct operator UIDs even when bands and modes differ?
- May event admins assign or clear shifts in edge cases (for example, late changes or an operator with incomplete eligibility), and how should those actions be audited?
- Which future event should pilot the policy, and is pre-booking opt-in sufficient for the first release?
