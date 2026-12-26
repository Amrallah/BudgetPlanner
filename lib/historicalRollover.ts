import { advanceSalaryMonth, hasPendingBudgetRollover, type RolloverChoice } from './salaryRollover';
import type { DataItem, VarExp } from './types';

export type HistoricalRolloverDecision = { currentIdx: number; choice: RolloverChoice | 'openingBalance' };

export function previewUntrackedDestinationRollover(data: DataItem[], varExp: VarExp, currentIdx: number) {
  if (!Number.isSafeInteger(currentIdx) || currentIdx < 0 || currentIdx !== data.length - 1 ||
      [varExp.grocBudg, varExp.grocSpent, varExp.entBudg, varExp.entSpent].some(values => values.length !== data.length)) {
    throw new Error('Invalid untracked-destination rollover');
  }
  const month = data[currentIdx];
  if (month.untracked || month.monthLocked) throw new Error('The historical rollover is not pending');
  const amounts = [
    varExp.grocBudg[currentIdx], varExp.grocSpent[currentIdx], month.grocBonus, month.grocExtra ?? 0,
    varExp.entBudg[currentIdx], varExp.entSpent[currentIdx], month.entBonus, month.entExtra ?? 0,
  ];
  if (amounts.some(value => !Number.isFinite(value))) throw new Error('Invalid historical rollover amount');
  if (amounts[0] - amounts[1] + amounts[2] + amounts[3] === 0 &&
      amounts[4] - amounts[5] + amounts[6] + amounts[7] === 0) {
    throw new Error('The historical rollover is not pending');
  }
  return {
    data: data.map((item, index) => index === currentIdx
      ? { ...item, monthLocked: true, entBudgLocked: true, rolloverProcessed: true }
      : { ...item }),
    varExp: {
      grocBudg: [...varExp.grocBudg], grocSpent: [...varExp.grocSpent],
      entBudg: [...varExp.entBudg], entSpent: [...varExp.entSpent],
    },
  };
}

export function previewHistoricalRollover({ data, varExp, currentIdx, choice, savingsStartIndex }: {
  data: DataItem[];
  varExp: VarExp;
  currentIdx: number;
  choice: RolloverChoice;
  savingsStartIndex: number;
}): { data: DataItem[]; varExp: VarExp } {
  if (!Number.isSafeInteger(currentIdx) || currentIdx < 0 || currentIdx + 1 >= data.length ||
      !Number.isSafeInteger(savingsStartIndex) || savingsStartIndex < 0 || savingsStartIndex >= data.length ||
      [varExp.grocBudg, varExp.grocSpent, varExp.entBudg, varExp.entSpent].some(values => values.length !== data.length) ||
      (choice !== 'carryToSavings' && choice !== 'carryToBudgets')) {
    throw new Error('Invalid historical rollover');
  }
  const source = data[currentIdx];
  const destination = data[currentIdx + 1];
  if (source.untracked || destination.untracked) throw new Error('Cannot roll over an untracked month');
  if (source.rolloverProcessed || !hasPendingBudgetRollover(data, currentIdx + 1)) {
    throw new Error('The historical rollover is not pending');
  }
  const amounts = [
    varExp.grocBudg[currentIdx], varExp.grocSpent[currentIdx],
    varExp.entBudg[currentIdx], varExp.entSpent[currentIdx],
    source.grocBonus, source.grocExtra ?? 0, source.entBonus, source.entExtra ?? 0,
    destination.rolloverIncome ?? 0, destination.grocExtra ?? 0, destination.entExtra ?? 0,
    destination.saveExtra ?? 0,
  ];
  if (amounts.some(value => !Number.isFinite(value))) throw new Error('Invalid historical rollover amount');

  const result = advanceSalaryMonth({ data, varExp, currentIdx, choice });
  if (result.status !== 'ok') throw new Error('Could not preview the historical rollover');
  if (choice === 'carryToSavings' && currentIdx + 1 < savingsStartIndex) {
    const rollover = (result.data[currentIdx + 1].rolloverIncome ?? 0) - (destination.rolloverIncome ?? 0);
    if (rollover !== 0) result.data[currentIdx + 1].saveExtra = (destination.saveExtra ?? 0) + rollover;
  }
  return {
    data: result.data,
    varExp: {
      grocBudg: [...varExp.grocBudg], grocSpent: [...varExp.grocSpent],
      entBudg: [...varExp.entBudg], entSpent: [...varExp.entSpent],
    },
  };
}
