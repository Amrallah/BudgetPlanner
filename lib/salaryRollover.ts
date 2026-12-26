import type { DataItem, VarExp } from './types/core';

export type RolloverChoice = 'carryToSavings' | 'carryToBudgets';

export type SalaryRolloverResult = {
  status: 'ok' | 'blocked' | 'already-processed';
  reason?: 'end-of-range' | 'already-processed' | 'missing-next-month';
  nextIdx?: number;
  data: DataItem[];
  varExp: VarExp;
};

type Params = {
  data: DataItem[];
  varExp: VarExp;
  currentIdx: number;
  choice: RolloverChoice;
};

export function hasPendingBudgetRollover(data: DataItem[], destinationIdx: number): boolean {
  return destinationIdx > 0 && !data[destinationIdx - 1].monthLocked &&
    !data[destinationIdx].rolloverProcessed;
}

export function advanceSalaryMonth({ data, varExp, currentIdx, choice }: Params): SalaryRolloverResult {
  // Clamp bounds first
  if (currentIdx >= data.length - 1) {
    return { status: 'blocked', reason: 'end-of-range', data, varExp };
  }

  const cur = data[currentIdx];
  if (cur.rolloverProcessed) {
    return { status: 'already-processed', reason: 'already-processed', data, varExp };
  }

  const nextIdx = currentIdx + 1;
  if (!data[nextIdx]) {
    return { status: 'blocked', reason: 'missing-next-month', data, varExp };
  }

  // Create shallow copies to avoid mutating callers
  const nextData = data.map(d => ({ ...d }));
  const nextVar = {
    grocBudg: [...varExp.grocBudg],
    grocSpent: [...varExp.grocSpent],
    entBudg: [...varExp.entBudg],
    entSpent: [...varExp.entSpent]
  };

  // Lock and mark processed on current month
  nextData[currentIdx].rolloverProcessed = true;
  nextData[currentIdx].monthLocked = true;
  nextData[currentIdx].entBudgLocked = true;

  // Compute both groceries and entertainment leftovers. Overspend (negative leftover) in one
  // category is first offset against underspend in the other; any remaining net overspend is
  // compensated automatically from NEXT month's budget (deducted from savings/extras), rather
  // than blocking rollover - keeps the same "distribute the delta" logic symmetric for both signs.
  const grocBudg = (nextVar.grocBudg[currentIdx] ?? 0) +
    (cur.grocBonus ?? 0) + (cur.grocExtra ?? 0);
  const grocSpent = nextVar.grocSpent[currentIdx] ?? 0;
  const grocLeftover = grocBudg - grocSpent;

  const entBudg = (nextVar.entBudg[currentIdx] ?? 0) +
    (cur.entBonus ?? 0) + (cur.entExtra ?? 0);
  const entSpent = nextVar.entSpent[currentIdx] ?? 0;
  const entLeftover = entBudg - entSpent;

  const totalLeftover = grocLeftover + entLeftover;

  if (totalLeftover !== 0) {
    // Add/subtract leftover to/from next month's rolloverIncome to adjust available balance
    const baseRollover = nextData[nextIdx].rolloverIncome ?? 0;
    nextData[nextIdx].rolloverIncome = baseRollover + totalLeftover;

    // Then: allocate the leftover (or deduct the shortfall) according to choice
    if (choice === 'carryToSavings') {
      // rolloverIncome is the sole source for the next month's residual savings.
      // Do not also mutate save, or the leftover will be counted twice.
    } else if (choice === 'carryToBudgets') {
      // Add groc leftover to next grocExtra, ent leftover to next entExtra (can go negative)
      if (grocLeftover !== 0) {
        const baseGrocExtra = nextData[nextIdx].grocExtra ?? 0;
        nextData[nextIdx].grocExtra = baseGrocExtra + grocLeftover;
      }
      if (entLeftover !== 0) {
        const baseEntExtra = nextData[nextIdx].entExtra ?? 0;
        nextData[nextIdx].entExtra = baseEntExtra + entLeftover;
      }
    }
  }

  // Reset spent fields for new month (budgets stay)
  nextVar.grocSpent[nextIdx] = 0;
  nextVar.entSpent[nextIdx] = 0;

  return {
    status: 'ok',
    nextIdx,
    data: nextData,
    varExp: nextVar
  };
}
