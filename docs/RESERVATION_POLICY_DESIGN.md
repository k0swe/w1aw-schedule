# Design: one operator per band and per mode

**Status: selected by Colorado; opt-in only.** This implementation does not enable the policy on any
existing event. Deploy the web app, Cloud Functions, and Firestore rules together before use. To use
it on a new event, select **One operator per band and per mode** under **Reservation policy** in the
super-admin event creation form, then **Initialize Shifts**. Do not change the policy on an existing
booked event without a migration. Event admins assign approved operators from the existing callsign
dropdown. The server override is not limited by self-service eligibility; the dropdown only lists
approved operators.

## What the policy means

Today, each event has one shift document per UTC two-hour slot, band, and mode. Different band/mode
pairs are independently bookable. Under the `unique-band-and-mode` policy, a self-service booking
conflicts with any other reservation in the same event and slot that uses the same band **or** the
same mode.

- **Single-shift operators** can book only one shift per slot, and only on a band and mode with no
  conflicting reservations.
- **Multi-shift approval lets operators book additional shifts that conflict only with their own
  reservations.** They can reuse a band or mode, but cannot book a shift that conflicts with another
  operator's reservation. For `unique-band-and-mode`, an exact band/mode pair is still a single
  cell, not a second booking. A band or mode remains reserved by an operator until their last
  reservation using it is cleared.
- **Event admins may assign any operator to any existing shift, regardless of the event's
  reservation policy.** The explicit admin assignment can replace an existing booking and bypass
  band or mode conflicts, the multi-shift limit, and self-service eligibility (including event
  approval and timing restrictions). The backend still verifies event-admin authority, a valid
  target operator and shift in the event, and the one-assignee-per-cell data model. Admin
  assignments count when evaluating subsequent self-service bookings: if a band or mode has
  reservations by more than one operator, none of those operators can reuse it through self-service
  while another operator's reservation conflicts.

Without admin overrides, `phone`, `cw`, and `digital` allow at most three distinct operators per
slot, potentially fewer if one operator books multiple modes. There can be **more than three
bookings**, and admin overrides can exceed the three-operator cap. Extra reservations let an
operator change bands or modes if conditions change. Existing band/mode restrictions (for example,
no phone on 30 m in the current UI) still apply to self-service. The scheduler does not monitor
actual on-air operation or coordinate between events.

| At 14:00 UTC, Alice has 20 m phone and Ben (multi-shift approved) has 40 m digital | Result                                                                                       |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Ben requests 20 m digital                                                          | Blocked: 20 m conflicts with Alice's reservation                                             |
| Ben requests 80 m digital                                                          | Allowed: he can reuse digital and 80 m is free                                               |
| Ben requests 40 m CW                                                               | Allowed: he can reuse 40 m and CW is free                                                    |
| Ben requests 15 m CW                                                               | Allowed if CW and 15 m are free                                                              |
| Ben requests 17 m phone                                                            | Blocked: phone conflicts with Alice's reservation                                            |
| Casey requests 10 m digital                                                        | Blocked: digital conflicts with Ben's reservation                                            |
| Casey requests 20 m CW at 16:00 UTC                                                | Unaffected by the 14:00 reservations                                                         |
| An event admin assigns Casey to 10 m digital at 14:00 UTC                          | Allowed as an override; neither Ben nor Casey can now add a digital booking via self-service |

## Design: opt-in policy and a transactional slot record

1. Add an event-level setting such as
   `reservationPolicy: 'band-mode-pair' | 'unique-band-and-mode'`. Treat a missing setting as the
   default `band-mode-pair`; do not infer a policy from state, callsign, or event slug. Only a
   trusted admin workflow should enable it. Initially, allow opt-in only **before reservations
   open**.
2. Keep the existing `events/{eventId}/shifts/{shiftId}` documents and their IDs. The grid still
   offers the existing band/mode combinations, subject to eligibility and conflicts; agenda and
   calendar queries can keep reading the same shift documents. Do not generate fewer shift
   documents: the valid combinations depend on what operators reserve.
