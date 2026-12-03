import { describe, expect, it } from 'vitest';
import { Shift, shiftId } from 'w1aw-schedule-shared';

import {
  PickerChoice,
  SelfServicePickerContext,
  adminCancelTargets,
  confirmedPickerSelection,
  pickerChoiceUnavailableReason,
  pickerSelection,
  planAdminAssignment,
  planAdminClear,
  planPickerToggle,
  visibleAdminSelection,
} from './slot-picker-model';

const slot = Date.UTC(2027, 0, 2, 14);
const time = { toMillis: () => slot, toDate: () => new Date(slot) };
const bob = { uid: 'bob', callsign: 'W0BBB' };
const alice = { uid: 'alice', callsign: 'W0AAA' };
const band = (value: string): PickerChoice => ({ axis: 'band', value });
const mode = (value: string): PickerChoice => ({ axis: 'mode', value });

function shift(
  band: string,
  mode: string,
  operator?: typeof alice,
  version?: string,
): Shift {
  return {
    band,
    mode,
    time,
    reservedBy: operator?.uid ?? null,
    reservedDetails: operator ? { callsign: operator.callsign } : null,
    reservationVersion: version,
  };
}

function context(
  shifts: Shift[] | undefined,
  rest: Partial<SelfServicePickerContext> = {},
) {
  return {
    uid: bob.uid,
    shifts,
    visibleBands: ['40', '30', '20', '17', '15'],
    multiShift: false,
    ...rest,
  } satisfies SelfServicePickerContext;
}

describe('single-shift picker', () => {
  it('keeps an incomplete draft, then saves once when completing either axis', () => {
    const target = shift('20', 'phone');
    const row = context([target]);
    for (const [first, second] of [
      [band('20'), mode('phone')],
      [mode('phone'), band('20')],
    ]) {
      const draft = planPickerToggle(row, first);
      expect(draft.changes).toEqual([]);
      const plan = planPickerToggle(
        { ...row, draft: draft.nextSelection },
        second,
      );
      expect(plan).toEqual({
        nextSelection: { bands: ['20'], modes: ['phone'] },
        changes: [
          {
            shiftId: shiftId(target),
            action: 'reserve',
            expectedVersion: null,
          },
        ],
      });
    }
  });

  it('pairs a cancel and reserve in one move with previews of both versions', () => {
    const current = shift('40', 'phone', bob, 'old-reservation');
    const target = shift('20', 'phone', undefined, 'last-cleared');
    expect(planPickerToggle(context([current, target]), band('20'))).toEqual({
      nextSelection: { bands: ['20'], modes: ['phone'] },
      changes: [
        {
          shiftId: shiftId(current),
          action: 'cancel',
          expectedVersion: 'old-reservation',
        },
        {
          shiftId: shiftId(target),
          action: 'reserve',
          expectedVersion: 'last-cleared',
        },
      ],
    });
  });

  it('does not release the source for an invalid pair, exact conflict, or hidden-band conflict', () => {
    const current = shift('20', 'phone', bob);
    const original = { bands: ['20'], modes: ['phone'] };
    const bad = shift('30', 'phone');
    const booked = shift('17', 'phone', alice);
    const open = shift('17', 'phone');
    const hidden = shift('80', 'phone', alice);
    for (const [row, choice, reason] of [
      [context([current, bad]), band('30'), 'Phone is not available on 30 m.'],
      [
        context([current, booked]),
        band('17'),
        'W0AAA has this shift reserved.',
      ],
      [
        context([current, open, hidden]),
        band('17'),
        'W0AAA has phone reserved.',
      ],
    ] as const) {
      expect(planPickerToggle(row, choice)).toEqual({
        nextSelection: original,
        changes: [],
        reason,
      });
    }
  });

  it('allows canceling an owned axis after an override creates a conflict and leaves the other as draft', () => {
    const own = shift('40', 'phone', bob, 'v1');
    const conflict = shift('80', 'phone', alice);
    const row = context([own, conflict], {
      reserveUnavailableReason: 'You need approval for this event.',
    });
    expect(pickerChoiceUnavailableReason(row, mode('phone'))).toBeUndefined();
    expect(planPickerToggle(row, mode('phone'))).toEqual({
      nextSelection: { bands: ['40'], modes: [] },
      changes: [
        { shiftId: shiftId(own), action: 'cancel', expectedVersion: 'v1' },
      ],
    });
  });

  it('unchecks an unsaved radio without creating any change', () => {
    const row = context([shift('40', 'phone')], {
      draft: { bands: ['40'], modes: [] },
    });
    expect(planPickerToggle(row, band('40'))).toEqual({
      nextSelection: { bands: [], modes: [] },
      changes: [],
    });
  });

  it('never forms a hidden pair and retains the hidden booking until a visible move can complete', () => {
    const own = shift('80', 'phone', bob);
    const hidden = shift('80', 'cw');
    const visible = shift('40', 'cw');
    const row = context([own, hidden, visible]);
    const draft = planPickerToggle(row, mode('cw'));
    expect(draft).toEqual({
      nextSelection: { bands: [], modes: ['cw'] },
      changes: [],
    });
    expect(
      planPickerToggle({ ...row, draft: draft.nextSelection }, band('40'))
        .changes,
    ).toEqual([
      { shiftId: shiftId(own), action: 'cancel', expectedVersion: null },
      { shiftId: shiftId(visible), action: 'reserve', expectedVersion: null },
    ]);
  });

  it('does not overwrite additional bookings created by admin override', () => {
    const source = shift('20', 'phone', bob);
    const extra = shift('80', 'phone', bob);
    const candidate = shift('40', 'phone');
    const row = context([source, extra, candidate]);
    expect(planPickerToggle(row, band('40'))).toMatchObject({
      changes: [],
      reason: 'You have 80 m phone reserved.',
    });
    expect(
      planPickerToggle(row, mode('phone')).changes.map(
        (change) => change.shiftId,
      ),
    ).toEqual([shiftId(source)]);
  });
});

