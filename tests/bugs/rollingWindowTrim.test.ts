import { describe, expect, it } from 'vitest';
import { calculateMonthly } from '@/lib/calc';
import { generateMonths } from '@/lib/hooks/useMonthSelection';
import { trimRollingHistory, type RollingWindowPlan } from '@/lib/rollingWindow';

const startDate = new Date(2026, 0, 31);

function makePlan(savingsStartIndex: number): RollingWindowPlan {
  const data = Array.from({ length: 10 }, (_, i) => ({
    inc: 1000 + i,
    prev: i === 0 ? 300 : i === 2 ? 750 : null,
    prevManual: i === 2,
    save: 250,
    defSave: 250,
    extraInc: 0,
    grocBonus: 0,
    entBonus: 0,
    rolloverProcessed: true,
    salarySavingsDraw: i === 1 ? 30 : 0,
    monthLocked: i === 1,
  }));
  return {
    data,
    fixed: [{
      id: 1,
      name: 'Bill',
      amts: Array.from({ length: 10 }, (_, i) => i * 10),
      spent: Array.from({ length: 10 }, (_, i) => i % 2 === 0),
      recurrence: { startMonth: 2026 * 12, interval: 2, endMonth: null, amount: 100 },
    }],
    varExp: {
      grocBudg: Array(10).fill(100),
      grocSpent: Array(10).fill(100),
      entBudg: Array(10).fill(100),
      entSpent: Array(10).fill(100),
    },
    transactions: {
      groc: Array.from({ length: 10 }, (_, i) => [{ amt: i, ts: `g${i}` }]),
      ent: Array.from({ length: 10 }, (_, i) => [{ amt: i, ts: `e${i}` }]),
      extra: Array.from({ length: 10 }, (_, i) => [{ groc: i, ent: 0, save: 0, ts: `x${i}` }]),
    },
    savingsStartIndex,
    windowStartOffset: 4,
  };
}

describe('trimming rolling plan history', () => {
  it.each([0, 5, 9])('preserves savings and retained entries across cutover %i', savingsStartIndex => {
    const plan = makePlan(savingsStartIndex);
    const original = JSON.stringify(plan);
    const months = generateMonths(plan.data.length, startDate);
    const before = calculateMonthly({
      ...plan, months, includePreviousSavingsFrom: savingsStartIndex,
    }).items;
    const result = trimRollingHistory(plan, 8);
    expect(result.status).toBe('trimmed');
    if (result.status !== 'trimmed') throw new Error('Expected trimmed plan');

    expect(result.droppedCount).toBe(3);
    expect(result.appendCount).toBe(59);
    expect(result.activeIndex).toBe(5);
    expect(result.plan.windowStartOffset).toBe(7);
    expect(result.plan.savingsStartIndex).toBe(Math.max(0, savingsStartIndex - 3));
    expect(result.plan.transactions.groc[0]).toEqual(plan.transactions.groc[3]);
    expect(result.plan.transactions.ent[0]).toEqual(plan.transactions.ent[3]);
    expect(result.plan.transactions.extra[0]).toEqual(plan.transactions.extra[3]);
    expect(result.plan.fixed[0].amts).toEqual(plan.fixed[0].amts.slice(3));
    expect(result.plan.fixed[0].spent).toEqual(plan.fixed[0].spent.slice(3));
    expect(result.plan.fixed[0].recurrence).toEqual(plan.fixed[0].recurrence);

    const after = calculateMonthly({
      ...result.plan, months: months.slice(3),
      includePreviousSavingsFrom: result.plan.savingsStartIndex,
    }).items;
    const values = (items: typeof before) => items.map(({ prev, actSave, totSave, bal }) => ({ prev, actSave, totSave, bal }));
    expect(values(after)).toEqual(values(before.slice(3)));
    expect(JSON.stringify(plan)).toBe(original);
  });

  it('does not trim if an old rollover needs the user’s review', () => {
    const plan = makePlan(0);
    plan.data[1].rolloverProcessed = false;
    plan.varExp.grocSpent[0] = 50;
    const original = JSON.stringify(plan);
    const result = trimRollingHistory(plan, 8);
    expect(result.status).toBe('rollover-review');
    if (result.status !== 'rollover-review') throw new Error('Expected rollover review');
    expect(result.rollovers).toEqual([{ sourceIndex: 0, destinationIndex: 1, grocRemaining: 50, entRemaining: 0 }]);
    expect(JSON.stringify(plan)).toBe(original);
  });

  it('refuses mismatched month arrays rather than dropping or inventing data', () => {
    const plan = makePlan(0);
    plan.fixed[0].spent.pop();
    expect(() => trimRollingHistory(plan, 8)).toThrow('month arrays');
  });

  it('refuses to trim if the preserved opening balance is not finite', () => {
    const plan = makePlan(0);
    plan.data[2].inc = Number.NaN;
    expect(() => trimRollingHistory(plan, 8)).toThrow('opening savings');
  });

  it('does not silently treat an invalid old fixed amount as zero', () => {
    const plan = makePlan(0);
    plan.fixed[0].amts[1] = Number.NaN;
    expect(() => trimRollingHistory(plan, 8)).toThrow('opening savings');
  });

  it('does not invent an opening balance when the first retained month is untracked', () => {
    const plan = makePlan(0);
    plan.data[3] = {
      inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, rolloverProcessed: true, monthLocked: true,
      entBudgLocked: true, untracked: true,
    };
    for (const key of ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'] as const) plan.varExp[key][3] = 0;
    plan.fixed[0].amts[3] = 0;
    plan.fixed[0].spent[3] = false;
    plan.transactions.groc[3] = [];
    plan.transactions.ent[3] = [];
    plan.transactions.extra[3] = [];
    plan.data[4].prevManual = true;
    plan.data[4].prev = 700;
    const result = trimRollingHistory(plan, 8);
    if (result.status !== 'trimmed') throw new Error('Expected trimmed plan');
    expect(result.plan.data[0]).toMatchObject({ untracked: true, prev: null });
    expect(result.plan.data[1]).toMatchObject({ prevManual: true, prev: 700 });
  });
});
