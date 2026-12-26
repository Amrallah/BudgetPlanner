'use client';

import { useState } from 'react';
import { getCalendarMonthIndex, suggestExpenseRecurrence } from '@/lib/newExpenseAmts';
import type { ExpenseRecurrence, FixedExpense } from '@/lib/types';

type Draft = {
  expenseIndex: number;
  mode: '' | 'none' | '1' | '2' | '3';
  amount: string;
  start: string;
  end: string;
  reviewed: boolean;
  suggested: boolean;
  amountsDiffer: boolean;
};

function monthInput(month: number): string {
  const year = Math.floor(month / 12);
  return `${String(year).padStart(4, '0')}-${String(month % 12 + 1).padStart(2, '0')}`;
}

function parseMonth(value: string): number | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value);
  return match ? Number(match[1]) * 12 + Number(match[2]) - 1 : null;
}

export default function LegacyRecurrenceReview({
  fixed,
  planStartDate,
  windowStartOffset,
  onConfirm,
  onCancel,
}: {
  fixed: FixedExpense[];
  planStartDate: Date;
  windowStartOffset: number;
  onConfirm: (fixed: FixedExpense[]) => void;
  onCancel?: () => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>(() => {
    const firstMonth = getCalendarMonthIndex(planStartDate) + windowStartOffset;
    const firstDate = new Date(Math.floor(firstMonth / 12), firstMonth % 12, 1);
    return fixed.flatMap((expense, expenseIndex) => {
      if (expense.recurrence) return [];
      const suggestion = suggestExpenseRecurrence(expense.amts, firstDate);
      return [{
        expenseIndex,
        mode: suggestion ? String(suggestion.recurrence.interval) as '1' | '2' | '3' : '',
        amount: suggestion ? String(suggestion.recurrence.amount) : '',
        start: suggestion ? monthInput(suggestion.recurrence.startMonth) : monthInput(firstMonth + expense.amts.length),
        end: suggestion?.recurrence.endMonth != null ? monthInput(suggestion.recurrence.endMonth) : '',
        reviewed: false,
        suggested: Boolean(suggestion),
        amountsDiffer: suggestion?.amountsDiffer ?? false,
      }];
    });
  });
  const [error, setError] = useState('');

  const updateDraft = (index: number, patch: Partial<Draft>) => {
    setDrafts(current => current.map((draft, i) => i === index ? { ...draft, ...patch, reviewed: false } : draft));
    setError('');
  };

  const confirm = () => {
    const updates = new Map<number, ExpenseRecurrence>();
    for (const draft of drafts) {
      const expense = fixed[draft.expenseIndex];
      if (!draft.mode) {
        setError(`Choose a schedule for ${expense.name}.`);
        return;
      }
      if (!draft.reviewed) {
        setError(`Please review and confirm the schedule for ${expense.name}.`);
        return;
      }
      if (draft.mode === 'none') {
        const lastMonth = getCalendarMonthIndex(planStartDate) + windowStartOffset + expense.amts.length - 1;
        updates.set(draft.expenseIndex, { startMonth: lastMonth, interval: 1, endMonth: lastMonth, amount: 0 });
        continue;
      }
      const startMonth = parseMonth(draft.start);
      const endMonth = draft.end ? parseMonth(draft.end) : null;
      const amount = Number(draft.amount);
      if (startMonth === null || (draft.end && endMonth === null) ||
          (endMonth !== null && endMonth < startMonth) ||
          !draft.amount.trim() || !Number.isFinite(amount) || amount <= 0) {
        setError(`Enter a valid amount and date range for ${expense.name}.`);
        return;
      }
      const interval = draft.mode === '1' ? 1 : draft.mode === '2' ? 2 : 3;
      updates.set(draft.expenseIndex, { startMonth, interval, endMonth, amount });
    }
    onConfirm(fixed.map((expense, index) => {
      const recurrence = updates.get(index);
      return recurrence ? { ...expense, recurrence } : expense;
    }));
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="recurrence-review-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl bg-card p-6 shadow-xl">
        <h2 id="recurrence-review-title" className="text-xl font-semibold">Review expense schedules</h2>
        <p className="mt-2 text-sm text-muted-foreground">Confirm how existing expenses should repeat in future months. Your recorded payments will not change.</p>
        {drafts.map((draft, index) => {
          const expense = fixed[draft.expenseIndex];
          return (
            <fieldset key={`${expense.id}-${draft.expenseIndex}`} aria-label={expense.name} className="mt-4 space-y-3 rounded-lg border border-border p-4">
              <legend className="font-semibold">{expense.name}</legend>
              <p className="text-sm text-muted-foreground">
                {draft.suggested ? 'Suggested from the saved payment history. Please check it.' : 'The saved history does not show a reliable schedule. Please choose one.'}
              </p>
              {draft.amountsDiffer && <p className="text-sm text-amber-700">Past amounts differ; the suggested amount is the last recorded payment.</p>}
              <label className="block text-sm">
                Schedule
                <select aria-label={`Schedule for ${expense.name}`} value={draft.mode} onChange={event => {
                  const mode = event.target.value;
                  if (mode === '' || mode === 'none' || mode === '1' || mode === '2' || mode === '3') updateDraft(index, { mode });
                }} className="mt-1 w-full rounded-md border border-border bg-background p-2">
                  <option value="">Choose a schedule</option>
                  <option value="none">No further payments</option>
                  <option value="1">Every month</option>
                  <option value="2">Every 2 months</option>
                  <option value="3">Every 3 months</option>
                </select>
              </label>
              {draft.mode !== '' && draft.mode !== 'none' && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <label className="text-sm">Amount
                    <input aria-label={`Amount for ${expense.name}`} type="number" min="0" value={draft.amount} onChange={event => updateDraft(index, { amount: event.target.value })} className="mt-1 w-full rounded-md border border-border bg-background p-2" />
                  </label>
                  <label className="text-sm">Starting month
                    <input aria-label={`Starting month for ${expense.name}`} type="month" value={draft.start} onChange={event => updateDraft(index, { start: event.target.value })} className="mt-1 w-full rounded-md border border-border bg-background p-2" />
                  </label>
                  <label className="text-sm">Ending month (optional)
                    <input aria-label={`Ending month for ${expense.name}`} type="month" value={draft.end} onChange={event => updateDraft(index, { end: event.target.value })} className="mt-1 w-full rounded-md border border-border bg-background p-2" />
                  </label>
                </div>
              )}
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={draft.reviewed} onChange={event => {
                  setDrafts(current => current.map((item, i) => i === index ? { ...item, reviewed: event.target.checked } : item));
                  setError('');
                }} />
                {`I reviewed ${expense.name}`}
              </label>
            </fieldset>
          );
        })}
        {error && <p role="alert" className="mt-4 text-sm text-red-600">{error}</p>}
        <button type="button" onClick={confirm} className="mt-4 w-full rounded-lg bg-primary p-3 font-semibold text-white">
          Confirm expense schedules
        </button>
        {onCancel && <button type="button" onClick={onCancel} className="mt-2 w-full rounded-lg border border-border p-3 font-semibold">Cancel</button>}
      </div>
    </div>
  );
}