3. For opted-in events, use a small server-managed document at
   `events/{eventId}/reservationSlots/{slotStartUtcMillis}`. Store the occupied shift IDs, bands,
   modes, and operator UIDs (one entry per occupied cell, including admin overrides), not copies of
   profiles or approval notes. Derive the slot key and canonical band/mode from the stored shift,
   validate the event ID, event bounds, UTC cadence, and catalog, and reject inconsistent shift
   data. The slot record is the authority for cross-shift conflicts; the shift documents are the
   schedule's read model. Maintain both in the same Firestore transaction. Initialize empty slot
   records before opening a new event; after activation, treat a missing record as an integrity
   error, not proof the slot is free.
4. Use authenticated Firebase callables for reserve, cancel, and admin assign/clear for opted-in
   events. Read the event, shift, slot state, and any required approval/profile documents before
   writing. Authorize the actor from Firebase Auth and the event's admin list; read the target
   operator's approval and necessary profile fields server-side rather than trusting a
   client-supplied UID for self-service or a client-supplied profile. Apply approval, profile
   eligibility, band/mode availability, and timing checks to self-service only. Expose a distinct
   admin operation; a normal self-service request must not gain override behavior merely because its
   caller is an admin.

### Reservation and release

- **Reserve:** Check the target cell and inspect all occupied entries sharing its band or mode.
  Reject any conflict with another operator, including admin-created reservations. Require
  event-specific multi-shift approval to add a booking when the operator already has a booking in
  that slot. Write the slot entry and shift reservation together. Competing requests touch the same
  slot document, so Firestore retries against the latest state. An identical retry must not create
  another booking.
- **Cancel:** Verify the caller and the expected reservation version (or equivalent), then clear the
  shift and only its matching slot entry atomically. Re-evaluate band and mode availability from the
  remaining entries; canceling one booking does not clear other reservations on that band or mode.
  An already-empty cancel can be a no-op. If slot and shift state disagree, fail closed and flag the
  discrepancy for reconciliation.
- **Admin assign, reassign, or clear:** Use the same transaction, but do not enforce self-service
  policy or eligibility on the assignment. On replacement, update only the targeted shift and its
  slot entry, leaving other bookings intact even if their bands or modes now conflict. Record the
  actor, target, previous state, and time for audit. Treat an override that creates a policy
  conflict as valid state, not an integrity error. Use the same stale-write protection for admin
  actions so they do not unknowingly replace a newer booking.

The repository already uses Firebase Cloud Functions and a Firestore transaction in
[`createEvent`](../functions/src/createEvent.ts); no new scheduling service is needed. A shared slot
document deliberately serializes bookings for that event and time only. Monitor contention and
surface a retryable error if Firestore exhausts retries. Separate band and mode lock documents are
another viable design, but would need tracking every booking behind a band or mode reservation,
including overlapping admin assignments. Client-only filtering or an after-write trigger cannot
prevent conflicting reservations from being accepted.

## Wiring and rollout

- [`ScheduleService`](../web/src/app/schedule/schedule.service.ts) currently updates shift documents
  directly. For enabled events, route operator and admin mutations to the callables and show
  actionable conflict errors. In
  [`schedule-cell`](../web/src/app/schedule/schedule-cell/schedule-cell.component.ts), distinguish
  **booked** from **band reserved by another operator** or **mode reserved by another operator** and
  keep eligible cancellation available. Compute conflict indicators from live occupancy for the
  whole slot, across band groups and mode tabs; for example, use the existing shift data with a
  slot/day-level listener. Never treat the UI's view as authoritative or add new exposure of
  approval notes or profile fields.
- In [Firestore rules](../firestore/firestore.rules), deny **all** direct client shift updates for
  opted-in events, including the existing admin allowance, and deny direct slot-state writes. Keep
  existing permissions for `band-mode-pair` events. Gate the entire allow expression, not just the
  non-admin branch. Deploy the new mutation paths and rules before enabling any event; old clients
  must fail closed on opted-in events. Keep policy changes server-controlled and validate unknown
  policy values rather than silently falling back to the default.
