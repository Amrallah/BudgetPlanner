'use client';

import { useId, useState, type FormEvent } from 'react';
import { generateMonths } from '@/lib/hooks/useMonthSelection';
import type { RollingMigrationCandidate } from '@/lib/rollingMigration';
import type { BudgetReview, ProjectionAdjustment } from '@/lib/rollingWindow';
import { validateFinancialDoc } from '@/lib/validators';

export function ProjectedBudgetReview({ review, startDate, salaryDay, onSubmit, onCancel }: {
  review: BudgetReview;
  startDate: Date;
  salaryDay: number;
  onSubmit: (adjustment: ProjectionAdjustment) => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const [income, setIncome] = useState(String(review.income));
  const [groceries, setGroceries] = useState(String(review.groceries));
  const [entertainment, setEntertainment] = useState(String(review.entertainment));
  const [error, setError] = useState('');
  const month = generateMonths(1, startDate, review.monthOffset, salaryDay)[0];

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const values = [income, groceries, entertainment];
    if (values.some(value => !value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0)) {
      setError('Enter non-negative amounts for all projected values.');
      return;
    }
    onSubmit({
      monthOffset: review.monthOffset,
      income: Number(income),
      groceries: Number(groceries),
      entertainment: Number(entertainment),
    });
  };

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <form noValidate onSubmit={submit} className="w-full max-w-lg rounded-xl bg-card p-6 shadow-xl">
        <h2 id={titleId} className="text-xl font-semibold">Review projected shortfall</h2>
        <p className="mt-2 text-sm">{month.name} has a projected shortfall of {review.shortfall.toFixed(2)} SEK.</p>
        <p className="mt-2 text-sm">Changes apply from this projected month onward. Saved months are not changed.</p>
        {([
          ['Projected income', income, setIncome],
          ['Projected groceries budget', groceries, setGroceries],
          ['Projected entertainment budget', entertainment, setEntertainment],
        ] as const).map(([label, value, setValue]) => (
          <label key={label} className="mt-3 block text-sm font-semibold">
            {label} (SEK)
            <input type="number" min="0" step="any" value={value}
              onChange={event => { setValue(event.target.value); setError(''); }}
              className="mt-1 block w-full rounded-md border border-border bg-background p-2" />
          </label>
        ))}
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onCancel} className="rounded-lg border border-border px-4 py-2">Cancel</button>
          <button type="submit" className="rounded-lg bg-primary px-4 py-2 text-white">Preview adjustment</button>
        </div>
      </form>
    </div>
  );
}

export function ProjectedBudgetPreview({ plan, adjustments, onConfirm, onRestart, onCancel }: {
  plan: RollingMigrationCandidate;
  adjustments: ProjectionAdjustment[];
  onConfirm: () => void;
  onRestart: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const saved = validateFinancialDoc(plan, plan.data.length).value;
  const start = new Date(`${plan.startDate}T00:00:00`);
  const months = generateMonths(plan.data.length, start, plan.windowStartOffset, plan.salaryDay);
  const first = adjustments[0].monthOffset - plan.windowStartOffset;
  const amount = (value: number) => value.toFixed(2);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl bg-card p-6 shadow-xl">
        <h2 id={titleId} className="text-xl font-semibold">Review projected budgets</h2>
        <p className="mt-2 text-sm">These projected values start at the first adjustment. No saved history is changed.</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr><th>Month</th><th>Income</th><th>Fixed expenses</th><th>Groceries</th><th>Entertainment</th><th>Savings</th></tr></thead>
            <tbody>{months.slice(first).map((month, position) => {
              const index = first + position;
              return <tr key={month.date.toISOString()}>
                <td>{month.name}</td>
                <td>{amount(saved.data[index].inc)}</td>
                <td>{amount(saved.fixed.reduce((total, expense) => total + expense.amts[index], 0))}</td>
                <td>{amount(saved.varExp.grocBudg[index])}</td>
                <td>{amount(saved.varExp.entBudg[index])}</td>
                <td>{amount(saved.data[index].save)}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={onCancel} className="rounded-lg border border-border px-4 py-2">Cancel</button>
          <button type="button" onClick={onRestart} className="rounded-lg border border-border px-4 py-2">Change adjustments</button>
          <button type="button" onClick={onConfirm} className="rounded-lg bg-primary px-4 py-2 text-white">Confirm projected budgets</button>
        </div>
      </div>
    </div>
  );
}
