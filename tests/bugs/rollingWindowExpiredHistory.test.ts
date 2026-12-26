import { describe, expect, it } from 'vitest';
import { calculateMonthly } from '@/lib/calc';
import { generateMonths } from '@/lib/hooks/useMonthSelection';
import { getExpiredHistorySlots, recoverExpiredRollingPlan, type RollingWindowPlan } from '@/lib/rollingWindow';

const anchor = new Date(2026, 0, 31);
const now = new Date(2027, 5, 30, 12);

function expiredPlan(): RollingWindowPlan {
  return {
    data: Array.from({ length: 4 }, (_, i) => ({
      inc: 1000, baseSalary: 1000, prev: i === 0 ? 100 : null, prevManual: i === 0,
      save: 500, defSave: 500, extraInc: 0, grocBonus: 0, entBonus: 0,
      rolloverProcessed: true, monthLocked: true,
    })),
    fixed: [{
      id: 1, name: 'Bill', amts: [10, 20, 30, 40], spent: [true, false, true, false],
      recurrence: { startMonth: 2026 * 12 + 17, interval: 2, endMonth: null, amount: 100 },
    }],
    varExp: {
      grocBudg: Array(4).fill(300), grocSpent: Array(4).fill(300),
      entBudg: Array(4).fill(200), entSpent: Array(4).fill(200),
    },
    transactions: {
      groc: Array.from({ length: 4 }, (_, i) => [{ amt: i, ts: '2026-01-01' }]),
      ent: Array.from({ length: 4 }, () => []),
      extra: Array.from({ length: 4 }, () => []),
    },
    savingsStartIndex: 0,
    windowStartOffset: 10,
  };
}

