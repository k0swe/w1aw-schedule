import {
  BANDS,
  MODES,
  ReservationRequest,
  Shift,
  formatReservationConflict,
  reservationConflict,
  shiftId,
} from 'w1aw-schedule-shared';

export type PickerAxis = 'band' | 'mode';
export type PickerChoice = { axis: PickerAxis; value: string };
export type PickerChange = Omit<ReservationRequest, 'eventId'>;

export interface PickerSelection {
  readonly bands: readonly string[];
  readonly modes: readonly string[];
}

export interface PickerContext {
  /** All shifts in the row, including those outside the visible band filter. */
  shifts: readonly Shift[] | undefined;
  visibleBands: readonly string[];
}

export interface SelfServicePickerContext extends PickerContext {
  uid: string | null | undefined;
  multiShift: boolean;
  draft?: PickerSelection;
  /** Optional eligibility/timing reasons from the containing schedule. */
  reserveUnavailableReason?: string;
  cancelUnavailableReason?: string;
}

export interface PickerPlan<Selection = PickerSelection> {
  nextSelection: Selection;
  /** Submit together in one request. A nonempty reason can explain a skipped invalid pair. */
  changes: PickerChange[];
  reason?: string;
}

export interface AdminSelection {
  readonly band?: { value: string; uid: string; callsign: string };
  readonly mode?: { value: string; uid: string; callsign: string };
}

export interface AdminCancelTarget {
  uid: string;
  callsign: string;
  shifts: Shift[];
}

const UNKNOWN = 'Shift availability is not yet known.';
const UNAVAILABLE = 'This shift is not available.';
const INVALID_PAIR = 'Phone is not available on 30 m.';

function ownShifts({ shifts, uid }: SelfServicePickerContext): Shift[] {
  return uid ? (shifts?.filter((shift) => shift.reservedBy === uid) ?? []) : [];
}

function axisKey(axis: PickerAxis): keyof PickerSelection {
  return axis === 'band' ? 'bands' : 'modes';
}

function occupied(shifts: readonly Shift[]) {
  return shifts.flatMap(({ band, mode, reservedBy, reservedDetails }) =>
    reservedBy
      ? [{ band, mode, reservedBy, callsign: reservedDetails?.callsign }]
      : [],
  );
}

function changeFor(
  shift: Shift,
  action: PickerChange['action'],
  targetUid?: string,
): PickerChange {
  return {
    shiftId: shiftId(shift),
    expectedVersion: shift.reservationVersion ?? null,
    action,
    ...(targetUid === undefined ? {} : { targetUid }),
  };
}

function unchanged<T>(nextSelection: T, reason?: string): PickerPlan<T> {
  return { nextSelection, changes: [], ...(reason ? { reason } : {}) };
}

/** Initialize from actual bookings only; deriving checked axes never creates changes. */
export function confirmedPickerSelection(
  context: SelfServicePickerContext,
): PickerSelection {
  const own = ownShifts(context);
  const shown = context.multiShift ? own : own.slice(0, 1);
  return {
    bands: [...new Set(shown.map((shift) => shift.band))],
    modes: [...new Set(shown.map((shift) => shift.mode))],
  };
}

/** Filtering affects only unbooked selections, not occupancy or confirmed bookings. */
export function pickerSelection(
  context: SelfServicePickerContext,
): PickerSelection {
  if (!context.draft) return confirmedPickerSelection(context);
  const own = ownShifts(context);
  return {
    bands: context.draft.bands.filter(
      (band) =>
        context.visibleBands.includes(band) ||
        own.some((shift) => shift.band === band),
    ),
    modes: context.draft.modes,
  };
}

function choiceProblem(
  { shifts, visibleBands }: PickerContext,
  { axis, value }: PickerChoice,
) {
  if (!(axis === 'band' ? BANDS : MODES).includes(value)) return UNAVAILABLE;
  if (axis === 'band' && !visibleBands.includes(value))
    return 'Show this band before selecting it.';
  if (!shifts) return UNKNOWN;
  return shifts.some((shift) => shift[axis] === value)
    ? undefined
    : UNAVAILABLE;
}

