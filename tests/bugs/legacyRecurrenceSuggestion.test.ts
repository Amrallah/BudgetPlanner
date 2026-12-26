import { describe, expect, it } from 'vitest';
import { suggestExpenseRecurrence } from '@/lib/newExpenseAmts';

const startDate = new Date(2026, 10, 25);
const startMonth = 2026 * 12 + 10;

describe('legacy fixed-expense recurrence suggestions', () => {
  it('suggests a repeating interval and flags changing amounts for review', () => {
    expect(suggestExpenseRecurrence([100, 0, 0, 120, 0, 0, 130, 0], startDate)).toEqual({
      recurrence: { startMonth, interval: 3, endMonth: null, amount: 130 },
      amountsDiffer: true,
    });
  });

  it('suggests a finite end when a later expected payment is absent', () => {
    expect(suggestExpenseRecurrence([0, 50, 0, 50, 0, 0, 0], startDate)).toEqual({
      recurrence: { startMonth: startMonth + 1, interval: 2, endMonth: startMonth + 3, amount: 50 },
      amountsDiffer: false,
    });
  });

  it('does not infer a repeating rule from a single payment', () => {
    expect(suggestExpenseRecurrence([0, 100, 0], startDate)).toEqual({
      recurrence: { startMonth: startMonth + 1, interval: 1, endMonth: startMonth + 1, amount: 100 },
      amountsDiffer: false,
    });
  });

  it('requires an explicit choice when amounts are absent or timing is irregular', () => {
    expect(suggestExpenseRecurrence([0, 0, 0], startDate)).toBeNull();
    expect(suggestExpenseRecurrence([100, 0, 100, 100, 0], startDate)).toBeNull();
    expect(suggestExpenseRecurrence([100, 0, 0, 0, 100], startDate)).toBeNull();
  });

  it('rejects invalid recorded amounts rather than making a misleading suggestion', () => {
    expect(() => suggestExpenseRecurrence([100, Number.NaN], startDate)).toThrow('Invalid expense amount');
    expect(() => suggestExpenseRecurrence([100, -1], startDate)).toThrow('Invalid expense amount');
  });
});
