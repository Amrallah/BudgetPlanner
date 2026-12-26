import { computeOpeningSavings, computePlannedSavings } from './budgetBalance';
import { generateMonths } from './hooks/useMonthSelection';
import { getCalendarMonthIndex } from './newExpenseAmts';
import { hasPendingBudgetRollover } from './salaryRollover';
import type { DataItem, FixedExpense, Transactions, VarExp } from './types';
import { isExpenseRecurrence } from './validators';

export type RollingWindowPlan = {
  data: DataItem[];
  fixed: FixedExpense[];
  varExp: VarExp;
  transactions: Transactions;
  savingsStartIndex: number;
  windowStartOffset: number;
};

export type ProjectionAdjustment = {
  monthOffset: number;
  income: number;
  groceries: number;
  entertainment: number;
};

export type BudgetReview = {
  status: 'budget-review';
  monthIndex: number;
  monthOffset: number;
  shortfall: number;
  income: number;
  groceries: number;
  entertainment: number;
};

function validateProjectionAdjustments(adjustments: ProjectionAdjustment[], first: number, last: number): void {
  let previous = first - 1;
  for (const adjustment of adjustments) {
    if (!adjustment || !Number.isSafeInteger(adjustment.monthOffset) ||
        adjustment.monthOffset <= previous || adjustment.monthOffset > last ||
        [adjustment.income, adjustment.groceries, adjustment.entertainment]
          .some(value => !Number.isFinite(value) || value < 0)) {
      throw new Error('Invalid projected budget adjustment');
    }
    previous = adjustment.monthOffset;
  }
}

function reviewProjectedBudget(
  plan: RollingWindowPlan,
  index: number,
  adjustment: ProjectionAdjustment | undefined,
): BudgetReview | null {
  let savings = computePlannedSavings(index, plan.data, plan.varExp, plan.fixed, plan.savingsStartIndex);
  if (!Number.isFinite(savings)) throw new Error('Invalid projected savings');
  if (adjustment) {
    if (savings >= 0) throw new Error('A projected budget adjustment must address a shortfall');
    plan.data[index].inc = adjustment.income;
    plan.data[index].baseSalary = adjustment.income;
    plan.varExp.grocBudg[index] = adjustment.groceries;
    plan.varExp.entBudg[index] = adjustment.entertainment;
    savings = computePlannedSavings(index, plan.data, plan.varExp, plan.fixed, plan.savingsStartIndex);
    if (!Number.isFinite(savings)) throw new Error('Invalid projected savings');
  }
  if (savings < 0) {
    return {
      status: 'budget-review', monthIndex: index, monthOffset: plan.windowStartOffset + index,
      shortfall: -savings, income: plan.data[index].inc,
      groceries: plan.varExp.grocBudg[index], entertainment: plan.varExp.entBudg[index],
    };
  }
  plan.data[index].save = savings;
  plan.data[index].defSave = savings;
  return null;
}

export function assertKnownBalancesAfterGaps(data: DataItem[]): void {
  for (let i = 1; i < data.length; i++) {
    if (data[i - 1].untracked && !data[i].untracked &&
        (!data[i].prevManual || data[i].prev === null || !Number.isFinite(data[i].prev))) {
      throw new Error('Savings after an untracked month require an explicit balance');
    }
  }
}

export function resolveRollingActiveMonth(
  planStartDate: Date,
  windowStartOffset: number,
  data: Pick<DataItem, 'monthLocked'>[],
  now: Date,
  salaryDay = planStartDate.getDate(),
): { status: 'active'; activeIndex: number } | { status: 'expired'; currentMonthOffset: number } | { status: 'locked-end' } {
  if (!Number.isSafeInteger(windowStartOffset) || windowStartOffset < 0 || data.length === 0 ||
      !Number.isSafeInteger(windowStartOffset + data.length)) {
    throw new Error('Invalid rolling plan');
  }
  const startMonth = getCalendarMonthIndex(planStartDate);
  const currentMonth = getCalendarMonthIndex(now);
  let offset = currentMonth - startMonth;
  if (offset >= 0 && generateMonths(1, planStartDate, offset, salaryDay)[0].date > now) offset--;
  if (offset >= windowStartOffset + data.length) {
    return { status: 'expired', currentMonthOffset: offset };
  }
  let activeIndex = Math.max(0, offset - windowStartOffset);
  while (activeIndex < data.length && data[activeIndex].monthLocked) activeIndex++;
  return activeIndex < data.length ? { status: 'active', activeIndex } : { status: 'locked-end' };
}