function selectedBookingsToCancel(
  context: SelfServicePickerContext,
  selection: PickerSelection,
  { axis, value }: PickerChoice,
): Shift[] {
  // In single-shift mode an override may have left other bookings in this row.
  // Cancel the exact selected pair, not every booking that shares the axis.
  return ownShifts(context).filter(
    (shift) =>
      shift[axis] === value &&
      (context.multiShift ||
        (selection.bands.includes(shift.band) &&
          selection.modes.includes(shift.mode))),
  );
}

/** Axis-level reason for the choice's activation. An owned, checked axis can still be canceled. */
export function pickerChoiceUnavailableReason(
  context: SelfServicePickerContext,
  choice: PickerChoice,
): string | undefined {
  const { axis, value } = choice;
  const selection = pickerSelection(context);
  const checked = selection[axisKey(axis)].includes(value);
  const problem = choiceProblem(context, choice);
  if (problem) return problem;
  if (!context.uid) return 'Sign in to reserve a shift.';
  if (checked) {
    return selectedBookingsToCancel(context, selection, choice).length
      ? context.cancelUnavailableReason
      : undefined;
  }
  if (context.reserveUnavailableReason) return context.reserveUnavailableReason;
  const booking = occupied(context.shifts!).find(
    (shift) => shift[axis] === value && shift.reservedBy !== context.uid,
  );
  return booking && formatReservationConflict({ kind: axis, booking });
}

function invalidPair(band: string, mode: string): boolean {
  return band === '30' && mode === 'phone';
}

function reserveProblem(
  shift: Shift,
  uid: string,
  multiShift: boolean,
  others: readonly Shift[],
): string | undefined {
  if (shift.reservedBy && shift.reservedBy !== uid) {
    return `${shift.reservedDetails?.callsign || 'Another operator'} has this shift reserved.`;
  }
  const conflict = reservationConflict(
    shift,
    uid,
    multiShift,
    occupied(others),
  );
  return conflict && formatReservationConflict(conflict);
}

/** Plan the single edit initiated by activating a radio or toggling a checkbox. */
export function planPickerToggle(
  context: SelfServicePickerContext,
  choice: PickerChoice,
): PickerPlan {
  const selection = pickerSelection(context);
  const { shifts, uid, multiShift, visibleBands } = context;
  const { axis, value } = choice;
  const key = axisKey(axis);
  const checked = selection[key].includes(value);
  const own = ownShifts(context);
  const problem = choiceProblem(context, choice);
  if (problem || !shifts || !uid) {
    return unchanged(selection, problem ?? 'Sign in to reserve a shift.');
  }

  if (checked) {
    const removed = selectedBookingsToCancel(context, selection, choice);
    if (removed.length && context.cancelUnavailableReason) {
      return unchanged(selection, context.cancelUnavailableReason);
    }
    return {
      nextSelection: {
        ...selection,
        [key]: selection[key].filter((v) => v !== value),
      },
      changes: removed.map((shift) => changeFor(shift, 'cancel')),
    };
  }

  if (context.reserveUnavailableReason)
    return unchanged(selection, context.reserveUnavailableReason);
  const nextSelection: PickerSelection = {
    ...selection,
    bands: multiShift
      ? selection.bands
      : selection.bands.filter((band) => visibleBands.includes(band)),
    [key]: multiShift ? [...selection[key], value] : [value],
  };
  // Only form pairs involving the newly activated choice, not a row-wide cross-product.
  const pairs =
    axis === 'band'
      ? nextSelection.modes.map((mode) => ({ band: value, mode }))
      : nextSelection.bands
          .filter((band) => visibleBands.includes(band))
          .map((band) => ({ band, mode: value }));
  const unavailable = pickerChoiceUnavailableReason(context, choice);
  if (unavailable && !pairs.length) return unchanged(selection, unavailable);

  // Supply the confirmed source to a single-shift move even after a one-axis draft
  // (e.g. the source band was hidden). An existing destination is never a move.
  const source = multiShift
    ? undefined
    : (own.find(
        (shift) =>
          selection.bands.includes(shift.band) &&
          selection.modes.includes(shift.mode),
      ) ?? own[0]);
  const changes: PickerChange[] = [];
  let reason: string | undefined;
  for (const { band, mode } of pairs) {
    if (invalidPair(band, mode)) {
      if (!multiShift) return unchanged(selection, INVALID_PAIR);
      reason = INVALID_PAIR;
      continue;
    }
    const target = shifts.find(
      (shift) => shift.band === band && shift.mode === mode,
    );
    if (!target) return unchanged(selection, UNAVAILABLE);
    if (target.reservedBy === uid) continue;
    const blocked = reserveProblem(
      target,
      uid,
      multiShift,
      shifts.filter((shift) => shift !== source),
    );
    if (blocked) return unchanged(selection, blocked);
    if (source && context.cancelUnavailableReason) {
      return unchanged(selection, context.cancelUnavailableReason);
    }
    if (source) changes.push(changeFor(source, 'cancel'));
    changes.push(changeFor(target, 'reserve'));
  }
  if (unavailable) return unchanged(selection, unavailable);
  return { nextSelection, changes, ...(reason ? { reason } : {}) };
}