describe('multi-shift picker', () => {
  it('initializes sparse bookings without creating the unsaved cross-product', () => {
    const row = context([shift('20', 'phone', bob), shift('40', 'cw', bob)], {
      multiShift: true,
    });
    expect(confirmedPickerSelection(row)).toEqual({
      bands: ['20', '40'],
      modes: ['phone', 'cw'],
    });
  });

  it('only adds valid pairs incident to a newly checked choice, including reuse of one’s own axis', () => {
    const booked = shift('20', 'phone', bob);
    const booked2 = shift('40', 'cw', bob);
    const invalid = shift('30', 'phone');
    const valid = shift('30', 'cw');
    const sparse = shift('20', 'cw');
    const row = context([booked, booked2, invalid, valid, sparse], {
      multiShift: true,
    });
    expect(planPickerToggle(row, band('30'))).toEqual({
      nextSelection: { bands: ['20', '40', '30'], modes: ['phone', 'cw'] },
      changes: [
        { shiftId: shiftId(valid), action: 'reserve', expectedVersion: null },
      ],
      reason: 'Phone is not available on 30 m.',
    });
  });

  it('does not add an already-booked pair and batches new pairings in the same edit', () => {
    const own = shift('20', 'cw', bob);
    const target1 = shift('40', 'cw');
    const target2 = shift('30', 'cw');
    const row = context([own, target1, target2], {
      multiShift: true,
      draft: { bands: ['20', '40', '30'], modes: [] },
    });
    expect(planPickerToggle(row, mode('cw')).changes).toEqual([
      { shiftId: shiftId(target1), action: 'reserve', expectedVersion: null },
      { shiftId: shiftId(target2), action: 'reserve', expectedVersion: null },
    ]);
  });

  it('cancels all matching bookings on mode uncheck, including hidden bands, and never backfills sparse selections', () => {
    const clear1 = shift('20', 'phone', bob, 'v1');
    const clear2 = shift('80', 'phone', bob, 'v2');
    const keep = shift('40', 'cw', bob, 'v3');
    const other = shift('17', 'phone', alice, 'v4');
    const sparse = shift('20', 'cw');
    const row = context([clear1, clear2, keep, other, sparse], {
      multiShift: true,
    });
    expect(planPickerToggle(row, mode('phone'))).toEqual({
      nextSelection: { bands: ['20', '80', '40'], modes: ['cw'] },
      changes: [
        { shiftId: shiftId(clear1), action: 'cancel', expectedVersion: 'v1' },
        { shiftId: shiftId(clear2), action: 'cancel', expectedVersion: 'v2' },
      ],
    });
    expect(
      planPickerToggle(row, band('20')).changes.map((item) => item.shiftId),
    ).toEqual([shiftId(clear1)]);
  });

  it('drops hidden unsaved bands and never pairs hidden saved bands', () => {
    const visible = shift('20', 'phone', bob);
    const hidden = shift('80', 'phone', bob);
    const valid = shift('20', 'cw');
    const row = context(
      [visible, hidden, valid, shift('80', 'cw'), shift('160', 'cw')],
      {
        multiShift: true,
        draft: { bands: ['20', '80', '160'], modes: ['phone'] },
      },
    );
    expect(pickerSelection(row)).toEqual({
      bands: ['20', '80'],
      modes: ['phone'],
    });
    expect(planPickerToggle(row, mode('cw'))).toEqual({
      nextSelection: { bands: ['20', '80'], modes: ['phone', 'cw'] },
      changes: [
        { shiftId: shiftId(valid), action: 'reserve', expectedVersion: null },
      ],
    });
    expect(planPickerToggle(row, band('160')).changes).toEqual([]);
  });

  it('blocks Ben when Alice owns the destination band even though he owns its mode', () => {
    const row = context(
      [
        shift('40', 'digital', bob),
        shift('20', 'phone', alice),
        shift('20', 'digital'),
      ],
      {
        multiShift: true,
      },
    );
    expect(pickerChoiceUnavailableReason(row, band('20'))).toBe(
      'W0AAA has 20 m reserved.',
    );
    expect(planPickerToggle(row, band('20'))).toMatchObject({
      changes: [],
      reason: 'W0AAA has 20 m reserved.',
    });
  });

  it('disables competing modes even when their bookings are hidden and uses a safe callsign fallback', () => {
    const row = context(
      [
        { ...shift('80', 'digital', alice), reservedDetails: null },
        shift('20', 'digital'),
      ],
      { multiShift: true },
    );
    expect(pickerChoiceUnavailableReason(row, mode('digital'))).toBe(
      'Another operator has digital reserved.',
    );
    expect(planPickerToggle(row, mode('digital')).changes).toEqual([]);
  });

  it('does not submit even nonconflicting pairs if a valid pair in the edit is blocked', () => {
    const row = context(
      [shift('20', 'cw'), shift('40', 'cw'), shift('40', 'digital', alice)],
      { multiShift: true, draft: { bands: ['20', '40'], modes: [] } },
    );
    const plan = planPickerToggle(row, mode('cw'));
    expect(plan.nextSelection).toEqual(row.draft);
    expect(plan.changes).toEqual([]);
    expect(plan.reason).toBe('W0AAA has 40 m reserved.');
  });
});

