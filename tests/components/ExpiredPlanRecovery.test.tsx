import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ExpiredPlanRecovery from '@/components/ExpiredPlanRecovery';

const startDate = new Date(2026, 0, 31);
const history = [
  { monthOffset: 12, status: 'saved' as const, savedIndex: 2 },
  { monthOffset: 13, status: 'saved' as const, savedIndex: 3 },
  { monthOffset: 14, status: 'untracked' as const },
  { monthOffset: 15, status: 'untracked' as const },
  { monthOffset: 16, status: 'untracked' as const },
];

describe('expired plan recovery', () => {
  afterEach(cleanup);

  it('distinguishes preserved history from gaps without showing invented values', () => {
    render(<ExpiredPlanRecovery planStartDate={startDate} currentMonthOffset={17} history={history} onConfirm={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: /recover.*plan/i });
    expect(within(dialog).getAllByText('Saved')).toHaveLength(2);
    expect(within(dialog).getAllByText('Untracked')).toHaveLength(3);
    expect(within(dialog).getByText(/untracked.*read.only/i)).toBeTruthy();
    expect(within(dialog).getByLabelText(/savings balance.*before/i)).toHaveProperty('value', '');
  });

  it('requires an explicitly entered non-negative balance and accepts zero or decimals', () => {
    const onConfirm = vi.fn();
    render(<ExpiredPlanRecovery planStartDate={startDate} currentMonthOffset={17} history={history} onConfirm={onConfirm} />);
    const input = screen.getByLabelText(/savings balance.*before/i);
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(screen.getByRole('alert').textContent).toMatch(/savings/i);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '-1' } });
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/savings/i);

    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(onConfirm).toHaveBeenLastCalledWith(0);
    fireEvent.change(input, { target: { value: '125.75' } });
    fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    expect(onConfirm).toHaveBeenLastCalledWith(125.75);
  });

  it('allows cancelling recovery without submitting a balance', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<ExpiredPlanRecovery planStartDate={startDate} currentMonthOffset={17} history={history} onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