export function getExpiredHistorySlots(
  windowStartOffset: number,
  savedMonths: number,
  currentMonthOffset: number,
): ({ monthOffset: number; status: 'saved'; savedIndex: number } |
    { monthOffset: number; status: 'untracked' })[] {
  const savedEndOffset = windowStartOffset + savedMonths;
  if (!Number.isSafeInteger(windowStartOffset) || windowStartOffset < 0 ||
      !Number.isSafeInteger(savedMonths) || savedMonths < 1 ||
      !Number.isSafeInteger(savedEndOffset) ||
      !Number.isSafeInteger(currentMonthOffset) || currentMonthOffset < savedEndOffset) {
    throw new Error('Invalid expired plan history');
  }
  const firstOffset = Math.max(windowStartOffset, currentMonthOffset - 5);
  return Array.from({ length: currentMonthOffset - firstOffset }, (_, index) => {
    const monthOffset = firstOffset + index;
    return monthOffset < savedEndOffset
      ? { monthOffset, status: 'saved' as const, savedIndex: monthOffset - windowStartOffset }
      : { monthOffset, status: 'untracked' as const };
  });
}

function validateRollingPlan(plan: RollingWindowPlan) {
  const length = plan.data.length;
  const arrays = [
    plan.varExp.grocBudg, plan.varExp.grocSpent, plan.varExp.entBudg, plan.varExp.entSpent,
    plan.transactions.groc, plan.transactions.ent, plan.transactions.extra,
    ...plan.fixed.flatMap(expense => [expense.amts, expense.spent]),
  ];
  if (arrays.some(array => array.length !== length) ||
      !Number.isSafeInteger(plan.savingsStartIndex) || plan.savingsStartIndex < 0 ||
      plan.savingsStartIndex >= length || !Number.isSafeInteger(plan.windowStartOffset) ||
      plan.windowStartOffset < 0) {
    throw new Error('Invalid plan month arrays or indices');
  }
  assertKnownBalancesAfterGaps(plan.data);
}

function validateSavingsInputs(plan: RollingWindowPlan, count: number) {
  const historicalAmounts = [
    plan.varExp.grocBudg, plan.varExp.entBudg, ...plan.fixed.map(expense => expense.amts),
  ];
  const invalidAmounts = historicalAmounts.some(amounts =>
    amounts.slice(0, count).some(amount => !Number.isFinite(amount)));
  const invalidData = plan.data.slice(0, count).some(month =>
    [month.prev ?? 0, month.inc, month.extraInc, month.save, month.saveBonus ?? 0,
      month.saveExtra ?? 0, month.salarySavingsDraw ?? 0, month.rolloverIncome ?? 0,
      month.grocBonus, month.grocExtra ?? 0, month.entBonus, month.entExtra ?? 0]
      .some(value => !Number.isFinite(value)));
  if (invalidAmounts || invalidData) throw new Error('Invalid opening savings inputs');
}

function copyRollingPlan(plan: RollingWindowPlan, start: number): RollingWindowPlan {
  return {
    ...plan,
    data: plan.data.slice(start).map(month => ({ ...month })),
    fixed: plan.fixed.map(expense => ({
      ...expense,
      amts: expense.amts.slice(start),
      spent: expense.spent.slice(start),
      ...(expense.recurrence ? { recurrence: { ...expense.recurrence } } : {}),
    })),
    varExp: {
      grocBudg: plan.varExp.grocBudg.slice(start),
      grocSpent: plan.varExp.grocSpent.slice(start),
      entBudg: plan.varExp.entBudg.slice(start),
      entSpent: plan.varExp.entSpent.slice(start),
    },
    transactions: {
      groc: plan.transactions.groc.slice(start).map(month =>
        month.map(tx => ({ ...tx, ...(tx.compensation ? { compensation: { ...tx.compensation } } : {}) }))),
      ent: plan.transactions.ent.slice(start).map(month =>
        month.map(tx => ({ ...tx, ...(tx.compensation ? { compensation: { ...tx.compensation } } : {}) }))),
      extra: plan.transactions.extra.slice(start).map(month => month.map(tx => ({ ...tx }))),
    },
  };
}

