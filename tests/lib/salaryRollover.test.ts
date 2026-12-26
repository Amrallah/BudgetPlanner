import { describe, it, expect } from 'vitest';
import { advanceSalaryMonth, hasPendingBudgetRollover } from '../../lib/salaryRollover';
import { previewHistoricalRollover } from '../../lib/historicalRollover';
import { computeOpeningSavings } from '../../lib/budgetBalance';
import type { DataItem, VarExp } from '../../lib/types/core';

function baseState(): { data: DataItem[]; varExp: VarExp } {
  const data: DataItem[] = Array(60).fill(null).map(() => ({
    inc: 10000,
    prev: 0,
    prevManual: false,
    save: 2000,
    defSave: 2000,
    extraInc: 0,
    grocBonus: 0,
    entBonus: 0,
    rolloverProcessed: false
  }));

  const varExp: VarExp = {
    grocBudg: Array(60).fill(2000),
    grocSpent: Array(60).fill(0),
    entBudg: Array(60).fill(1500),
    entSpent: Array(60).fill(0)
  };

  return { data, varExp };
}

describe('advanceSalaryMonth', () => {
  it('keeps ordinary rollover eligible but never repeats a manually closed month transfer', () => {
    const { data, varExp } = baseState();
    expect(hasPendingBudgetRollover(data, 0)).toBe(false);
    expect(hasPendingBudgetRollover(data, 1)).toBe(true);
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 0, choice: 'carryToSavings' });
    expect(hasPendingBudgetRollover(res.data, 1)).toBe(false);
    expect(hasPendingBudgetRollover(res.data, 2)).toBe(true);
    data[1].rolloverProcessed = true;
    expect(hasPendingBudgetRollover(data, 1)).toBe(false);
  });

  describe('historical rollover preview', () => {
    it.each([0, 2])('preserves recorded spending and recalculates savings at cutover %s', cutover => {
      const { data, varExp } = baseState();
      varExp.grocSpent[0] = 1900;
      varExp.entSpent[0] = 1500;
      varExp.grocSpent[1] = 123;
      varExp.entSpent[1] = 456;
      const before = computeOpeningSavings(2, data, cutover, varExp);
      const result = previewHistoricalRollover({ data, varExp, currentIdx: 0, choice: 'carryToSavings', savingsStartIndex: cutover });
      expect(result.varExp.grocSpent[1]).toBe(123);
      expect(result.varExp.entSpent[1]).toBe(456);
      expect(computeOpeningSavings(2, result.data, cutover, result.varExp) - before).toBe(100);
      expect(data[0].monthLocked).toBeUndefined();
      expect(varExp.grocSpent[1]).toBe(123);
    });

    it('carries category amounts into budgets without clearing next-month spending', () => {
      const { data, varExp } = baseState();
      varExp.grocSpent[0] = 1900;
      varExp.entSpent[0] = 1450;
      varExp.grocSpent[1] = 123;
      const result = previewHistoricalRollover({ data, varExp, currentIdx: 0, choice: 'carryToBudgets', savingsStartIndex: 0 });
      expect(result.data[1]).toMatchObject({ rolloverIncome: 150, grocExtra: 100, entExtra: 50 });
      expect(result.varExp.grocSpent[1]).toBe(123);
      expect(computeOpeningSavings(2, result.data, 0, result.varExp))
        .toBe(computeOpeningSavings(2, data, 0, varExp));
    });

    it('reflects historical overspending in savings without clearing transactions', () => {
      const { data, varExp } = baseState();
      varExp.grocSpent[0] = 2200;
      varExp.entSpent[0] = 1500;
      varExp.entSpent[1] = 80;
      const before = computeOpeningSavings(2, data, 2, varExp);
      const result = previewHistoricalRollover({ data, varExp, currentIdx: 0, choice: 'carryToSavings', savingsStartIndex: 2 });
      expect(result.data[1].saveExtra).toBe(-200);
      expect(result.varExp.entSpent[1]).toBe(80);
      expect(computeOpeningSavings(2, result.data, 2, result.varExp) - before).toBe(-200);
    });

    it('refuses locked, already-processed, or untracked periods', () => {
      const { data, varExp } = baseState();
      data[0].monthLocked = true;
      expect(() => previewHistoricalRollover({ data, varExp, currentIdx: 0, choice: 'carryToSavings', savingsStartIndex: 0 })).toThrow(/pending/i);
      data[0].monthLocked = false;
      data[1].untracked = true;
      expect(() => previewHistoricalRollover({ data, varExp, currentIdx: 0, choice: 'carryToSavings', savingsStartIndex: 0 })).toThrow(/untracked/i);
      data[1].untracked = false;
      data[1].rolloverProcessed = true;
      expect(() => previewHistoricalRollover({ data, varExp, currentIdx: 0, choice: 'carryToSavings', savingsStartIndex: 0 })).toThrow(/pending/i);
    });
  });
  it('blocks at month 59', () => {
    const { data, varExp } = baseState();
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 59, choice: 'carryToSavings' });
    expect(res.status).toBe('blocked');
    expect(res.reason).toBe('end-of-range');
    expect(res.data).toBe(data); // unchanged reference
  });

  it('no-ops when already processed', () => {
    const { data, varExp } = baseState();
    data[2].rolloverProcessed = true;
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 2, choice: 'carryToSavings' });
    expect(res.status).toBe('already-processed');
    expect(res.data[2].rolloverProcessed).toBe(true);
    expect(res.data[2].monthLocked).toBeUndefined();
  });

  it('marks current month processed and locked', () => {
    const { data, varExp } = baseState();
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 1, choice: 'carryToSavings' });
    expect(res.status).toBe('ok');
    expect(res.data[1].rolloverProcessed).toBe(true);
    expect(res.data[1].monthLocked).toBe(true);
    expect(res.data[1].entBudgLocked).toBe(true);
  });

  it('carries both groc and ent underspend to next month budgets when carryToBudgets', () => {
    const { data, varExp } = baseState();
    varExp.grocBudg[3] = 2000;
    varExp.grocSpent[3] = 500; // 1500 leftover
    varExp.entBudg[3] = 1000;
    varExp.entSpent[3] = 200; // 800 leftover
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 3, choice: 'carryToBudgets' });
    expect(res.status).toBe('ok');
    expect(res.data[4].grocExtra).toBe(1500);
    expect(res.data[4].entExtra).toBe(800);
  });

  it('carries total underspend to next month savings when carryToSavings', () => {
    const { data, varExp } = baseState();
    varExp.grocBudg[1] = 2000;
    varExp.grocSpent[1] = 500; // 1500 leftover
    varExp.entBudg[1] = 900;
    varExp.entSpent[1] = 100; // 800 leftover
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 1, choice: 'carryToSavings' });
    expect(res.status).toBe('ok');
    expect(res.data[2].save).toBe(2000); // Residual savings derives from rolloverIncome
    expect(res.data[2].rolloverIncome).toBe(1500 + 800); // RolloverIncome increased to balance equation
  });

  it('rolls over leftovers from the full budgets, including bonuses and extras', () => {
    const { data, varExp } = baseState();
    data[0].grocBonus = 300;
    data[0].grocExtra = 200;
    data[0].entBonus = 50;
    data[0].entExtra = 250;
    varExp.grocSpent[0] = 2300;
    varExp.entSpent[0] = 1700;

    const res = advanceSalaryMonth({ data, varExp, currentIdx: 0, choice: 'carryToBudgets' });

    expect(res.data[1].rolloverIncome).toBe(300);
    expect(res.data[1].grocExtra).toBe(200);
    expect(res.data[1].entExtra).toBe(100);
  });

  it('does not carry a deficit when full budgets including extras are exactly spent', () => {
    const { data, varExp } = baseState();
    data[0].grocExtra = 500;
    data[0].entBonus = 300;
    varExp.grocSpent[0] = 2500;
    varExp.entSpent[0] = 1800;

    const res = advanceSalaryMonth({ data, varExp, currentIdx: 0, choice: 'carryToSavings' });

    expect(res.data[1].rolloverIncome).toBeUndefined();
    expect(res.data[0].monthLocked).toBe(true);
  });

  it('compensates net overspend from next month savings (carryToSavings)', () => {
    const { data, varExp } = baseState();
    varExp.grocBudg[5] = 500;
    varExp.grocSpent[5] = 700; // overspend 200
    varExp.entBudg[5] = 500;
    varExp.entSpent[5] = 700; // overspend 200
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 5, choice: 'carryToSavings' });
    expect(res.status).toBe('ok');
    expect(res.data[6].save).toBe(2000); // Residual savings derives from rolloverIncome
    expect(res.data[6].rolloverIncome).toBe(-400); // available balance reduced to match
  });

  it('compensates net overspend from next month budgets (carryToBudgets)', () => {
    const { data, varExp } = baseState();
    varExp.grocBudg[5] = 500;
    varExp.grocSpent[5] = 700; // overspend 200
    varExp.entBudg[5] = 500;
    varExp.entSpent[5] = 600; // overspend 100
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 5, choice: 'carryToBudgets' });
    expect(res.status).toBe('ok');
    expect(res.data[6].grocExtra).toBe(-200);
    expect(res.data[6].entExtra).toBe(-100);
    expect(res.data[6].rolloverIncome).toBe(-300);
  });

  it('offsets overspend in one category against underspend in the other before compensating', () => {
    const { data, varExp } = baseState();
    varExp.grocBudg[5] = 500;
    varExp.grocSpent[5] = 700; // overspend 200
    varExp.entBudg[5] = 500;
    varExp.entSpent[5] = 100; // underspend 400 -> net leftover +200
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 5, choice: 'carryToSavings' });
    expect(res.status).toBe('ok');
    expect(res.data[6].save).toBe(2000); // Residual savings derives from rolloverIncome
    expect(res.data[6].rolloverIncome).toBe(200);
  });

  it('resets spent fields for next month', () => {
    const { data, varExp } = baseState();
    varExp.grocSpent[4] = 123;
    varExp.entSpent[4] = 456;
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 4, choice: 'carryToSavings' });
    expect(res.varExp.grocSpent[5]).toBe(0);
    expect(res.varExp.entSpent[5]).toBe(0);
  });

  it('returns nextIdx for UI use', () => {
    const { data, varExp } = baseState();
    const res = advanceSalaryMonth({ data, varExp, currentIdx: 0, choice: 'carryToSavings' });
    expect(res.nextIdx).toBe(1);
  });
});
