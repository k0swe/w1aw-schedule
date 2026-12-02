# Proposal: one operator per band and per mode

**Status: for discussion.** Colorado is considering this policy. This document does not change application behavior, Firestore data, or any event's rules.

## What the policy means

Today, each event has one shift document per UTC two-hour slot, band, and mode. Different band/mode pairs are independently bookable. Under the proposed policy, within one event and one slot:

- **Band exclusivity:** A booked band is unavailable for another reservation, regardless of mode or multi-shift approval. The proposal keeps one booking per band, including when the same operator wants a second mode on that band.
- **Mode ownership:** The first booking in a mode claims that mode for its operator. Only that operator may add bookings in that mode, and only with event-specific `multiShift` approval and on unused bands. The mode stays claimed until its last booking is cleared.
- **Multiple modes:** A multi-shift operator may also claim an unowned mode on an unused band. An operator without multi-shift approval can hold only one booking per slot. Multi-shift approval never lets an operator take a band or a mode already booked by someone else.

With `phone`, `cw`, and `digital`, there are at most three distinct operators per slot, potentially fewer if one operator claims multiple modes; there can be **more than three bookings**. Extra bands let an operator switch bands while staying on the same mode if propagation changes. Existing band/mode restrictions (for example, no phone on 30 m in the current UI) still apply. The scheduler does not monitor actual on-air operation or coordinate between events.

| At 14:00 UTC, Alice holds 20 m phone and Ben (multi-shift approved) holds 40 m digital | Result |
| --- | --- |
| Ben requests 20 m digital | Blocked: 20 m is booked, even though Ben owns digital |
| Ben requests 80 m digital | Allowed: 80 m is free and Ben owns digital |
| Ben requests 15 m CW | Allowed if CW is unclaimed and 15 m is free |
| Ben requests 17 m phone | Blocked: Alice owns phone |
| Casey requests 10 m digital | Blocked: Ben owns digital |
| Casey requests 20 m CW at 16:00 UTC | Unaffected by the 14:00 reservations |

## Recommendation: opt-in policy and a transactional slot record

1. Add an event-level setting such as `reservationPolicy: 'band-mode-pair' | 'exclusive-band-and-mode-owner'`. Treat a missing setting as legacy `band-mode-pair`; do not infer a policy from state, callsign, or event slug. Only a trusted admin workflow should enable it. Initially, allow opt-in only **before reservations open**.
2. Keep the existing `events/{eventId}/shifts/{shiftId}` documents and their IDs. The grid still offers the existing band/mode combinations, subject to eligibility and conflicts; agenda and calendar queries can keep reading the same shift documents. Do not generate fewer shift documents: the valid combinations depend on what operators reserve.
3. For opted-in events, use a small server-managed document at `events/{eventId}/reservationSlots/{slotStartUtcMillis}`. Store the occupied shift IDs, bands, modes, and operator UIDs (at most one entry per supported band), not copies of profiles or approval notes. Derive the slot key and canonical band/mode from the stored shift, validate the event ID, event bounds, UTC cadence, and catalog, and reject inconsistent shift data. The slot record is the authority for cross-shift conflicts; the shift documents are the schedule's read model. Maintain both in the same Firestore transaction. Initialize empty slot records before opening a new event; after activation, treat a missing record as an integrity error, not proof the slot is free.
4. Use authenticated Firebase callables for reserve, cancel, and admin assign/clear for opted-in events. Read the event, shift, slot state, and any required approval/profile documents before writing. Authorize the actor from Firebase Auth and the event's admin list; read the target operator's approval and necessary profile fields server-side rather than trusting a client-supplied UID for self-service or a client-supplied profile. Make approval, valid band/mode, and time-window checks explicit for all mutation paths; decide whether admin actions may override other eligibility checks, **never** band exclusivity or mode ownership.

### Reservation and release

- **Reserve:** Check the target cell and reject any other booking on that band. If the requested mode has entries, every entry must belong to the target operator; otherwise reject the mode conflict. If the operator already holds another booking in the slot, require their event-specific multi-shift approval. Write the slot entry and shift reservation together. Competing requests touch the same slot document, so Firestore retries against the latest state. An identical retry must not create another booking.
- **Cancel:** Verify the caller and the expected reservation version (or equivalent), then clear the shift and only its matching slot entry atomically. Release the band immediately; release the mode only when its last entry is removed. An already-empty cancel can be a no-op. If slot and shift state disagree, fail closed and flag the discrepancy for reconciliation.
- **Admin reassign:** Validate the resulting slot state in the same transaction. Replacing the sole booking in a mode can transfer ownership, but reassigning one of several bookings in that mode to another operator would split ownership and must be rejected. Any future whole-mode transfer or move between cells must be atomic, not a series of independent cancellations and bookings.

The repository already uses Firebase Cloud Functions and a Firestore transaction in [`createEvent`](../functions/src/createEvent.ts); no new scheduling service is needed. A shared slot document deliberately serializes bookings for that event and time only. Monitor contention and surface a retryable error if Firestore exhausts retries. Separate band and mode lock documents are another viable design, but would need owner-aware mode claims and last-booking release bookkeeping. Client-only filtering or an after-write trigger cannot prevent conflicting reservations from being accepted.

## Wiring and rollout

