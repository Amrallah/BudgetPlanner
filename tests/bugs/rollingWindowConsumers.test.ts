import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { computeBudgetIssues } from '@/lib/budgetBalance';
import { generateMonths } from '@/lib/hooks/useMonthSelection';
import { useTransactions } from '@/lib/hooks/useTransactions';
import { useVariableExpenses } from '@/lib/hooks/useVariableExpenses';
import { advanceSalaryMonth } from '@/lib/salaryRollover';
import { applySaveChanges } from '@/lib/saveChanges';
import { resolveMonthRange } from '@/lib/setBudgets';
import type { DataItem, FixedExpense, Transactions, VarExp } from '@/lib/types';

const makeData = (): DataItem[] => Array.from({ length: 66 }, () => ({
  inc: 300, prev: null, prevManual: false, save: 100, defSave: 100,
  extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
}));

const makeVarExp = (): VarExp => ({
  grocBudg: Array(66).fill(100), grocSpent: Array(66).fill(100),
  entBudg: Array(66).fill(100), entSpent: Array(66).fill(100),
});

describe('consumers of rolling plans', () => {
  it('validates budgets in the last month, not just the first 60', () => {
    const data = makeData();
    data[65].inc = 400;
    const result = computeBudgetIssues({
      data, varExp: makeVarExp(), fixed: [], months: generateMonths(66, new Date(2026, 0, 25)),
    });
    expect(result.issues).toHaveLength(1);
    expect(result.firstIssue?.idx).toBe(65);
  });

  it('allows salary rollover through the actual final month', () => {
    const data = makeData();
    const varExp = makeVarExp();
    const result = advanceSalaryMonth({ data, varExp, currentIdx: 64, choice: 'carryToSavings' });
    expect(result.status).toBe('ok');
    expect(result.nextIdx).toBe(65);
    expect(result.data[64].monthLocked).toBe(true);
    expect(advanceSalaryMonth({ data, varExp, currentIdx: 65, choice: 'carryToSavings' }).status).toBe('blocked');
  });

  it('does not truncate other expenses when an expense is deleted', () => {
    const fixed: FixedExpense[] = [
      { id: 1, name: 'Delete', amts: Array(66).fill(10), spent: Array(66).fill(false) },
      { id: 2, name: 'Keep', amts: Array(66).fill(20), spent: Array(66).fill(true) },
    ];
    const result = applySaveChanges({
      fixed, data: makeData(), applySavingsForward: null,
      pendingChanges: [{ type: 'delete', scope: 'forever', idx: 0, monthIdx: 0, split: { save: 0, groc: 0, ent: 0 } }],
    });
    expect(result.fixed[0].spent).toHaveLength(66);
    expect(result.fixed[0].spent[65]).toBe(true);
  });

  it('includes all remaining future months when setting budgets', () => {
    expect(resolveMonthRange({ mode: 'future', sel: 62, data: makeData() }).months).toEqual([62, 63, 64, 65]);
  });

  it('updates and clears variable expenses throughout the actual plan', () => {
    const { result } = renderHook(() => {
      const [expenses, setExpenses] = useState(makeVarExp);
      return useVariableExpenses(expenses, setExpenses);
    });
    act(() => result.current.updateGrocerySpending(65, 75));
    expect(result.current.varExp.grocSpent[65]).toBe(75);
    act(() => result.current.updateEntertainmentBudget(65, 125));
    expect(result.current.varExp.entBudg[65]).toBe(125);
    act(() => result.current.clearAllSpending());
    expect(result.current.varExp.grocSpent).toHaveLength(66);
    expect(result.current.varExp.grocSpent[65]).toBe(0);
    act(() => result.current.resetVariableExpenses());
    expect(result.current.varExp.entBudg).toHaveLength(66);
  });

  it('records and clears transactions throughout the actual plan', () => {
    const empty = (): Transactions => ({
      groc: Array.from({ length: 66 }, () => []),
      ent: Array.from({ length: 66 }, () => []),
      extra: Array.from({ length: 66 }, () => []),
    });
    const { result } = renderHook(() => {
      const [transactions, setTransactions] = useState(empty);
      return useTransactions(transactions, setTransactions);
    });
    act(() => result.current.addGroceryTransaction(65, 25, '2026-01-01'));
    expect(result.current.getTotalSpentForMonth(65).groc).toBe(25);
    act(() => result.current.addExtraAllocation(65, 1, 2, 3, '2026-01-01'));
    expect(result.current.getTotalExtraAllocatedForMonth(65)).toEqual({ groc: 1, ent: 2, save: 3 });
    act(() => result.current.clearAllTransactions());
    expect(result.current.transactions.groc).toHaveLength(66);
    expect(result.current.transactions.extra[65]).toEqual([]);
  });
});