- Audit Admin SDK writers, which bypass those rules. In particular,
  [`initShifts`](../functions/src/initShifts.ts) currently sets shift documents with empty
  reservations. For opted-in events, make initialization create missing cells without resetting
  existing reservations, or prohibit reruns once scheduling opens. Any future bulk cleanup, import,
  approval-driven release, or repair must use the same invariant or run under a write freeze. Define
  a consistency check that compares occupied shifts with slot state and reports mismatches or
  orphaned entries before attempting repair; report policy conflicts separately and do not treat
  recorded admin overrides as corruption.
- Pilot on a **new or unbooked** Colorado event after explicit coordinator approval. Do not enable
  this on the December or historical schedules by default. If migrating an already booked event
  becomes necessary, freeze reservation writes, scan each slot for conflicts, have coordinators
  resolve conflicts explicitly, seed and verify slot state from the remaining reservations, then
  switch policy and reopen. Never silently drop bookings. For rollback, freeze writes and reconcile
  first; only deliberately restore `band-mode-pair` booking semantics if organizers accept that
  conflicting pairs may then be booked.

## Explain unavailable shifts in the grid

Keep **reserved** (this cell actually has a booking) distinct from **unavailable** (this cell is
empty but cannot be booked). Do not mark an empty cell as reserved or make it look like the blocking
operator booked that cell. For an unavailable cell, derive a reason and its tooltip text together
from the same availability evaluation. Use the existing live schedule data across the whole event
slot, including other mode tabs and band groups. Evaluate self-service for the signed-in operator.
For explicit admin assignments, show existing bookings and conflicts as context, not as disabled
actions; make replacement of a booked cell explicit. An operator's own existing reservation is not a
blocked booking if they can still cancel it.

| Situation                                                                                                                     | Example explanation                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Another operator booked this exact cell                                                                                       | “W0AAA has this shift reserved.”                                                                                                                 |
| An otherwise eligible single-shift operator already has another booking in this slot                                          | “You have 20 m digital reserved.” Include the band and mode even if the booking is outside the visible tab or band group.                        |
| Under `unique-band-and-mode`, Ben (multi-shift approved, 40 m digital) checks 20 m digital while Alice (W0AAA) has 20 m phone | “W0AAA has 20 m reserved.” Ben can reuse digital, but 20 m conflicts with Alice’s reservation.                                                   |
| Under `unique-band-and-mode`, the band is free but the mode conflicts with another operator’s reservation                     | “W0AAA has phone reserved.”                                                                                                                      |
| The cell cannot be booked for another reason                                                                                  | Give the actionable reason where possible, e.g. “This shift has ended,” “Phone is not available on 30 m,” or “You need approval for this event.” |

Use a consistent priority when several reasons apply: show the exact-cell booking when present; for
empty cells, show slot/pair validity and eligibility first, then the operator's single-shift limit,
then band and mode conflicts (band first). A multi-shift operator’s own reservations should not be
shown as conflicts that block self-service. If live occupancy is not yet available, show a loading
or availability-unknown state rather than a misleading “open” or “reserved” state. Only use
callsigns the schedule is already allowed to show; use “Another operator” if the callsign is missing
or not visible, and “You” for the viewer's own blocking booking. Never display Firebase UIDs,
private profiles, or approval notes.

Use the existing Angular Material stack (for example, `MatTooltip` on a trigger that can receive
hover and focus even when the booking control is disabled). Make the same reason available as an
accessible description and discoverable without a mouse, including on touch; do not make a disabled
booking action operable just to show a tooltip. Re-evaluate the reason on reservation changes, and
use the same plain-language explanations for a rejected booking when someone else wins a race. The
server transaction, not the tooltip, remains authoritative.

## Schedule table extension: automatic booking

Reuse the existing production schedule table, not a separate table or page. The **UTC**, **local
time**, and **day/night** columns stay in place for both policies, with one row per two-hour slot.
The event's reservation policy determines which reservation columns, controls, and booking behavior
appear alongside them. This section describes the next UI iteration, not the current production
behavior. The policy, booking records, and server-side admin override rules remain unchanged. The
admin controls below are separate from self-service selection.

### Table and filters

- **`band-mode-pair` (default):** Keep the existing band/mode grid, the band-group and mode
  dropdowns, and the current per-cell reservation interactions.
