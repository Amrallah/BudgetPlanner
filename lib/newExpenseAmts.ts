/**
 * Pure helper for generating the per-month `amts` array of a newly-created
 * fixed expense (used by the "Add Expense" form in app/page.tsx).
 *
 * `duration` (optional) caps how many occurrences/payments a recurring
 * expense ("monthly" / "every N months") produces before reverting to 0 for
 * the rest of the plan. Omitting it (or passing an invalid value <= 0)
 * preserves the original behavior: the expense repeats all the way to the
 * end of the plan.
 */
import type { ExpenseRecurrence } from './types';

export interface NewExpenseAmtsOptions {
  start: number;
  type: string; // 'once' | 'monthly' | numeric-string interval (e.g. '2', '3')
  amt: number;
  duration?: number; // number of occurrences; unlimited if omitted/<=0
  totalMonths?: number; // defaults to 60
}

export function getCalendarMonthIndex(date: Date): number {
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid expense start date');
  return date.getFullYear() * 12 + date.getMonth();
}

export function createExpenseRecurrence({
  startDate,
  type,
  amt,
  duration,
}: {
  startDate: Date;
  type: string;
  amt: number;
  duration?: number;
}): ExpenseRecurrence {
  if (!Number.isFinite(amt) || amt < 0) throw new Error('Invalid expense amount');
  const interval = type === '2' ? 2 : type === '3' ? 3 : 1;
  if (type !== 'once' && type !== 'monthly' && type !== '2' && type !== '3') {
    throw new Error('Invalid expense recurrence');
  }
  const startMonth = getCalendarMonthIndex(startDate);
  const occurrences = type === 'once' ? 1 : typeof duration === 'number' && duration > 0
    ? Math.ceil(duration)
    : null;
  const endMonth = occurrences === null ? null : startMonth + (occurrences - 1) * interval;
  if (endMonth !== null && !Number.isSafeInteger(endMonth)) throw new Error('Invalid expense duration');
  return { startMonth, interval, endMonth, amount: amt };
}

export function suggestExpenseRecurrence(
  amts: number[],
  planStartDate: Date,
): { recurrence: ExpenseRecurrence; amountsDiffer: boolean } | null {
  const planStartMonth = getCalendarMonthIndex(planStartDate);
  const payments: number[] = [];
  amts.forEach((amount, index) => {
    if (!Number.isFinite(amount) || amount < 0) throw new Error('Invalid expense amount');
    if (amount > 0) payments.push(index);
  });
  if (payments.length === 0) return null;

  const first = payments[0];
  const last = payments[payments.length - 1];
  const gap = payments.length === 1 ? 1 : payments[1] - first;
  if (gap !== 1 && gap !== 2 && gap !== 3) return null;
  if (payments.some((index, i) => i > 0 && index - payments[i - 1] !== gap)) return null;

  const amount = amts[last];
  const endMonth = payments.length === 1 || last + gap < amts.length
    ? planStartMonth + last
    : null;
  return {
    recurrence: { startMonth: planStartMonth + first, interval: gap, endMonth, amount },
    amountsDiffer: payments.some(index => amts[index] !== amount),
  };
}

export function computeFixedExpenseAmts({
  start,
  type,
  amt,
  duration,
  totalMonths = 60
}: NewExpenseAmtsOptions): number[] {
  const hasLimit = typeof duration === 'number' && duration > 0;
  const interval = type === 'once' || type === 'monthly' ? 1 : parseInt(type, 10) || 1;

  return Array(totalMonths).fill(0).map((_, i) => {
    if (i < start) return 0;
    if (type === 'once') return i === start ? amt : 0;

    if ((i - start) % interval !== 0) return 0;

    if (hasLimit) {
      const occurrence = (i - start) / interval;
      if (occurrence >= (duration as number)) return 0;
    }

    return amt;
  });
}