export function getRollingWindowBounds(activeIndex: number, totalMonths: number): {
  dropCount: number;
  appendCount: number;
  activeIndex: number;
  totalMonths: number;
} {
  if (!Number.isSafeInteger(totalMonths) || totalMonths < 1 ||
      !Number.isSafeInteger(activeIndex) || activeIndex < 0 || activeIndex >= totalMonths) {
    throw new Error('Active month must be within the saved plan');
  }

  const dropCount = Math.max(0, activeIndex - 5);
  const appendCount = Math.max(0, activeIndex + 61 - totalMonths);
  return {
    dropCount,
    appendCount,
    activeIndex: activeIndex - dropCount,
    totalMonths: totalMonths - dropCount + appendCount,
  };
}

export function findRolloversRequiringReview(data: DataItem[], varExp: VarExp, dropCount: number): {
  sourceIndex: number;
  destinationIndex: number;
  grocRemaining: number;
  entRemaining: number;
}[] {
  if (!Number.isSafeInteger(dropCount) || dropCount < 0 || dropCount >= data.length ||
      [varExp.grocBudg, varExp.grocSpent, varExp.entBudg, varExp.entSpent]
        .some(values => values.length !== data.length)) {
    throw new Error('Invalid plan data for rollover review');
  }

  const pending = [];
  for (let destinationIndex = 1; destinationIndex <= dropCount; destinationIndex++) {
    if (!hasPendingBudgetRollover(data, destinationIndex)) continue;
    const sourceIndex = destinationIndex - 1;
    const month = data[sourceIndex];
    const values = [
      varExp.grocBudg[sourceIndex], varExp.grocSpent[sourceIndex],
      varExp.entBudg[sourceIndex], varExp.entSpent[sourceIndex],
      month.grocBonus, month.grocExtra ?? 0, month.entBonus, month.entExtra ?? 0,
    ];
    if (values.some(value => !Number.isFinite(value))) throw new Error('Invalid rollover amount');
    const grocRemaining = values[0] - values[1] + values[4] + values[5];
    const entRemaining = values[2] - values[3] + values[6] + values[7];
    if (grocRemaining !== 0 || entRemaining !== 0) {
      pending.push({ sourceIndex, destinationIndex, grocRemaining, entRemaining });
    }
  }
  return pending;
}

export function findExpiredRolloversRequiringReview(plan: RollingWindowPlan, currentMonthOffset: number) {
  validateRollingPlan(plan);
  const history = getExpiredHistorySlots(plan.windowStartOffset, plan.data.length, currentMonthOffset);
  const dropped = Math.min(plan.data.length, (history[0]?.monthOffset ?? currentMonthOffset) - plan.windowStartOffset);
  const last = plan.data.length - 1;
  const rolloverData = [...plan.data, { ...plan.data[last], rolloverProcessed: false }];
  const rolloverVarExp = {
    grocBudg: [...plan.varExp.grocBudg, 0], grocSpent: [...plan.varExp.grocSpent, 0],
    entBudg: [...plan.varExp.entBudg, 0], entSpent: [...plan.varExp.entSpent, 0],
  };
  return findRolloversRequiringReview(rolloverData, rolloverVarExp, plan.data.length)
    .filter(rollover => rollover.sourceIndex < dropped || rollover.sourceIndex === last);
}

