'use client';

import { useId, useState } from 'react';
import { calculateMonthly } from '@/lib/calc';
import { previewHistoricalRollover, previewUntrackedDestinationRollover, type HistoricalRolloverDecision } from '@/lib/historicalRollover';
import { findExpiredRolloversRequiringReview, findRolloversRequiringReview } from '@/lib/rollingWindow';
import type { DataItem, FixedExpense, MonthItem, VarExp } from '@/lib/types';

export default function HistoricalRolloverReview({
  data, varExp, fixed, months, savingsStartIndex, dropCount, windowStartOffset = 0, expired, onConfirm, onCancel,
}: {
  data: DataItem[];
  varExp: VarExp;
  fixed: FixedExpense[];
  months: MonthItem[];
  savingsStartIndex: number;
  dropCount: number;
  windowStartOffset?: number;
  expired?: { currentMonthOffset: number; openingSavings: number };
  onConfirm: (decisions: HistoricalRolloverDecision[]) => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const [preview, setPreview] = useState({ data, varExp, decisions: [] as HistoricalRolloverDecision[] });
  const [error, setError] = useState('');
  const emptyMonths = () => Array.from({ length: data.length }, () => []);
  const pending = expired
    ? findExpiredRolloversRequiringReview({
        data: preview.data, varExp: preview.varExp, fixed, savingsStartIndex, windowStartOffset,
        transactions: { groc: emptyMonths(), ent: emptyMonths(), extra: emptyMonths() },
      }, expired.currentMonthOffset)[0]
    : findRolloversRequiringReview(preview.data, preview.varExp, dropCount)[0];

  const choose = (choice: HistoricalRolloverDecision['choice']) => {
    if (!pending) return;
    try {
      const next = choice === 'openingBalance'
        ? previewUntrackedDestinationRollover(preview.data, preview.varExp, pending.sourceIndex)
        : previewHistoricalRollover({
            data: preview.data, varExp: preview.varExp, currentIdx: pending.sourceIndex, choice, savingsStartIndex,
          });
      setPreview({ ...next, decisions: [...preview.decisions, { currentIdx: pending.sourceIndex, choice }] });
      setError('');
    } catch (err) {
      console.error('Failed to preview a historical rollover', err);
      setError(err instanceof Error ? err.message : 'Could not preview this rollover.');
    }
  };

  const before = calculateMonthly({ data, varExp, fixed, months, includePreviousSavingsFrom: savingsStartIndex }).items;
  const after = calculateMonthly({ data: preview.data, varExp: preview.varExp, fixed, months, includePreviousSavingsFrom: savingsStartIndex }).items;
  const changed = before.flatMap((original, index) => {
    const updated = after[index];
    return [original.totSave - updated.totSave, original.grocBudg - updated.grocBudg,
      original.entBudg - updated.entBudg, original.bal - updated.bal].some(value => Math.abs(value) > 0.001)
      ? [{ original, updated }] : [];
  });
  const amount = (value: number) => value.toFixed(2);

  return (
    <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl bg-card p-6 shadow-xl">
        <h2 id={titleId} className="text-xl font-semibold">Review historical rollovers</h2>
        <p className="mt-2 text-sm text-muted-foreground">Recorded spending and transactions will be preserved. Nothing is saved during this review.</p>
        {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
        {pending ? (
          <div className="mt-4">
            <p className="font-semibold">
              {months[pending.sourceIndex].name}
              {pending.destinationIndex < months.length ? ` to ${months[pending.destinationIndex].name}` : ' — following month is untracked'}
            </p>
            <p className="text-sm">Groceries remaining: {amount(pending.grocRemaining)} SEK</p>
            <p className="text-sm">Entertainment remaining: {amount(pending.entRemaining)} SEK</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {pending.destinationIndex === data.length && expired ? (
                <>
                  <p className="w-full text-sm">Your opening balance of {amount(expired.openingSavings)} SEK is authoritative. This amount will not be added again.</p>
                  <button type="button" onClick={() => choose('openingBalance')} className="rounded-lg bg-primary px-4 py-2 text-white">Use confirmed opening balance</button>
                </>
              ) : (
                <>
                  <button type="button" onClick={() => choose('carryToSavings')} className="rounded-lg bg-primary px-4 py-2 text-white">Carry to savings</button>
                  <button type="button" onClick={() => choose('carryToBudgets')} className="rounded-lg bg-primary px-4 py-2 text-white">Carry to budgets</button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4">
            <h3 className="font-semibold">Review recalculated balances</h3>
            <p className="mt-1 text-sm">Each value shows the original amount followed by the previewed amount in SEK.</p>
            {changed.length === 0 ? <p className="mt-2 text-sm">No displayed balances changed.</p> : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr><th>Month</th><th>Savings</th><th>Groceries budget</th><th>Entertainment budget</th><th>Balance</th></tr></thead>
                  <tbody>{changed.map(({ original, updated }) => (
                    <tr key={original.date.toISOString()}>
                      <td>{original.month}</td>
                      <td>{amount(original.totSave)} → {amount(updated.totSave)}</td>
                      <td>{amount(original.grocBudg)} → {amount(updated.grocBudg)}</td>
                      <td>{amount(original.entBudg)} → {amount(updated.entBudg)}</td>
                      <td>{amount(original.bal)} → {amount(updated.bal)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <button type="button" onClick={() => onConfirm(preview.decisions)} className="mt-4 rounded-lg bg-primary px-4 py-2 text-white">Confirm reviewed rollovers</button>
          </div>
        )}
        {preview.decisions.length > 0 && <button type="button" onClick={() => { setPreview({ data, varExp, decisions: [] }); setError(''); }} className="mt-4 block rounded-lg border border-border px-4 py-2">Restart review</button>}
        <button type="button" onClick={onCancel} className="mt-4 block rounded-lg border border-border px-4 py-2">Cancel</button>
      </div>
    </div>
  );
}