describe('expired rolling plan history', () => {
  it('retains saved periods and marks missing periods as untracked', () => {
    expect(getExpiredHistorySlots(10, 4, 17)).toEqual([
      { monthOffset: 12, status: 'saved', savedIndex: 2 },
      { monthOffset: 13, status: 'saved', savedIndex: 3 },
      { monthOffset: 14, status: 'untracked' },
      { monthOffset: 15, status: 'untracked' },
      { monthOffset: 16, status: 'untracked' },
    ]);
  });

  describe('expired rolling plan recovery projection', () => {
    it('keeps known history separate from untracked gaps and builds the current and future months', () => {
      const plan = expiredPlan();
      const before = structuredClone(plan);
      const result = recoverExpiredRollingPlan(plan, anchor, now, 500);
      expect(result.status).toBe('recovered');
      if (result.status !== 'recovered') throw new Error('Expected recovery');
      expect(result.history).toEqual([
        { monthOffset: 12, status: 'saved', savedIndex: 2 },
        { monthOffset: 13, status: 'saved', savedIndex: 3 },
        { monthOffset: 14, status: 'untracked' },
        { monthOffset: 15, status: 'untracked' },
        { monthOffset: 16, status: 'untracked' },
      ]);
      expect(result.historyOpeningSavings).toBe(1070);
      expect(result.plan.windowStartOffset).toBe(12);
      expect(result.plan.savingsStartIndex).toBe(0);
      expect(result.plan.data).toHaveLength(66);
      expect(result.plan.data.slice(2, 5).every(month => month.untracked && month.monthLocked)).toBe(true);
      expect(result.plan.data[5]).toMatchObject({ prev: 500, prevManual: true, inc: 1000, save: 900 });
      expect(result.plan.fixed[0].amts.slice(0, 9)).toEqual([30, 40, 0, 0, 0, 100, 0, 100, 0]);
      expect(result.plan.varExp.grocBudg.slice(5).every(amount => amount === 300)).toBe(true);
      expect(result.plan.varExp.entBudg.slice(5).every(amount => amount === 200)).toBe(true);
      expect(result.plan.transactions.groc.slice(5).every(month => month.length === 0)).toBe(true);
      expect(result.plan.transactions.groc[0]).toEqual(plan.transactions.groc[2]);
      expect(result.plan.transactions.groc[2]).toEqual([]);
      const beforeCalc = calculateMonthly({
        ...plan, months: generateMonths(4, anchor, plan.windowStartOffset),
        includePreviousSavingsFrom: plan.savingsStartIndex,
      }).items;
      const afterCalc = calculateMonthly({
        ...result.plan, months: generateMonths(66, anchor, result.plan.windowStartOffset),
        includePreviousSavingsFrom: result.plan.savingsStartIndex,
      }).items;
      expect(afterCalc.slice(0, 2).map(item => [item.prev, item.totSave]))
        .toEqual(beforeCalc.slice(2).map(item => [item.prev, item.totSave]));
      expect(afterCalc[5].prev).toBe(500);
      expect(afterCalc[5].overspendWarning).not.toMatch(/differs from calculated/i);
      expect(plan).toEqual(before);
    });

    it('requires review before discarding an unresolved rollover, including the last saved period', () => {
      const plan = expiredPlan();
      plan.data[3].monthLocked = false;
      plan.varExp.grocSpent[3] = 250;
      const result = recoverExpiredRollingPlan(plan, anchor, now, 500);
      expect(result).toEqual({
        status: 'rollover-review',
        rollovers: [{ sourceIndex: 3, destinationIndex: 4, grocRemaining: 50, entRemaining: 0 }],
      });
    });

    it('requires review for unresolved rollovers in discarded saved history', () => {
      const plan = expiredPlan();
      plan.data[0].monthLocked = false;
      plan.data[1].rolloverProcessed = false;
      plan.varExp.entSpent[0] = 100;
      expect(recoverExpiredRollingPlan(plan, anchor, now, 500)).toEqual({
        status: 'rollover-review',
        rollovers: [{ sourceIndex: 0, destinationIndex: 1, grocRemaining: 0, entRemaining: 100 }],
      });
    });

    it('does not fabricate historical values when the entire retained history is missing', () => {
      const plan = expiredPlan();
      const result = recoverExpiredRollingPlan(plan, anchor, new Date(2028, 11, 31, 12), 500);
      if (result.status !== 'recovered') throw new Error('Expected recovery');
      expect(result.history).toHaveLength(5);
      expect(result.history.every(slot => slot.status === 'untracked')).toBe(true);
      expect(result.historyOpeningSavings).toBeNull();
      expect(result.plan.data[5].prev).toBe(500);
      expect(result.plan.data.slice(0, 5).every(month => month.untracked)).toBe(true);
      expect(result.plan.savingsStartIndex).toBe(5);
    });

    it('keeps already-untracked saved slots untracked across another recovery', () => {
      const plan = expiredPlan();
      plan.data[2] = {
        inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
        grocBonus: 0, entBonus: 0, rolloverProcessed: true, monthLocked: true,
        entBudgLocked: true, untracked: true,
      };
      for (const key of ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'] as const) plan.varExp[key][2] = 0;
      plan.fixed[0].amts[2] = 0;
      plan.fixed[0].spent[2] = false;
      plan.transactions.groc[2] = [];
      plan.data[3].prev = 250;
      plan.data[3].prevManual = true;
      plan.savingsStartIndex = 3;
      const result = recoverExpiredRollingPlan(plan, anchor, now, 500);
      if (result.status !== 'recovered') throw new Error('Expected recovery');
      expect(result.history.slice(0, 2)).toEqual([
        { monthOffset: 12, status: 'untracked' },
        { monthOffset: 13, status: 'saved', savedIndex: 3 },
      ]);
      expect(result.plan.data[0].untracked).toBe(true);
      expect(result.plan.data[1]).toMatchObject({ prev: 250, prevManual: true });
      expect(result.plan.savingsStartIndex).toBe(1);
    });

    it('requires recurrence and insufficient-funds reviews without returning a partial plan', () => {
      const noRecurrence = expiredPlan();
      delete noRecurrence.fixed[0].recurrence;
      expect(recoverExpiredRollingPlan(noRecurrence, anchor, now, 500))
        .toEqual({ status: 'recurrence-review', expenseIndices: [0] });

      const tooExpensive = expiredPlan();
      if (!tooExpensive.fixed[0].recurrence) throw new Error('Expected recurrence');
      tooExpensive.fixed[0].recurrence.amount = 2000;
      expect(recoverExpiredRollingPlan(tooExpensive, anchor, now, 500))
        .toMatchObject({ status: 'budget-review', monthIndex: 0, monthOffset: 17, shortfall: 1000 });
    });

    it('requires review when savings become insufficient in a later projected month', () => {
      const plan = expiredPlan();
      plan.data[3].inc = 450;
      if (!plan.fixed[0].recurrence) throw new Error('Expected recurrence');
      plan.fixed[0].recurrence.amount = 0;
      const before = structuredClone(plan);
      expect(recoverExpiredRollingPlan(plan, anchor, now, 120))
        .toMatchObject({ status: 'budget-review', monthIndex: 2, monthOffset: 19, shortfall: 30 });
      expect(plan).toEqual(before);
    });

    it('can adjust a recovery shortfall without changing saved history or the opening balance', () => {
      const plan = expiredPlan();
      if (!plan.fixed[0].recurrence) throw new Error('Expected recurrence');
      plan.fixed[0].recurrence.amount = 2000;
      const before = structuredClone(plan);
      const result = recoverExpiredRollingPlan(plan, anchor, now, 500, 31, [
        { monthOffset: 17, income: 2500, groceries: 300, entertainment: 200 },
      ]);
      expect(result.status).toBe('recovered');
      if (result.status !== 'recovered') throw new Error('Expected recovery');
      expect(result.plan.data[5]).toMatchObject({ inc: 2500, prev: 500, prevManual: true });
      expect(result.plan.data.slice(5).every(month => month.inc === 2500)).toBe(true);
      expect(result.plan.varExp.grocBudg.slice(5).every(amount => amount === 300)).toBe(true);
      expect(plan).toEqual(before);
    });

    it('rejects invalid savings and plans that have not expired', () => {
      for (const balance of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(() => recoverExpiredRollingPlan(expiredPlan(), anchor, now, balance)).toThrow(/savings/i);
      }
      expect(() => recoverExpiredRollingPlan(expiredPlan(), anchor, new Date(2026, 11, 31), 500))
        .toThrow(/expired/i);
    });

    it('does not use an untracked last period as a source of future budgets', () => {
      const plan = expiredPlan();
      plan.data[3].untracked = true;
      expect(() => recoverExpiredRollingPlan(plan, anchor, now, 500)).toThrow(/untracked/i);
    });
  });

  it('does not invent history before the first retained period', () => {
    expect(getExpiredHistorySlots(10, 1, 13)).toEqual([
      { monthOffset: 10, status: 'saved', savedIndex: 0 },
      { monthOffset: 11, status: 'untracked' },
      { monthOffset: 12, status: 'untracked' },
    ]);
  });

  it('marks all five periods as untracked when the saved plan ended long ago', () => {
    expect(getExpiredHistorySlots(0, 3, 10)).toEqual(
      [5, 6, 7, 8, 9].map(monthOffset => ({ monthOffset, status: 'untracked' })),
    );
  });

  it('keeps only the last five saved periods when the plan just expired', () => {
    expect(getExpiredHistorySlots(0, 7, 7)).toEqual(
      [2, 3, 4, 5, 6].map(savedIndex => ({ monthOffset: savedIndex, status: 'saved', savedIndex })),
    );
  });

  it('rejects invalid or non-expired plans', () => {
    for (const [start, length, current] of [
      [-1, 3, 4], [0, 0, 4], [0, 3, 2], [0.5, 3, 4],
      [0, 3.5, 4], [0, 3, Number.NaN], [Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER],
    ]) {
      expect(() => getExpiredHistorySlots(start, length, current)).toThrow();
    }
  });
});