export function trimRollingHistory(plan: RollingWindowPlan, activeIndex: number):
  | { status: 'rollover-review'; rollovers: ReturnType<typeof findRolloversRequiringReview> }
  | { status: 'trimmed'; plan: RollingWindowPlan; droppedCount: number; appendCount: number; activeIndex: number } {
  const length = plan.data.length;
  const bounds = getRollingWindowBounds(activeIndex, length);
  validateRollingPlan(plan);
  if (!Number.isSafeInteger(plan.windowStartOffset + bounds.dropCount)) throw new Error('Invalid plan month offset');

  const rollovers = findRolloversRequiringReview(plan.data, plan.varExp, bounds.dropCount);
  if (rollovers.length > 0) return { status: 'rollover-review', rollovers };

  const trimmed = copyRollingPlan(plan, bounds.dropCount);
  if (bounds.dropCount > 0) {
    validateSavingsInputs(plan, bounds.dropCount + 1);
    if (!trimmed.data[0].untracked) {
      const openingSavings = computeOpeningSavings(
        bounds.dropCount, plan.data, plan.savingsStartIndex, plan.varExp, plan.fixed,
      );
      if (!Number.isFinite(openingSavings)) throw new Error('Invalid opening savings');
      trimmed.data[0].prev = openingSavings;
    }
  }
  trimmed.savingsStartIndex = Math.max(0, plan.savingsStartIndex - bounds.dropCount);
  trimmed.windowStartOffset = plan.windowStartOffset + bounds.dropCount;
  return {
    status: 'trimmed',
    plan: trimmed,
    droppedCount: bounds.dropCount,
    appendCount: bounds.appendCount,
    activeIndex: bounds.activeIndex,
  };
}

export function extendRollingFuture(
  plan: RollingWindowPlan,
  activeIndex: number,
  planStartDate: Date,
  adjustments: ProjectionAdjustment[] = [],
):
  | { status: 'recurrence-review'; expenseIndices: number[] }
  | BudgetReview
  | { status: 'extended'; plan: RollingWindowPlan } {
  validateRollingPlan(plan);
  const bounds = getRollingWindowBounds(activeIndex, plan.data.length);
  if (bounds.dropCount > 0) throw new Error('Trim old months before extending the plan');
  validateProjectionAdjustments(adjustments, plan.windowStartOffset + plan.data.length,
    plan.windowStartOffset + plan.data.length + bounds.appendCount - 1);
  if (bounds.appendCount === 0) return { status: 'extended', plan: copyRollingPlan(plan, 0) };

  const expenseIndices = plan.fixed.flatMap((expense, index) => expense.recurrence === undefined ? [index] : []);
  if (expenseIndices.length) return { status: 'recurrence-review', expenseIndices };
  if (plan.fixed.some(expense => !isExpenseRecurrence(expense.recurrence))) {
    throw new Error('Invalid expense recurrence');
  }
  validateSavingsInputs(plan, plan.data.length);
  const startMonth = getCalendarMonthIndex(planStartDate) + plan.windowStartOffset;
  if (!Number.isSafeInteger(startMonth + plan.data.length + bounds.appendCount)) {
    throw new Error('Invalid plan month offset');
  }
  const last = plan.data.length - 1;
  const source = plan.data[last];
  if (source.untracked) throw new Error('Cannot project budgets from an untracked month');
  let grocBudget = plan.varExp.grocBudg[last] + source.grocBonus + (source.grocExtra ?? 0);
  let entBudget = plan.varExp.entBudg[last] + source.entBonus + (source.entExtra ?? 0);
  let income = source.inc;
  let baseSalary = source.baseSalary ?? source.inc;
  if (grocBudget < 0 || entBudget < 0) throw new Error('Cannot extend negative budgets');

  const next = copyRollingPlan(plan, 0);
  for (let count = 0; count < bounds.appendCount; count++) {
    const index = next.data.length;
    const month = startMonth + index;
    next.fixed.forEach(expense => {
      const recurrence = expense.recurrence;
      if (!recurrence) throw new Error('Missing expense recurrence');
      const scheduled = month >= recurrence.startMonth &&
        (recurrence.endMonth === null || month <= recurrence.endMonth) &&
        (month - recurrence.startMonth) % recurrence.interval === 0;
      expense.amts.push(scheduled ? recurrence.amount : 0);
      expense.spent.push(false);
    });
    next.data.push({
      inc: income, baseSalary,
      prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, saveBonus: 0, grocExtra: 0, entExtra: 0, saveExtra: 0,
      rolloverIncome: 0, salarySavingsDraw: 0, rolloverProcessed: false,
    });
    next.varExp.grocBudg.push(grocBudget);
    next.varExp.grocSpent.push(0);
    next.varExp.entBudg.push(entBudget);
    next.varExp.entSpent.push(0);
    next.transactions.groc.push([]);
    next.transactions.ent.push([]);
    next.transactions.extra.push([]);

    const adjustment = adjustments.find(item => item.monthOffset === next.windowStartOffset + index);
    const review = reviewProjectedBudget(next, index, adjustment);
    if (review) return review;
    if (adjustment) {
      income = adjustment.income;
      baseSalary = adjustment.income;
      grocBudget = adjustment.groceries;
      entBudget = adjustment.entertainment;
    }
  }
  return { status: 'extended', plan: next };
}