- [`ScheduleService`](../web/src/app/schedule/schedule.service.ts) currently updates shift documents directly. For enabled events, route operator and admin mutations to the callables and show actionable conflict errors. In [`schedule-cell`](../web/src/app/schedule/schedule-cell/schedule-cell.component.ts), distinguish **booked** from **band occupied** or **mode owned by another operator** and keep eligible cancellation available. Compute conflict indicators from live occupancy for the whole slot, across band groups and mode tabs; for example, use the existing shift data with a slot/day-level listener. Never treat the UI's view as authoritative or add new exposure of approval notes or profile fields.
- In [Firestore rules](../firestore/firestore.rules), deny **all** direct client shift updates for opted-in events, including the existing admin allowance, and deny direct slot-state writes. Keep legacy permissions for legacy events. Gate the entire allow expression, not just the non-admin branch. Deploy the new mutation paths and rules before enabling any event; old clients must fail closed on opted-in events. Keep policy changes server-controlled and validate unknown policy values rather than silently treating them as legacy.
- Audit Admin SDK writers, which bypass those rules. In particular, [`initShifts`](../functions/src/initShifts.ts) currently sets shift documents with empty reservations. For opted-in events, make initialization create missing cells without resetting existing reservations, or prohibit reruns once scheduling opens. Any future bulk cleanup, import, approval-driven release, or repair must use the same invariant or run under a write freeze. Define a consistency check that compares occupied shifts with slot state and reports orphaned or conflicting entries before attempting repair.
- Pilot on a **new or unbooked** Colorado event after explicit coordinator approval. Do not enable this on the December or historical schedules by default. If migrating an already booked event becomes necessary, freeze reservation writes, scan each slot for conflicts, have coordinators resolve conflicts explicitly, seed and verify slot state from the remaining reservations, then switch policy and reopen. Never silently drop bookings. For rollback, freeze writes and reconcile first; only deliberately restore legacy booking semantics if organizers accept that conflicting pairs may then be booked.

## Explain unavailable shifts in the grid

Keep **reserved** (this cell actually has a booking) distinct from **unavailable** (this cell is empty but cannot be booked). Do not mark an empty cell as reserved or make it look like the blocking operator booked that cell. For an unavailable cell, derive a reason and its tooltip text together from the same availability evaluation. Use the existing live schedule data across the whole event slot, including other mode tabs and band groups. Evaluate the intended operator: the signed-in operator for self-booking, or the selected operator for an admin assignment. An operator's own existing reservation is not a blocked booking if they can still cancel it.

| Situation | Example explanation |
| --- | --- |
| Another operator booked this exact cell | “W0AAA has this shift reserved.” |
| An otherwise eligible single-shift operator already has another booking in this slot | “You have 20 m digital reserved.” Include the band and mode even if the booking is outside the visible tab or band group. |
| Under the proposed policy, Ben (multi-shift approved, 40 m digital) checks 20 m digital while Alice (W0AAA) has 20 m phone | “W0AAA has 20 m reserved.” Ben owns digital, but 20 m is still unavailable. |
| Under the proposed policy, the band is free but another operator owns the mode | “W0AAA has phone reserved in this time slot.” |
| The cell cannot be booked for another reason | Give the actionable reason where possible, e.g. “This shift has ended,” “Phone is not available on 30 m,” or “You need approval for this event.” |

Use a consistent priority when several reasons apply: show the exact-cell booking when present; for empty cells, show slot/pair validity and eligibility first, then the operator's single-shift limit, then band and mode conflicts (band first). Multiple bookings in the same mode for the same operator should not produce a mode conflict for that operator. If live occupancy is not yet available, show a loading or availability-unknown state rather than a misleading “open” or “reserved” state. Only use callsigns the schedule is already allowed to show; use “Another operator” if the callsign is missing or not visible, and “You” for the viewer's own blocking booking. Never display Firebase UIDs, private profiles, or approval notes.

Use the existing Angular Material stack (for example, `MatTooltip` on a trigger that can receive hover and focus even when the booking control is disabled). Make the same reason available as an accessible description and discoverable without a mouse, including on touch; do not make a disabled booking action operable just to show a tooltip. Re-evaluate the reason on reservation changes, and use the same plain-language explanations for a rejected booking when someone else wins a race. The server transaction, not the tooltip, remains authoritative.

## Acceptance checks for a future implementation

- Emulator tests: concurrent requests for the same band (including across modes) or by different operators for the same mode admit only one winner. A multi-shift operator can book multiple free bands in their own mode and claim an unowned mode on a free band; a non-multi-shift operator cannot add another booking. Verify that three distinct mode owners can coexist with more than three bookings, and that separate events and adjacent slots do not block each other.
- Verify exact UTC slot boundaries, event bounds, and the inclusive stored event end. Check partial and last-booking release, stale cancel, admin reassignment (including a rejected split-mode transfer), and failure atomicity. Unauthorized users, unapproved targets, and direct client writes (including admin writes on enabled events) must be rejected as designed.
- UI tests: assert the single-shift, Ben/Alice band conflict, mode ownership, and missing-callsign examples; verify blocked cells are not represented as booked and that reasons are available by pointer and keyboard. Conflicts show across hidden bands and modes and update live; canceling frees the band but keeps the mode blocked for others until its last booking is cleared. A race lost to another browser shows the corresponding reason. Verify agenda, calendar, and legacy-event behavior are unchanged, and shift initialization cannot clear an opted-in booking.

## Decisions before implementation

- May event admins assign or clear shifts in edge cases (for example, late changes or an operator with incomplete eligibility), and how should those actions be audited?
- Which future event should pilot the policy, and is pre-booking opt-in sufficient for the first release?