- **`unique-band-and-mode`:** Replace only the reservation grid columns with adjacent **Modes** and
  **Bands** columns in the same table. Put booking feedback beneath the band choices; there is no
  separate **Reserve** / **Cancel** button. Add a **Show reservations** checkbox beside the band
  groups, off by default and remembered per event. When checked, append a read-only **Reservations**
  column with one bullet per operator, listing their callsign and all booked pairs in the slot,
  including hidden bands and any additional operators booked through admin overrides.
- For `unique-band-and-mode`, replace the band-group dropdown with independent **LF**, **Low HF**,
  **Hi HF**, and **VHF & UHF** checkboxes above the table. Default to Low HF and Hi HF and remember
  the operator's choices. Modes are always in each row; no mode dropdown is needed. The filters only
  control which bands are displayed, never what is booked. Clear hidden, unsaved band choices so
  they cannot book invisibly. Keep hidden bookings in the row's saved summary and in conflict
  checks. If no groups are selected, prompt the operator to show a group.
- Disable bands and modes reserved by another operator in the same slot. Reuse the accessible
  tooltips above, e.g. “W0AAA has 20 m reserved.” This includes bookings from admin overrides and
  bookings on hidden bands. A filter must not affect authoritative availability.

### Component boundary

Keep the table, row data source, and shared time columns in `ScheduleComponent`. Select the
reservation column set there, and delegate its rendering and interactions to policy-specific
components: reuse the existing schedule cells for `band-mode-pair`, and use dedicated mode and band
picker cells for `unique-band-and-mode`. The two picker cells share one selection and save state per
row so either cell can trigger the same atomic edit. Register the columns with the one shared
Material table rather than rendering a separate table per policy.

### Selection and feedback

- **Single-shift:** Use one radio selection per group. With only one choice, show **Not saved —
  choose a band** or **Not saved — choose a mode**. A complete valid pair saves automatically.
  Changing to a different available band or mode replaces the old booking atomically. Activating a
  checked radio again (including by keyboard) clears that choice. If the pair is booked, it cancels
  the booking and leaves the other choice as an unsaved draft. An invalid pair such as 30 m phone
  never replaces an existing booking.
- **Multi-shift:** Use checkboxes in both groups. Checking a band or mode saves each new valid
  pairing of that choice with the selected, visible options on the opposite axis. Skip existing
  bookings and invalid pairs such as 30 m phone, and explain invalid selections. Initialize checked
  values from the operator's existing bookings without creating any additional pairs. Unchecking a
  band or mode immediately cancels all of the operator's bookings in that row using it, including
  bookings on hidden bands when unchecking a mode. It leaves unrelated bookings intact. In
  particular, do not recompute the entire cross-product on uncheck: that could create unintended
  bookings in a row whose saved pairs are sparse.
- Show a distinct **Saving…**, **Moving…**, or **Canceling…** state while the row edit is in flight.
  Only show **Saved** after acknowledgement, with the actual saved pairs. Keep any unsaved draft
  distinct from existing bookings. On conflict or stale state, show the reason and restore the
  confirmed selection, leaving existing bookings intact. Make status announcements and unavailable
  reasons usable with keyboard, screen reader, and touch.

### Admin assignment and cancellation

- In the `unique-band-and-mode` table, put an admin-only callsign dropdown beside each mode and band
  control. Never require a Firebase UID in the UI. The dropdown remains available even when the
  adjacent self-service control is blocked by a reservation. The `band-mode-pair` admin controls
  stay unchanged.
- Split each menu into **Current reservations — cancel** and **Assignment candidates**. List the
  callsigns with bookings that use that mode or band in the row under current reservations, even if
  they are no longer approved. Use the existing approved-operator list for assignment candidates.
  When a callsign qualifies for both sections, label the actions distinctly, for example **Cancel
  W0AAA — 20 m Phone, 40 m Phone** and **Assign W0AAA**.
- Selecting a current reservation callsign immediately clears that operator's matching bookings in
  the slot for that mode or band; no second dropdown selection is needed. Under **Phone**, clearing
  W0AAA cancels their phone bookings across bands (including hidden bands), but not their CW
  bookings or anyone else's phone bookings. Under **20 m**, it cancels only their 20 m bookings.
  This is a separate admin clear action, never an assignment draft. Clear any pending assignment
  draft for the row so it cannot accidentally complete after a cancellation.