describe('availability and admin picker', () => {
  it('distinguishes loading from unavailable and never opens an uninitialized pair', () => {
    expect(pickerChoiceUnavailableReason(context(undefined), mode('cw'))).toBe(
      'Shift availability is not yet known.',
    );
    expect(pickerChoiceUnavailableReason(context([]), mode('cw'))).toBe(
      'This shift is not available.',
    );
    expect(
      planPickerToggle(
        context([shift('20', 'phone'), shift('40', 'cw')], {
          draft: { bands: ['20'], modes: [] },
        }),
        mode('cw'),
      ),
    ).toMatchObject({ changes: [], reason: 'This shift is not available.' });
  });

  it('lists every current operator by callsign and clears only the selected operator’s matching pairs', () => {
    const phone20 = shift('20', 'phone', bob, 'v1');
    const phone80 = shift('80', 'phone', bob, 'v2');
    const cw20 = shift('20', 'cw', bob, 'v3');
    const otherPhone = shift('20', 'phone', alice, 'v4');
    const shifts = [phone20, phone80, cw20, { ...otherPhone, band: '40' }];
    expect(adminCancelTargets(shifts, mode('phone'))).toEqual([
      { uid: alice.uid, callsign: alice.callsign, shifts: [shifts[3]] },
      { uid: bob.uid, callsign: bob.callsign, shifts: [phone20, phone80] },
    ]);
    expect(planAdminClear(shifts, mode('phone'), bob.uid)).toEqual({
      nextSelection: {},
      changes: [
        { action: 'clear', shiftId: shiftId(phone20), expectedVersion: 'v1' },
        { action: 'clear', shiftId: shiftId(phone80), expectedVersion: 'v2' },
      ],
    });
    expect(
      planAdminClear(shifts, band('20'), bob.uid).changes.map(
        (item) => item.shiftId,
      ),
    ).toEqual([shiftId(phone20), shiftId(cw20)]);
    expect(planAdminClear(shifts, band('20'), alice.uid)).toMatchObject({
      nextSelection: {},
      changes: [],
    });
  });

  it('keeps mismatched assignments as drafts and replaces only the exact cell once both axes agree', () => {
    const current = shift('20', 'phone', alice, 'v1');
    const other = shift('80', 'phone', bob, 'v2');
    const row = context([current, other], {
      reserveUnavailableReason: 'This shift has ended.',
    });
    for (const [first, second] of [
      [mode('phone'), band('20')],
      [band('20'), mode('phone')],
    ]) {
      const draft = planAdminAssignment(row, {}, first, bob);
      expect(draft.changes).toEqual([]);
      const mismatch = planAdminAssignment(
        row,
        draft.nextSelection,
        second,
        alice,
      );
      expect(mismatch).toMatchObject({
        changes: [],
        reason: 'Choose the same callsign on both a band and a mode.',
      });
      expect(
        planAdminAssignment(row, mismatch.nextSelection, second, bob),
      ).toEqual({
        nextSelection: {},
        changes: [
          {
            action: 'assign',
            shiftId: shiftId(current),
            expectedVersion: 'v1',
            targetUid: bob.uid,
          },
        ],
      });
    }
  });

  it('discards an assignment draft when the band becomes hidden, with no mutation', () => {
    const row = context([shift('20', 'phone')]);
    const draft = planAdminAssignment(row, {}, band('20'), alice).nextSelection;
    expect(visibleAdminSelection(draft, ['40'])).toEqual({});
    expect(
      planAdminAssignment(
        { ...row, visibleBands: ['40'] },
        draft,
        mode('phone'),
        alice,
      ),
    ).toEqual({
      nextSelection: { mode: { value: 'phone', ...alice } },
      changes: [],
    });
  });
});
