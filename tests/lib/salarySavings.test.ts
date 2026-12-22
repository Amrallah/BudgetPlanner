import { describe, expect, it } from 'vitest';
import { applySalarySavingsReduction } from '@/lib/salarySavings';
import { computeAvailableBudget, computeBudgetIssues } from '@/lib/budgetBalance';
import { calculateMonthly } from '@/lib/calc';
import { applyForceRebalanceAcrossMonths } from '@/lib/forceRebalance';
import type { DataItem, MonthItem, VarExp } from '@/lib/types';

function makeData(overrides: Partial<DataItem> = {}): DataItem {
  return {
    inc: 1000,
    prev: 1000,
    prevManual: false,
    save: 300,
    defSave: 300,
    saveBonus: 100,
    saveExtra: 100,
    extraInc: 0,
    grocBonus: 0,
    entBonus: 0,
    rolloverProcessed: false,
    ...overrides
  };
}

const months: MonthItem[] = [0, 1, 2].map(i => ({
  name: `Month ${i + 1}`,
  date: new Date(2026, i, 1),
  day: 1
}));
const varExp: VarExp = {
  grocBudg: [700, 300, 300],
  grocSpent: [0, 0, 0],
  entBudg: [600, 200, 200],
  entSpent: [0, 0, 0]
};

describe('salary savings reduction', () => {
  it('uses the entire current savings allocation before drawing previous savings', () => {
    const reduction = applySalarySavingsReduction({
      data: makeData({ inc: 300 }),
      amount: 700,
      previousSavings: 1000
    });

    expect(reduction).not.toBeNull();
    expect(reduction?.fromCurrent).toBe(500);
    expect(reduction?.fromPrevious).toBe(200);
    expect(reduction?.data.save).toBe(-200);
    expect(reduction?.data.saveBonus).toBe(100);
    expect(reduction?.data.saveExtra).toBe(100);
    expect(reduction?.data.salarySavingsDraw).toBe(200);

    const data = [reduction!.data, makeData(), makeData()];
    const result = calculateMonthly({ data, fixed: [], varExp, months }).items;
    expect(result[0].prev).toBe(800);
    expect(result[0].totSave).toBe(800);
    expect(result[0].bal).toBe(1300);
    expect(result[1].prev).toBe(800);
    expect(computeAvailableBudget(0, data, [], 0)).toBe(1300);
    expect(computeBudgetIssues({
      data: [data[0]],
      varExp: { ...varExp, grocBudg: [700], grocSpent: [0], entBudg: [600], entSpent: [0] },
      fixed: [], months: [months[0]], includePreviousSavingsFrom: 0
    }).issues).toEqual([]);
  });

  it('reduces the full active-month savings balance when carried savings fund the reduction', () => {
    const reduction = applySalarySavingsReduction({
      data: makeData({ save: 0, saveBonus: 0, saveExtra: 0 }),
      amount: 22619,
      previousSavings: 54193,
      currentSavingsIncludesPrevious: true
    });

    expect(reduction?.data.save).toBe(-22619);
    expect(reduction?.data.salarySavingsDraw).toBeUndefined();
  });

  it('tracks cumulative future draws and reacts to earlier savings changes', () => {
    const first = applySalarySavingsReduction({
      data: makeData({ inc: 300 }),
      amount: 700,
      previousSavings: 1000
    })!;
    const second = applySalarySavingsReduction({
      data: makeData({ inc: 300 }),
      amount: 700,
      previousSavings: 800
    })!;
    const data = [first.data, second.data, makeData()];
    const calculate = () => calculateMonthly({ data, fixed: [], varExp, months }).items;

    expect(calculate().map(item => item.totSave)).toEqual([800, 600, 1100]);
    data[0].prev = 900;
    expect(calculate().map(item => item.totSave)).toEqual([700, 500, 1000]);
  });

  it('rejects a reduction exceeding current and remaining previous savings', () => {
    expect(applySalarySavingsReduction({
      data: makeData(),
      amount: 701,
      previousSavings: 200
    })).toBeNull();
  });

  it('adds a new draw to an existing one without drawing it twice', () => {
    const reduction = applySalarySavingsReduction({
      data: makeData({ save: -200, salarySavingsDraw: 200 }),
      amount: 100,
      previousSavings: 800
    })!;
    expect(reduction.data.salarySavingsDraw).toBe(300);
    expect(reduction.data.prev).toBe(1000);
  });

  it('uses the draw when rebalancing and warns if a later edit exhausts previous savings', () => {
    const data = [
      makeData({ inc: 300, save: -200, salarySavingsDraw: 200, prev: 100 }),
      makeData(),
      makeData()
    ];
    const result = calculateMonthly({ data, fixed: [], varExp, months }).items[0];
    expect(result.prev).toBe(-100);
    expect(result.criticalOverspend).toBe(true);
    expect(result.overspendWarning).toContain('insufficient');

    const rebalanced = applyForceRebalanceAcrossMonths({
      monthIndices: [0],
      selectedOption: 'adjust-save',
      forceRebalanceValues: { save: 0, groc: 0, ent: 0 },
      data,
      varExp: { ...varExp, grocBudg: [200, 300, 300], entBudg: [100, 200, 200] },
      fixed: [],
      includePreviousSavingsFrom: 0
    });
    expect(rebalanced.data[0].save).toBe(100);
  });
});
