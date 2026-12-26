'use client';

import { useId, useState, type FormEvent } from 'react';
import { generateMonths } from '@/lib/hooks/useMonthSelection';
import type { getExpiredHistorySlots } from '@/lib/rollingWindow';

export default function ExpiredPlanRecovery({
  planStartDate,
  currentMonthOffset,
  history,
  salaryDay = planStartDate.getDate(),
  onConfirm,
  onCancel,
}: {
  planStartDate: Date;
  currentMonthOffset: number;
  history: ReturnType<typeof getExpiredHistorySlots>;
  salaryDay?: number;
  onConfirm: (openingSavings: number) => void;
  onCancel?: () => void;
}) {
  const titleId = useId();
  const inputId = useId();
  const [balance, setBalance] = useState('');
  const [error, setError] = useState('');
  const currentMonth = generateMonths(1, planStartDate, currentMonthOffset, salaryDay)[0];

  const confirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const amount = Number(balance);
    if (!balance.trim() || !Number.isFinite(amount) || amount < 0) {
      setError('Enter a non-negative savings balance.');
      return;
    }
    setError('');
    onConfirm(amount);
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form noValidate onSubmit={confirm} className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl bg-card p-6 shadow-xl">
        <h2 id={titleId} className="text-xl font-semibold">Recover your financial plan</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          Your saved plan ended before the current salary month. Review the recent history and enter the savings balance you had immediately before the current period.
        </p>
        <ul className="mt-4 space-y-1 text-sm">
          {history.map(slot => (
            <li key={slot.monthOffset} className="flex justify-between gap-4">
              <span>{generateMonths(1, planStartDate, slot.monthOffset, salaryDay)[0].name}</span>
              <span>{slot.status === 'saved' ? 'Saved' : 'Untracked'}</span>
            </li>
          ))}
        </ul>
        {history.some(slot => slot.status === 'untracked') && (
          <p className="mt-3 text-sm text-muted-foreground">Untracked months have no saved financial data and will be read-only.</p>
        )}
        <label htmlFor={inputId} className="mt-4 block text-sm font-semibold">
          Savings balance before {currentMonth.name} (SEK)
        </label>
        <input
          id={inputId}
          type="number"
          min="0"
          step="any"
          value={balance}
          onChange={event => { setBalance(event.target.value); setError(''); }}
          className="mt-2 w-full rounded-md border border-border bg-background p-2"
        />
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
        <button type="submit" className="mt-4 w-full rounded-lg bg-primary p-3 font-semibold text-white">
          Continue
        </button>
        {onCancel && <button type="button" onClick={onCancel} className="mt-2 w-full rounded-lg border border-border p-3 font-semibold">Cancel</button>}
      </form>
    </div>
  );
}