export function recoverExpiredRollingPlan(
  plan: RollingWindowPlan,
  planStartDate: Date,
  now: Date,
  openingSavings: number,
  salaryDay = planStartDate.getDate(),
  adjustments: ProjectionAdjustment[] = [],
):
  | { status: 'rollover-review'; rollovers: ReturnType<typeof findRolloversRequiringReview> }
  | { status: 'recurrence-review'; expenseIndices: number[] }
  | BudgetReview
  | {
    status: 'recovered';
    history: ReturnType<typeof getExpiredHistorySlots>;
    historyOpeningSavings: number | null;
    plan: RollingWindowPlan;
  } {
  validateRollingPlan(plan);
  if (!Number.isFinite(openingSavings) || openingSavings < 0) throw new Error('Invalid opening savings');
  const active = resolveRollingActiveMonth(planStartDate, plan.windowStartOffset, plan.data, now, salaryDay);
  if (active.status !== 'expired') throw new Error('The rolling plan has not expired');
  validateProjectionAdjustments(adjustments, active.currentMonthOffset, active.currentMonthOffset + 60);
  const history = getExpiredHistorySlots(plan.windowStartOffset, plan.data.length, active.currentMonthOffset)
    .map(slot => slot.status === 'saved' && plan.data[slot.savedIndex].untracked
      ? { monthOffset: slot.monthOffset, status: 'untracked' as const }
      : slot);
  const firstSaved = history.find(slot => slot.status === 'saved');
  const dropped = Math.min(plan.data.length, (history[0]?.monthOffset ?? active.currentMonthOffset) - plan.windowStartOffset);
  const last = plan.data.length - 1;
  if (plan.data[last].untracked) throw new Error('Cannot recover budgets from an untracked month');
  const rollovers = findExpiredRolloversRequiringReview(plan, active.currentMonthOffset);
  if (rollovers.length > 0) return { status: 'rollover-review', rollovers };

  const expenseIndices = plan.fixed.flatMap((expense, index) => expense.recurrence === undefined ? [index] : []);
  if (expenseIndices.length) return { status: 'recurrence-review', expenseIndices };
  if (plan.fixed.some(expense => !isExpenseRecurrence(expense.recurrence))) {
    throw new Error('Invalid expense recurrence');
  }
  validateSavingsInputs(plan, plan.data.length);
  const historyOpeningSavings = firstSaved?.status === 'saved'
    ? computeOpeningSavings(firstSaved.savedIndex, plan.data, plan.savingsStartIndex, plan.varExp, plan.fixed)
    : null;
  if (historyOpeningSavings !== null && !Number.isFinite(historyOpeningSavings)) {
    throw new Error('Invalid history opening savings');
  }

  generateMonths(1, planStartDate, active.currentMonthOffset + 60, salaryDay);
  const month = getCalendarMonthIndex(planStartDate) + active.currentMonthOffset;
  const source = plan.data[last];
  const grocBudget = plan.varExp.grocBudg[last] + source.grocBonus + (source.grocExtra ?? 0);
  const entBudget = plan.varExp.entBudg[last] + source.entBonus + (source.entExtra ?? 0);
  if (grocBudget < 0 || entBudget < 0) throw new Error('Cannot extend negative budgets');

  const future: RollingWindowPlan = {
    data: [{
      inc: source.inc, baseSalary: source.baseSalary ?? source.inc,
      prev: openingSavings, prevManual: true, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, saveBonus: 0, grocExtra: 0, entExtra: 0, saveExtra: 0,
      rolloverIncome: 0, salarySavingsDraw: 0, rolloverProcessed: false,
    }],
    fixed: plan.fixed.map(expense => {
      const recurrence = expense.recurrence;
      if (!recurrence) throw new Error('Missing expense recurrence');
      const scheduled = month >= recurrence.startMonth &&
        (recurrence.endMonth === null || month <= recurrence.endMonth) &&
        (month - recurrence.startMonth) % recurrence.interval === 0;
      return { ...expense, recurrence: { ...recurrence }, amts: [scheduled ? recurrence.amount : 0], spent: [false] };
    }),
    varExp: { grocBudg: [grocBudget], grocSpent: [0], entBudg: [entBudget], entSpent: [0] },
    transactions: { groc: [[]], ent: [[]], extra: [[]] },
    savingsStartIndex: 0,
    windowStartOffset: active.currentMonthOffset,
  };
  const firstAdjustment = adjustments[0]?.monthOffset === active.currentMonthOffset ? adjustments[0] : undefined;
  const review = reviewProjectedBudget(future, 0, firstAdjustment);
  if (review) return review;
  const extended = extendRollingFuture(future, 0, planStartDate, firstAdjustment ? adjustments.slice(1) : adjustments);
  if (extended.status !== 'extended') return extended;
  const historyData: DataItem[] = history.map(slot => slot.status === 'saved'
    ? { ...plan.data[slot.savedIndex] }
    : {
      inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, rolloverProcessed: true, monthLocked: true,
      entBudgLocked: true, untracked: true,
    });
  if (firstSaved?.status === 'saved' && dropped > 0) {
    const firstSavedPosition = history.findIndex(slot => slot.status === 'saved');
    historyData[firstSavedPosition].prev = historyOpeningSavings;
  }
  const historyValues = <T>(sourceValues: T[], missing: T): T[] =>
    history.map(slot => slot.status === 'saved' ? sourceValues[slot.savedIndex] : missing);
  const recovered: RollingWindowPlan = {
    data: [...historyData, ...extended.plan.data],
    fixed: extended.plan.fixed.map((expense, index) => ({
      ...expense,
      amts: [...historyValues(plan.fixed[index].amts, 0), ...expense.amts],
      spent: [...historyValues(plan.fixed[index].spent, false), ...expense.spent],
    })),
    varExp: {
      grocBudg: [...historyValues(plan.varExp.grocBudg, 0), ...extended.plan.varExp.grocBudg],
      grocSpent: [...historyValues(plan.varExp.grocSpent, 0), ...extended.plan.varExp.grocSpent],
      entBudg: [...historyValues(plan.varExp.entBudg, 0), ...extended.plan.varExp.entBudg],
      entSpent: [...historyValues(plan.varExp.entSpent, 0), ...extended.plan.varExp.entSpent],
    },
    transactions: {
      groc: [...historyValues(plan.transactions.groc, []).map(month =>
        month.map(tx => ({ ...tx, ...(tx.compensation ? { compensation: { ...tx.compensation } } : {}) }))), ...extended.plan.transactions.groc],
      ent: [...historyValues(plan.transactions.ent, []).map(month =>
        month.map(tx => ({ ...tx, ...(tx.compensation ? { compensation: { ...tx.compensation } } : {}) }))), ...extended.plan.transactions.ent],
      extra: [...historyValues(plan.transactions.extra, []).map(month => month.map(tx => ({ ...tx }))), ...extended.plan.transactions.extra],
    },
    savingsStartIndex: firstSaved?.status === 'saved' ? Math.max(0, plan.savingsStartIndex - dropped) : history.length,
    windowStartOffset: history[0]?.monthOffset ?? active.currentMonthOffset,
  };
  return { status: 'recovered', history, historyOpeningSavings, plan: recovered };
}
