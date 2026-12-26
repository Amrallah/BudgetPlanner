import type {
  MonthItem,
  Split,
  Change,
  FixedExpense,
  DataItem,
  VarExp,
  MonthlyCalcItem,
  CalculationResult
} from './types';
import { computePlannedSavings } from './budgetBalance';
import { hasPendingBudgetRollover } from './salaryRollover';

// Re-export types for backward compatibility
export type {
  MonthItem,
  Split,
  Change,
  FixedExpense,
  DataItem,
  VarExp,
  MonthlyCalcItem,
  CalculationResult
};

export type _OmittedMonthlyCalcItemFields = {
  entBudg: number;
  entSpent: number;
  entRem: number;
  over: number;
  extraInc: number;
  extra: number;
  passed: boolean;
  prevManual: boolean;
  overspendWarning: string;
  criticalOverspend: boolean;
  prevGrocRem?: number;
  prevEntRem?: number;
  hasRollover?: boolean;
  rolloverDaysRemaining?: number | null;
};

/**
 * Determines if a month date has passed relative to current date
 * @param monthDate - First day of the month to check
 * @param now - Current date for comparison
 * @returns true if month has passed (now >= monthDate)
 * @internal
 */
function isPassed(monthDate: Date, now: Date) {
  return now >= monthDate;
}

/**
 * Calculates days remaining before budget rollover date (month date + 5 days)
 * Used to determine when unspent budget becomes unavailable
 * @param monthDate - First day of the month
 * @param now - Current date
 * @returns Number of days remaining (>0) or null if already passed
 * @internal
 */
function getRolloverDaysRemaining(monthDate: Date, now: Date): number | null {
  // mirror original logic: rolloverDate = monthDate + 5 days
  const rolloverDate = new Date(monthDate);
  rolloverDate.setDate(rolloverDate.getDate() + 5);
  const diffTime = rolloverDate.getTime() - now.getTime();
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return diffDays > 0 ? diffDays : 0;
}

