import { describe, expect, it } from 'vitest';
import { createExpenseRecurrence } from '@/lib/newExpenseAmts';
import { applySaveChanges } from '@/lib/saveChanges';
import { validateFixedExpense } from '@/lib/validators';
import type { DataItem, FixedExpense } from '@/lib/types';

const startDate = new Date(2026, 10, 25);
const startMonth = 2026 * 12 + 10;

const makeExpense = (): FixedExpense => ({
  id: 1,
  name: 'Quarterly',
  amts: [100, 0, 0, 100, 0, 0, 100, 0],
  spent: Array(8).fill(false),
  recurrence: {
    startMonth,
    interval: 3,
    endMonth: startMonth + 6,
    amount: 100,
  },
});

const data: DataItem[] = Array.from({ length: 8 }, () => ({
  inc: 1000,
  prev: null,
  prevManual: false,
  save: 500,
  defSave: 500,
  extraInc: 0,
  grocBonus: 0,
  entBonus: 0,
  rolloverProcessed: false,
}));

describe('fixed expense recurrence', () => {
  it('records a finite schedule across years and beyond the current plan', () => {
    expect(createExpenseRecurrence({ startDate, type: '3', amt: 100, duration: 30 })).toEqual({
      startMonth,
      interval: 3,
      endMonth: startMonth + 87,
      amount: 100,
    });
  });

  it('distinguishes one-time and open-ended monthly expenses', () => {
    expect(createExpenseRecurrence({ startDate, type: 'once', amt: 20 })).toEqual({
      startMonth, interval: 1, endMonth: startMonth, amount: 20,
    });
    expect(createExpenseRecurrence({ startDate, type: 'monthly', amt: 20 })).toEqual({
      startMonth, interval: 1, endMonth: null, amount: 20,
    });
  });

  it('preserves valid metadata during validation without requiring it for old plans', () => {
    const expense = { ...makeExpense(), amts: Array(60).fill(100), spent: Array(60).fill(false) };
    const validated = validateFixedExpense(expense, 0);
    expect(validated.valid).toBe(true);
    expect(validated.value.recurrence).toEqual(expense.recurrence);

    const { recurrence: _, ...legacy } = expense;
    expect(validateFixedExpense(legacy, 0).valid).toBe(true);
    expect(validateFixedExpense(legacy, 0).value.recurrence).toBeUndefined();
  });

  it('reports invalid recurrence instead of using it', () => {
    const expense = { ...makeExpense(), amts: Array(60).fill(100), spent: Array(60).fill(false), recurrence: { interval: 0 } };
    const result = validateFixedExpense(expense, 0);
    expect(result.valid).toBe(false);
    expect(result.errors.some(error => error.includes('recurrence'))).toBe(true);
    expect(result.value.recurrence).toBeUndefined();
  });

  it('updates the future amount but retains the interval and end date', () => {
    const result = applySaveChanges({
      fixed: [makeExpense()],
      data,
      pendingChanges: [{ type: 'amount', scope: 'future', idx: 0, monthIdx: 0, newAmt: 120, split: { save: -20, groc: 0, ent: 0 } }],
      applySavingsForward: null,
      planStartDate: startDate,
    });
    expect(result.fixed[0].recurrence).toEqual({ startMonth, interval: 3, endMonth: startMonth + 6, amount: 120 });
  });

  it('leaves the future rule alone when changing one month', () => {
    const result = applySaveChanges({
      fixed: [makeExpense()],
      data,
      pendingChanges: [{ type: 'amount', scope: 'month', idx: 0, monthIdx: 0, newAmt: 120, split: { save: -20, groc: 0, ent: 0 } }],
      applySavingsForward: null,
      planStartDate: startDate,
    });
    expect(result.fixed[0].recurrence).toEqual(makeExpense().recurrence);
  });

  it('ends a schedule when future payments are deleted', () => {
    const result = applySaveChanges({
      fixed: [makeExpense()],
      data,
      pendingChanges: [{ type: 'delete', scope: 'future', idx: 0, monthIdx: 3, split: { save: 100, groc: 0, ent: 0 } }],
      applySavingsForward: null,
      planStartDate: startDate,
    });
    expect(result.fixed[0].recurrence).toEqual({ startMonth, interval: 3, endMonth: startMonth + 2, amount: 100 });
  });

  it('ends the schedule in the correct calendar month after history was trimmed', () => {
    const expense = makeExpense();
    if (!expense.recurrence) throw new Error('Missing recurrence');
    expense.recurrence.endMonth = null;
    const result = applySaveChanges({
      fixed: [expense],
      data,
      pendingChanges: [{ type: 'delete', scope: 'future', idx: 0, monthIdx: 3, split: { save: 100, groc: 0, ent: 0 } }],
      applySavingsForward: null,
      planStartDate: startDate,
      windowStartOffset: 4,
    });
    expect(result.fixed[0].recurrence?.endMonth).toBe(startMonth + 6);
  });
});
