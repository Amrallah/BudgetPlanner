import type { DataItem, FixedExpense, VarExp, MonthItem } from './types';

export type BudgetBalanceResult = {
  valid: boolean;
  deficit: number;
  message: string;
  availableBudget: number;
  totalBudgets: number;
};

export function computeOpeningSavings(
  monthIdx: number,
  data: DataItem[],
  includePreviousSavingsFrom = Number.POSITIVE_INFINITY,
  varExp?: VarExp,
  fixed: FixedExpense[] = []
): number {
  let previousTotal = data[0]?.prev ?? 0;

  for (let i = 0; i <= monthIdx; i++) {
    const item = data[i];
    const opening = item.prevManual ? (item.prev ?? previousTotal) : previousTotal;
    if (i === monthIdx) return opening;

    if (i >= includePreviousSavingsFrom && varExp) {
      const fixedTotal = fixed.reduce((sum, expense) => sum + (expense.amts[i] || 0), 0);
      const groceryBudget = (varExp.grocBudg[i] || 0) +
        (item.grocBonus || 0) + (item.grocExtra || 0);
      const entertainmentBudget = (varExp.entBudg[i] || 0) +
        (item.entBonus || 0) + (item.entExtra || 0);
      previousTotal = opening + item.inc + item.extraInc + (item.rolloverIncome || 0) -
        fixedTotal - groceryBudget - entertainmentBudget;
    } else {
      const saved = item.save + (item.saveBonus ?? 0) + (item.saveExtra ?? 0);
      previousTotal = opening - (item.salarySavingsDraw ?? 0) + saved;
    }
  }

  return 0;
}

/**
 * Money available to split across the 3 budgets in a given month.
 *
 * `includePreviousSavingsFrom` is the in-memory cutover index. Months before it
 * retain the legacy behavior; current and future months include carried savings.
 */
export function computeAvailableBudget(
  monthIdx: number,
  data: DataItem[],
  fixed: FixedExpense[],
  includePreviousSavingsFrom = Number.POSITIVE_INFINITY,
  varExp?: VarExp
): number {
  const monthData = data[monthIdx];
  const rollover = monthData.rolloverIncome ?? 0;
  const previousSavings = monthIdx >= includePreviousSavingsFrom
    ? computeOpeningSavings(monthIdx, data, includePreviousSavingsFrom, varExp, fixed)
    : 0;
  return monthData.inc + monthData.extraInc + rollover + previousSavings -
    fixed.reduce((sum, f) => sum + (f.amts[monthIdx] || 0), 0);
}

export function computePlannedSavings(
  monthIdx: number,
  data: DataItem[],
  varExp: VarExp,
  fixed: FixedExpense[],
  includePreviousSavingsFrom = Number.POSITIVE_INFINITY
): number {
  const availableBudget = computeAvailableBudget(monthIdx, data, fixed, includePreviousSavingsFrom, varExp);
  const groceryBudget = (varExp.grocBudg[monthIdx] || 0) +
    (data[monthIdx]?.grocBonus || 0) + (data[monthIdx]?.grocExtra || 0);
  const entertainmentBudget = (varExp.entBudg[monthIdx] || 0) +
    (data[monthIdx]?.entBonus || 0) + (data[monthIdx]?.entExtra || 0);
  return availableBudget - groceryBudget - entertainmentBudget;
}

export function validateBudgetBalance(params: {
  monthIdx: number;
  save: number;
  groc: number;
  ent: number;
  data: DataItem[];
  fixed: FixedExpense[];
  months: MonthItem[];
  includePreviousSavingsFrom?: number;
  varExp?: VarExp;
}): BudgetBalanceResult {
  const { monthIdx, save, groc, ent, data, fixed, months, includePreviousSavingsFrom, varExp } = params;
  const availableBudget = computeAvailableBudget(monthIdx, data, fixed, includePreviousSavingsFrom, varExp);
  const totalBudgets = save + groc + ent;
  // Allow small floating point wiggle room to avoid reopening the modal when values differ by pennies
  const tolerance = 0.5;

  if (Math.abs(totalBudgets - availableBudget) > tolerance) {
    const deficit = totalBudgets - availableBudget;
    let message: string;
    
    if (deficit > 0) {
      message = `Month ${months[monthIdx].name}: Total budgets (${totalBudgets.toFixed(0)} SEK) exceed available balance (${availableBudget.toFixed(0)} SEK) by ${deficit.toFixed(0)} SEK. Please rebalance.`;
    } else {
      message = `Month ${months[monthIdx].name}: Total budgets (${totalBudgets.toFixed(0)} SEK) are ${Math.abs(deficit).toFixed(0)} SEK below available balance (${availableBudget.toFixed(0)} SEK). Please allocate all available funds.`;
    }
    
    return {
      valid: false,
      deficit: Math.abs(deficit),
      message,
      availableBudget,
      totalBudgets
    };
  }

  return { valid: true, deficit: 0, message: '', availableBudget, totalBudgets };
}

export type BudgetIssueSummary = {
  idx: number;
  saveTotal: number;
  grocTotal: number;
  entTotal: number;
  deficit: number;
  available: number;
};

export function computeBudgetIssues(params: {
  data: DataItem[];
  varExp: VarExp;
  fixed: FixedExpense[];
  months: MonthItem[];
  includePreviousSavingsFrom?: number;
}): { issues: string[]; firstIssue?: BudgetIssueSummary } {
  const { data, varExp, fixed, months, includePreviousSavingsFrom } = params;
  const issues: string[] = [];
  let firstIssue: BudgetIssueSummary | undefined;

  for (let i = 0; i < Math.min(60, months.length); i++) {

    const grocExtras = (data[i]?.grocBonus || 0) + (data[i]?.grocExtra || 0);
    const entExtras = (data[i]?.entBonus || 0) + (data[i]?.entExtra || 0);
    const saveExtras = (data[i]?.saveBonus || 0) + (data[i]?.saveExtra || 0);
    const grocTotal = (varExp.grocBudg[i] || 0) + grocExtras;
    const entTotal = (varExp.entBudg[i] || 0) + entExtras;
    const saveTotal = i >= (includePreviousSavingsFrom ?? Number.POSITIVE_INFINITY)
      ? computePlannedSavings(i, data, varExp, fixed, includePreviousSavingsFrom)
      : (data[i]?.save || 0) + saveExtras;
    const check = validateBudgetBalance({
      monthIdx: i, save: saveTotal, groc: grocTotal, ent: entTotal,
      data, fixed, months, includePreviousSavingsFrom, varExp
    });

    if (!check.valid) {
      issues.push(check.message);
      if (!firstIssue) {
        firstIssue = {
          idx: i,
          saveTotal,
          grocTotal,
          entTotal,
          deficit: check.deficit,
          available: check.availableBudget
        };
      }
    }
  }

  return { issues, firstIssue };
}