- For a clear, show **Canceling…** with the callsign and affected pairs, then **Canceled** only
  after acknowledgement. Apply authorization, reservation version checks, and auditing to all
  affected bookings in a single transaction. If any target changed, clear none and show why.
- Keep an admin assignment draft per row, independent of the admin's self-service selections. The
  admin chooses one mode and one band in either order. The first selection does not write: for
  example, show **Not assigned — W0CCC: Phone. Choose W0CCC on a band.** If the callsigns differ,
  show both and prompt the admin to choose the same callsign. A draft can be cleared, and hiding its
  selected band clears the draft without changing a booking.
- When both dropdowns select the same operator, dispatch one explicit admin assignment for that
  exact pair, not a series of writes or a self-service move. It may override a band or mode conflict
  or replace an existing booking on that pair, but does not touch any other bookings. Use the
  existing server-side authorization, expected version check, and audit trail.
- During the request, show **Assigning…** or **Replacing…** with the callsign and pair. Disable
  further edits in that row until it settles. Only report **Assigned: 20 m Phone to W0CCC** after
  acknowledgement, including the replaced callsign when applicable. If the booking changed or the
  write failed, report **Not assigned** with a reason; do not overwrite a newer booking. Keep each
  dropdown named for its choice and slot, and announce the status accessibly.

### Atomic row edits

Use one authenticated Firestore transaction for an edit that adds or removes multiple pairs. In
particular, do not move a single-shift booking by calling cancel and reserve separately. Check the
expected reservation versions, current eligibility, and the proposed result against the live slot
state, excluding only the operator's reservations being removed by that same edit. If any change
fails validation, write nothing. Otherwise update the affected shift documents and matching slot
entries together. Keep the existing event scope, stale-write protection, and conflict rules. A
failed destination claim must never release the original booking.

## Acceptance checks

- Emulator tests: competing self-service requests from different operators for the same band or the
  same mode admit only one winner. A multi-shift operator can reuse their own band or mode, but not
  when any matching reservation is held by another operator; a single-shift operator cannot add
  another booking. Verify the three-operator cap without overrides, more than three bookings through
  reuse, and independence across events and slots.
- Verify exact UTC slot boundaries, event bounds, the inclusive stored event end, partial and
  last-booking release, stale writes, and atomicity. Verify an event admin can assign or replace a
  booking despite conflicts, lack of event approval, or self-service timing restrictions; the
  override must be recorded and block conflicting self-service bookings by other operators.
  Unauthorized callers, unapproved self-service callers, and direct client writes (including admin
  writes on enabled events) must be rejected.
- UI tests: assert the single-shift, Ben/Alice band conflict, mode conflict, and missing-callsign
  examples. Verify blocked cells are not represented as booked and that reasons are available by
  pointer and keyboard. Conflicts show across hidden bands and modes, update live, and remain until
  the relevant competing reservations are cleared. An admin can still assign from the override UI. A
  self-service race lost to another browser shows the corresponding reason. Verify agenda, calendar,
  and default-policy behavior are unchanged, and shift initialization cannot clear an opted-in
  booking.

- Table extension tests: verify both policies use the same table and preserve the UTC, local time,
  and day/night columns while displaying only their own reservation columns and controls. Verify
  remembered filters, no writes from hiding bands, and disabled choices based on hidden bookings.
  Verify one-axis drafts, deselection by mouse and keyboard, automatic saves, atomic single-shift
  moves and failed-move recovery, and multi-shift cancellation of matching visible and hidden
  bookings without changing unrelated bookings or adding new ones. Confirm the existing
  `band-mode-pair` workflows still work. For admin assignment, verify that non-admins do not see the
  dropdowns, either selection order works, incomplete or mismatched callsigns cause no write, and a
  matching pair replaces only the exact booking. Verify that one selection in the cancellation
  section clears only the selected operator’s matching bookings, including hidden bands, and that
  stale assignments and clears fail safely.

## Rollout decision

- Which future event should pilot the policy, and is pre-booking opt-in sufficient for the first
  release?
