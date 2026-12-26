import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import LegacyRecurrenceReview from '@/components/LegacyRecurrenceReview';
import type { FixedExpense } from '@/lib/types';

const startDate = new Date(2026, 0, 25);
const makeExpense = (amts: number[]): FixedExpense => ({
  id: 1, name: 'Insurance', amts, spent: amts.map(() => false),
});

describe('legacy recurring expense review', () => {
  it('allows cancelling without confirming a schedule', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<LegacyRecurrenceReview fixed={[makeExpense([100, 100, 100])]} planStartDate={startDate} windowStartOffset={0} onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('requires explicit confirmation before applying the suggested schedule', () => {
    const expense = makeExpense([100, 0, 100, 0, 100, 0]);
    const onConfirm = vi.fn();
    render(<LegacyRecurrenceReview fixed={[expense]} planStartDate={startDate} windowStartOffset={0} onConfirm={onConfirm} />);
    expect(screen.getByText(/suggested/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/review/i);

    fireEvent.click(screen.getByLabelText('I reviewed Insurance'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onConfirm.mock.calls[0][0][0].recurrence).toEqual({
      startMonth: 2026 * 12, interval: 2, endMonth: null, amount: 100,
    });
    expect(expense.recurrence).toBeUndefined();
  });

  it('requires an explicit choice for irregular history and accepts a corrected schedule', () => {
    const onConfirm = vi.fn();
    render(<LegacyRecurrenceReview fixed={[makeExpense([100, 0, 100, 100, 0, 0])]} planStartDate={startDate} windowStartOffset={0} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByLabelText('I reviewed Insurance'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/choose/i);

    fireEvent.change(screen.getByLabelText('Schedule for Insurance'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Amount for Insurance'), { target: { value: '125' } });
    fireEvent.change(screen.getByLabelText('Starting month for Insurance'), { target: { value: '2026-07' } });
    fireEvent.change(screen.getByLabelText('Ending month for Insurance'), { target: { value: '2027-01' } });
    fireEvent.click(screen.getByLabelText('I reviewed Insurance'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    expect(onConfirm.mock.calls[0][0][0].recurrence).toEqual({
      startMonth: 2026 * 12 + 6, interval: 3, endMonth: 2027 * 12, amount: 125,
    });
  });

  it('can confirm no further payments and keeps already-reviewed expenses unchanged', () => {
    const existing = { ...makeExpense([20, 20, 20]), id: 2, name: 'Rent', recurrence: {
      startMonth: 2026 * 12, interval: 1 as const, endMonth: null, amount: 20,
    } };
    const onConfirm = vi.fn();
    render(<LegacyRecurrenceReview fixed={[makeExpense([30, 0, 0]), existing]} planStartDate={startDate} windowStartOffset={2} onConfirm={onConfirm} />);
    const group = screen.getByRole('group', { name: 'Insurance' });
    fireEvent.change(within(group).getByLabelText('Schedule for Insurance'), { target: { value: 'none' } });
    fireEvent.click(within(group).getByLabelText('I reviewed Insurance'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    const result = onConfirm.mock.calls[0][0] as FixedExpense[];
    expect(result[0].recurrence?.endMonth).toBe(2026 * 12 + 4);
    expect(result[1]).toEqual(existing);
  });

  it('requires renewed review after a change and rejects an ending month before the start', () => {
    const onConfirm = vi.fn();
    render(<LegacyRecurrenceReview fixed={[makeExpense([100, 100, 100])]} planStartDate={startDate} windowStartOffset={0} onConfirm={onConfirm} />);
    fireEvent.click(screen.getByLabelText('I reviewed Insurance'));
    fireEvent.change(screen.getByLabelText('Starting month for Insurance'), { target: { value: '2027-01' } });
    fireEvent.change(screen.getByLabelText('Ending month for Insurance'), { target: { value: '2026-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/review/i);
    fireEvent.click(screen.getByLabelText('I reviewed Insurance'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/valid amount and date range/i);
  });
});
