import { describe, expect, it } from 'vitest';
import { findRolloversRequiringReview } from '@/lib/rollingWindow';
import type { DataItem, VarExp } from '@/lib/types';

const makeData = (): DataItem[] => Array.from({ length: 8 }, () => ({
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

const makeVarExp = (): VarExp => ({
  grocBudg: Array(8).fill(100),
  grocSpent: Array(8).fill(100),
  entBudg: Array(8).fill(100),
  entSpent: Array(8).fill(100),
});

describe('rollovers requiring review before history cleanup', () => {
  it('finds unresolved amounts inside removed history and across its boundary', () => {
    const data = makeData();
    const varExp = makeVarExp();
    data[0].grocBonus = 10;
    varExp.grocSpent[0] = 60;
    varExp.entSpent[0] = 120;
    data[2].entExtra = 15;
    varExp.entSpent[2] = 50;
    varExp.grocSpent[3] = 0;

    expect(findRolloversRequiringReview(data, varExp, 3)).toEqual([
      { sourceIndex: 0, destinationIndex: 1, grocRemaining: 50, entRemaining: -20 },
      { sourceIndex: 2, destinationIndex: 3, grocRemaining: 0, entRemaining: 65 },
    ]);
  });

  it('ignores processed or manually locked source months and does not inspect retained sources', () => {
    const data = makeData();
    const varExp = makeVarExp();
    varExp.grocSpent.fill(0);
    data[1].rolloverProcessed = true;
    data[1].monthLocked = true;

    expect(findRolloversRequiringReview(data, varExp, 2)).toEqual([]);
    expect(findRolloversRequiringReview(data, varExp, 0)).toEqual([]);
  });

  it('requires review for unresolved overspending as well as positive leftovers', () => {
    const data = makeData();
    const varExp = makeVarExp();
    varExp.grocSpent[0] = 125;
    expect(findRolloversRequiringReview(data, varExp, 1)).toEqual([
      { sourceIndex: 0, destinationIndex: 1, grocRemaining: -25, entRemaining: 0 },
    ]);
  });

  it('rejects malformed inputs rather than overlooking unresolved amounts', () => {
    const data = makeData();
    const varExp = makeVarExp();
    expect(() => findRolloversRequiringReview(data, varExp, 8)).toThrow();
    expect(() => findRolloversRequiringReview(data, { ...varExp, grocSpent: [] }, 2)).toThrow();
    varExp.grocBudg[0] = Number.NaN;
    expect(() => findRolloversRequiringReview(data, varExp, 2)).toThrow();
  });
});