/** Current reservations for an axis, independent of approval status and band visibility. */
export function adminCancelTargets(
  shifts: readonly Shift[] | undefined,
  { axis, value }: PickerChoice,
): AdminCancelTarget[] {
  const targets = new Map<string, AdminCancelTarget>();
  for (const shift of shifts ?? []) {
    if (shift[axis] !== value || !shift.reservedBy) continue;
    const callsign = shift.reservedDetails?.callsign;
    const target = targets.get(shift.reservedBy) ?? {
      uid: shift.reservedBy,
      callsign: callsign || 'Another operator',
      shifts: [],
    };
    if (callsign) target.callsign = callsign;
    target.shifts.push(shift);
    targets.set(target.uid, target);
  }
  return [...targets.values()].sort((a, b) =>
    a.callsign.localeCompare(b.callsign),
  );
}

/**
 * Clear the selected operator's matching bookings and discard the assignment draft.
 * Pass the displayed menu's snapshot (or just the selected target's shifts) so the
 * server compares the versions the admin saw rather than silently accepting a newer booking.
 */
export function planAdminClear(
  shifts: readonly Shift[] | undefined,
  choice: PickerChoice,
  targetUid: string,
): PickerPlan<AdminSelection> {
  if (!shifts) return unchanged({}, UNKNOWN);
  const match = adminCancelTargets(shifts, choice).find(
    (target) => target.uid === targetUid,
  );
  if (!match)
    return unchanged({}, 'This operator no longer has matching reservations.');
  return {
    nextSelection: {},
    changes: match.shifts.map((shift) => changeFor(shift, 'clear')),
  };
}

/** A hidden band invalidates the entire assignment draft. No booking is changed. */
export function visibleAdminSelection(
  selection: AdminSelection,
  visibleBands: readonly string[],
): AdminSelection {
  return selection.band && !visibleBands.includes(selection.band.value)
    ? {}
    : selection;
}

export function planAdminAssignment(
  context: PickerContext,
  draft: AdminSelection,
  choice: PickerChoice,
  operator: { uid: string; callsign: string },
): PickerPlan<AdminSelection> {
  const current = visibleAdminSelection(draft, context.visibleBands);
  const problem = choiceProblem(context, choice);
  if (problem) return unchanged(current, problem);
  const next = {
    ...current,
    [choice.axis]: { value: choice.value, ...operator },
  };
  const { band, mode } = next;
  if (!band || !mode) return unchanged(next);
  if (band.uid !== mode.uid) {
    return unchanged(
      next,
      'Choose the same callsign on both a band and a mode.',
    );
  }
  const target = context.shifts?.find(
    (shift) => shift.band === band.value && shift.mode === mode.value,
  );
  return target
    ? { nextSelection: {}, changes: [changeFor(target, 'assign', band.uid)] }
    : unchanged(next, UNAVAILABLE);
}
