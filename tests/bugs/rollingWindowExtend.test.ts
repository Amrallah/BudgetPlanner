import { describe, expect, it } from 'vitest';
import { computePlannedSavings } from '@/lib/budgetBalance';
import { extendRollingFuture, type RollingWindowPlan } from '@/lib/rollingWindow';

const startDate = new Date(2026, 0, 31);
const startMonth = 2026 * 12;

function makePlan(): RollingWindowPlan {
  const month = () => ({
    inc: 1000,
    baseSalary: 1000,
    prev: null,
    prevManual: false,
    save: 500,
    defSave: 500,
    extraInc: 0,
    grocBonus: 0,
    entBonus: 0,
    rolloverProcessed: false,
  });
  return {
    data: [month(), { ...month(), grocBonus: 20, grocExtra: 10, entExtra: 20 }],
    fixed: [{
      id: 1,
      name: 'Recurring bill',
      amts: [0, 0],
      spent: [false, false],
      recurrence: { startMonth: startMonth + 6, interval: 2, endMonth: startMonth + 10, amount: 100 },
    }],
    varExp: {
      grocBudg: [300, 270], grocSpent: [0, 0],
      entBudg: [200, 180], entSpent: [0, 0],
    },
    transactions: { groc: [[], []], ent: [[], []], extra: [[], []] },
    savingsStartIndex: 0,
    windowStartOffset: 4,
  };
}

describe('extending the rolling plan', () => {
  it('creates 60 future months, keeps budget totals and applies finite recurrence', () => {
    const plan = makePlan();
    const original = JSON.stringify(plan);
    const result = extendRollingFuture(plan, 1, startDate);
    expect(result.status).toBe('extended');
    if (result.status !== 'extended') throw new Error('Expected extension');

    expect(result.plan.data).toHaveLength(62);
    expect(result.plan.fixed[0].amts.slice(2, 8)).toEqual([100, 0, 100, 0, 100, 0]);
    expect(result.plan.fixed[0].amts.slice(7).every(amount => amount === 0)).toBe(true);
    expect(result.plan.fixed[0].spent.slice(2).every(paid => !paid)).toBe(true);
    expect(result.plan.varExp.grocBudg.slice(2).every(amount => amount === 300)).toBe(true);
    expect(result.plan.varExp.entBudg.slice(2).every(amount => amount === 200)).toBe(true);
    expect(result.plan.data[2]).toMatchObject({
      inc: 1000, baseSalary: 1000, prev: null, prevManual: false,
      extraInc: 0, grocBonus: 0, entBonus: 0, grocExtra: 0, entExtra: 0,
      rolloverProcessed: false,
    });
    expect(result.plan.data[2].save).toBe(computePlannedSavings(2, result.plan.data, result.plan.varExp, result.plan.fixed, 0));
    expect(result.plan.data[3].save - result.plan.data[2].save).toBe(500);
    expect(result.plan.transactions.groc[2]).toEqual([]);
    expect(result.plan.transactions.ent[2]).toEqual([]);
    expect(result.plan.transactions.extra[2]).toEqual([]);
    expect(JSON.stringify(plan)).toBe(original);
  });

  it('requires review rather than guessing an existing expense schedule', () => {
    const plan = makePlan();
    delete plan.fixed[0].recurrence;
    const result = extendRollingFuture(plan, 1, startDate);
    expect(result).toEqual({ status: 'recurrence-review', expenseIndices: [0] });
  });

  it('does not project future budgets from an untracked final period', () => {
    const plan = makePlan();
    plan.data[1].untracked = true;
    expect(() => extendRollingFuture(plan, 1, startDate)).toThrow(/untracked/i);
  });

  it('requires budget review without returning partial changes when savings cannot cover a month', () => {
    const plan = makePlan();
    plan.data.forEach(month => { month.inc = 100; });
    const original = JSON.stringify(plan);
    const result = extendRollingFuture(plan, 1, startDate);
    expect(result.status).toBe('budget-review');
    if (result.status !== 'budget-review') throw new Error('Expected budget review');
    expect(result.monthIndex).toBe(2);
    expect(result.shortfall).toBeGreaterThan(0);
    expect(JSON.stringify(plan)).toBe(original);
  });

  it('applies a reviewed adjustment only from the first shortfall onward', () => {
    const plan = makePlan();
    plan.data.forEach(month => { month.inc = 100; });
    const before = structuredClone(plan);
    const result = extendRollingFuture(plan, 1, startDate, [
      { monthOffset: 6, income: 1500, groceries: 250, entertainment: 150 },
    ]);
    expect(result.status).toBe('extended');
    if (result.status !== 'extended') throw new Error('Expected extension');
    expect(result.plan.data.slice(0, 2)).toEqual(before.data);
    expect(result.plan.varExp.grocBudg.slice(0, 2)).toEqual(before.varExp.grocBudg);
    expect(result.plan.data.slice(2).every(month => month.inc === 1500 && month.baseSalary === 1500)).toBe(true);
    expect(result.plan.varExp.grocBudg.slice(2).every(amount => amount === 250)).toBe(true);
    expect(result.plan.varExp.entBudg.slice(2).every(amount => amount === 150)).toBe(true);
    expect(plan).toEqual(before);
  });

  it('rejects adjustments that are invalid or do not address a shortfall', () => {
    const plan = makePlan();
    expect(() => extendRollingFuture(plan, 1, startDate, [
      { monthOffset: 6, income: 1000, groceries: 250, entertainment: 150 },
    ])).toThrow(/shortfall/i);
    expect(() => extendRollingFuture(plan, 1, startDate, [
      { monthOffset: 6, income: Number.NaN, groceries: 250, entertainment: 150 },
    ])).toThrow(/adjustment/i);
  });

  it('can review a later shortfall without changing the earlier adjustment', () => {
    const plan = makePlan();
    plan.data.forEach(month => { month.inc = 100; });
    plan.fixed[0].recurrence = { startMonth: startMonth + 8, interval: 2, endMonth: startMonth + 8, amount: 3000 };
    const first = { monthOffset: 6, income: 1500, groceries: 250, entertainment: 150 };
    const pending = extendRollingFuture(plan, 1, startDate, [first]);
    expect(pending.status).toBe('budget-review');
    if (pending.status !== 'budget-review') throw new Error('Expected later shortfall');
    expect(pending.monthOffset).toBeGreaterThan(first.monthOffset);
    const second = { monthOffset: pending.monthOffset, income: 4000, groceries: 250, entertainment: 150 };
    const result = extendRollingFuture(plan, 1, startDate, [first, second]);
    expect(result.status).toBe('extended');
    if (result.status !== 'extended') throw new Error('Expected extension');
    expect(result.plan.data[2].inc).toBe(1500);
    expect(result.plan.data[pending.monthIndex].inc).toBe(4000);
  });

  it('does not append when 60 future months are already available', () => {
    const plan = makePlan();
    const first = extendRollingFuture(plan, 1, startDate);
    if (first.status !== 'extended') throw new Error('Expected extension');
    const second = extendRollingFuture(first.plan, 1, startDate);
    expect(second.status).toBe('extended');
    if (second.status !== 'extended') throw new Error('Expected extension');
    expect(second.plan.data).toHaveLength(62);
  });
});
