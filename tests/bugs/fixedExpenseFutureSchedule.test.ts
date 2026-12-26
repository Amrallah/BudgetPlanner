import { describe, expect, it } from 'vitest';
import { applySaveChanges } from '@/lib/saveChanges';
import { applyPendingToFixed } from '@/lib/uiHelpers';
import type { Change, DataItem, FixedExpense } from '@/lib/types';

const makeMonth = (): DataItem => ({
  inc: 1000,
  prev: null,
  prevManual: false,
  save: 500,
  defSave: 500,
  extraInc: 0,
  grocBonus: 0,
  entBonus: 0,
  rolloverProcessed: false,
});

describe('changing a fixed expense for future months', () => {
  const fixed: FixedExpense[] = [{
    id: 1,
    name: 'Quarterly bill',
    amts: [100, 0, 0, 100, 0, 0, 100, 0, 0, 0],
    spent: Array(10).fill(false),
  }];
  const data = Array.from({ length: 10 }, makeMonth);
  const change: Change = {
    type: 'amount',
    scope: 'future',
    idx: 0,
    monthIdx: 0,
    oldAmt: 100,
    newAmt: 120,
    split: { save: -20, groc: 0, ent: 0 },
  };

  it('updates only existing payments, preserving gaps, the end, and budget allocation', () => {
    const saved = applySaveChanges({ fixed, data, pendingChanges: [change], applySavingsForward: null });
    expect(saved.fixed[0].amts).toEqual([120, 0, 0, 120, 0, 0, 120, 0, 0, 0]);
    expect(saved.data.map(month => month.save)).toEqual([480, 500, 500, 480, 500, 500, 480, 500, 500, 500]);
    expect(fixed[0].amts[0]).toBe(100);
  });

  it('shows the same payment schedule in the pending preview', () => {
    expect(applyPendingToFixed(fixed, [change])[0].amts)
      .toEqual([120, 0, 0, 120, 0, 0, 120, 0, 0, 0]);
  });

  it('does not create recurring payments when changing a one-time expense', () => {
    const oneTime = [{ ...fixed[0], amts: [100, 0, 0, 0] }];
    const result = applySaveChanges({
      fixed: oneTime,
      data: data.slice(0, 4),
      pendingChanges: [change],
      applySavingsForward: null,
    });
    expect(result.fixed[0].amts).toEqual([120, 0, 0, 0]);
  });

  it('can change the scheduled payments to zero without filling gaps', () => {
    const result = applySaveChanges({
      fixed,
      data,
      pendingChanges: [{ ...change, monthIdx: 3, newAmt: 0, split: { save: 100, groc: 0, ent: 0 } }],
      applySavingsForward: null,
    });
    expect(result.fixed[0].amts).toEqual([100, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(result.data.map(month => month.save)).toEqual([500, 500, 500, 600, 500, 500, 600, 500, 500, 500]);
  });
});
