import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HistoricalRolloverReview from '@/components/HistoricalRolloverReview';
import { generateMonths } from '@/lib/hooks/useMonthSelection';
import type { DataItem, VarExp } from '@/lib/types';

function fixture() {
  const data: DataItem[] = Array.from({ length: 8 }, () => ({
    inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
    extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
  }));
  const varExp: VarExp = {
    grocBudg: Array(8).fill(100), grocSpent: Array(8).fill(100),
    entBudg: Array(8).fill(100), entSpent: Array(8).fill(100),
  };
  varExp.grocSpent[0] = 50;
  return { data, varExp, fixed: [], months: generateMonths(8, new Date(2026, 0, 25)), savingsStartIndex: 0, dropCount: 2 };
}

describe('historical rollover review', () => {
  afterEach(cleanup);

  it('requires an allocation and explicit confirmation after showing the resulting balances', () => {
    const props = fixture();
    const onConfirm = vi.fn();
    render(<HistoricalRolloverReview {...props} onConfirm={onConfirm} onCancel={() => {}} />);
    expect(screen.getByText(/groceries.*50\.00/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /confirm reviewed rollovers/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /carry to savings/i }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText(/review recalculated balances/i)).toBeTruthy();
    const table = screen.getByRole('table');
    expect(within(table).getAllByText(/50\.00/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /confirm reviewed rollovers/i }));
    expect(onConfirm).toHaveBeenCalledWith([{ currentIdx: 0, choice: 'carryToSavings' }]);
    expect(props.data[0].monthLocked).toBeUndefined();
  });

  it('requests a newly created subsequent rollover when carrying to budgets', () => {
    const props = fixture();
    render(<HistoricalRolloverReview {...props} onConfirm={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /carry to budgets/i }));
    expect(screen.getByText(/groceries.*50\.00/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /confirm reviewed rollovers/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /carry to savings/i }));
    expect(screen.getByRole('button', { name: /confirm reviewed rollovers/i })).toBeTruthy();
  });

  it('lets the user restart the review without saving', () => {
    const onConfirm = vi.fn();
    render(<HistoricalRolloverReview {...fixture()} onConfirm={onConfirm} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /carry to savings/i }));
    fireEvent.click(screen.getByRole('button', { name: /restart review/i }));
    expect(screen.getByRole('button', { name: /carry to budgets/i })).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('lets the user acknowledge the final rollover without adding it to the opening balance', () => {
    const props = fixture();
    props.data.forEach(month => { month.monthLocked = true; });
    props.data[7].monthLocked = false;
    props.varExp.grocSpent[7] = 50;
    const onConfirm = vi.fn();
    render(<HistoricalRolloverReview {...props} expired={{ currentMonthOffset: 10, openingSavings: 500 }} onConfirm={onConfirm} onCancel={() => {}} />);
    expect(screen.getByText(/following month.*untracked/i)).toBeTruthy();
    expect(screen.getByText(/opening balance.*500\.00/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /carry to savings/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /use confirmed opening balance/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm reviewed rollovers/i }));
    expect(onConfirm).toHaveBeenCalledWith([{ currentIdx: 7, choice: 'openingBalance' }]);
  });

  it('uses the rolling window offset when reviewing an expired trimmed plan', () => {
    const props = fixture();
    props.data.forEach(month => { month.monthLocked = true; });
    props.data[6].monthLocked = false;
    props.varExp.grocSpent[6] = 50;
    props.data[7].monthLocked = false;
    props.varExp.grocSpent[7] = 50;
    render(<HistoricalRolloverReview {...props} windowStartOffset={12} expired={{ currentMonthOffset: 22, openingSavings: 500 }} onConfirm={() => {}} onCancel={() => {}} />);
    expect(screen.getByText(/following month.*untracked/i)).toBeTruthy();
  });
});