export function calculateMonthly(params: {
  data: DataItem[];
  fixed: FixedExpense[];
  varExp: VarExp;
  months: MonthItem[];
  now?: Date;
  includePreviousSavingsFrom?: number;
}): CalculationResult {
  /**
   * Main monthly calculation engine
   * 
   * Computes all 60 months with:
   * - Income, savings, budget allocations
   * - Fixed & variable expense deductions
   * - Overspending detection (savings drawdown, previous month impact)
   * - Balance (net position after all transactions)
   * - Rollover eligibility (unspent budget from previous month)
   * 
   * Algorithm:
   * 1. Loop through all 60 months
   * 2. For each month, calculate:
   *    - Fixed expenses (bills) sum
   *    - Grocery & entertainment totals (base + bonuses + extras)
   *    - Overspending (if spent > budgeted)
   *    - Actual savings (budgeted - overspend)
   *    - Total savings (previous + actual)
   *    - Balance (income + previous - all spending)
   * 3. Track previous savings carryover for next month
   * 4. Detect critical overspending (savings insufficient)
   * 5. Flag manual overrides (manual prev savings)
   * 
   * @param params.data - 60-month data array (income, savings, bonuses)
   * @param params.fixed - Fixed expense list (bills, subscriptions)
   * @param params.varExp - Variable expenses (grocery/entertainment budgets & spent)
   * @param params.months - 60-month array with dates and names
   * @param params.now - Current date (for passed month detection), defaults to today
   * @returns CalculationResult with 60 monthly items
   * 
   * @example
   * const result = calculateMonthly({
   *   data, fixed, varExp, months,
   *   now: new Date('2025-01-15')
   * });
   * const jan = result[0]; // First month (January)
   * console.log(jan.totSave);   // Total savings at month end
   * console.log(jan.overspendWarning); // "Overspending by 2000 SEK..."
   */
  const { data, fixed, varExp, months } = params;
  const now = params.now ?? new Date();
  const includePreviousSavingsFrom = params.includePreviousSavingsFrom ?? Number.POSITIVE_INFINITY;
  const res: MonthlyCalcItem[] = [];

  // Make sure we don't mutate inputs; use copies for local calculations only
  let prevTotSave = data[0]?.prev ?? 0;

  for (let i = 0; i < months.length; i++) {
    const m = months[i];
    const d = data[i];
    const calculatedPrev = prevTotSave; // what the model thinks previous savings are
    const openingPrev = d.prevManual ? (d.prev ?? prevTotSave) : prevTotSave;
    const workingPrev = openingPrev - (d.salarySavingsDraw ?? 0);
    const fixExp = fixed.reduce((s, e) => s + e.amts[i], 0);
    const fixSpent = fixed.reduce((s, e) => s + (e.spent[i] ? e.amts[i] : 0), 0);
    const grocBudg = varExp.grocBudg[i] + d.grocBonus + (d.grocExtra || 0);
    const grocSpent = varExp.grocSpent[i];
    const entExtra = d.entExtra || 0;
    const entBonus = d.entBonus || 0;
    // Use manual entertainment budget from varExp instead of calculating
    const entBudg = varExp.entBudg[i] + entExtra + entBonus;
    const entSpent = varExp.entSpent[i];
    const over = Math.max(0, (grocSpent - grocBudg) + (entSpent - entBudg));

    const actSave = i >= includePreviousSavingsFrom
      ? computePlannedSavings(i, data, varExp, fixed, includePreviousSavingsFrom)
      : d.save + (d.saveBonus || 0) + (d.saveExtra || 0);
    let overspendWarning = '';
    const criticalOverspend = (d.salarySavingsDraw ?? 0) > 0 && workingPrev < -0.01;

    if (over > 0) {
      overspendWarning = `Overspending by ${over.toFixed(0)} SEK. Please compensate from another source.`;
    }
    if (criticalOverspend) {
      overspendWarning = (overspendWarning ? overspendWarning + ' | ' : '') +
        `Previous savings are insufficient for the planned salary savings draw by ${(-workingPrev).toFixed(0)} SEK.`;
    }

    let prevSave: number;
    if (i === 0) {
      prevSave = workingPrev;
    } else if (d.prevManual) {
      prevSave = workingPrev;
      const calculated = calculatedPrev;
      if (!data[i - 1]?.untracked && Math.abs(openingPrev - calculated) > 1) {
        overspendWarning = (overspendWarning ? overspendWarning + ' | ' : '') +
          `Manual Previous (${openingPrev.toFixed(0)}) differs from calculated (${calculated.toFixed(0)})`;
      }
    } else {
      prevSave = workingPrev;
    }

    // Calculate balance using the same income sources as available-budget validation.
    const bal = d.inc + d.extraInc + (d.rolloverIncome ?? 0) + openingPrev -
      grocSpent - entSpent - fixSpent;
    
    // totSave should reflect any deficit already removed from workingPrev
    const totSave = i >= includePreviousSavingsFrom ? actSave : workingPrev + actSave;

    res.push({
      month: m.name, date: m.date, inc: d.inc, prev: prevSave, save: d.save, actSave, totSave, bal,
      fixExp, fixSpent, grocBudg, grocSpent, grocRem: grocBudg - grocSpent, entBudg, entSpent,
      entRem: entBudg - entSpent, over, extraInc: d.extraInc, extra: Math.max(0, d.defSave - d.save),
      passed: isPassed(m.date, now), prevManual: d.prevManual, overspendWarning, criticalOverspend
    });
    prevTotSave = totSave;
  }

  res.forEach((r, i) => {
    if (i > 0) {
      r.prevGrocRem = Math.max(0, res[i-1].grocBudg - res[i-1].grocSpent);
      r.prevEntRem = Math.max(0, res[i-1].entBudg - res[i-1].entSpent);
      const daysRemaining = getRolloverDaysRemaining(r.date, now);
      r.hasRollover = r.passed && hasPendingBudgetRollover(data, i) && (r.prevGrocRem > 0 || r.prevEntRem > 0);
      r.rolloverDaysRemaining = daysRemaining;
    } else {
      r.prevGrocRem = 0; r.prevEntRem = 0; r.hasRollover = false; r.rolloverDaysRemaining = null;
    }
  });

  return { items: res };
}
