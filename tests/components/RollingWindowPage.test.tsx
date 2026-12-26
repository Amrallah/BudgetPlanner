import React, { useCallback, useEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataItem, FixedExpense, Transactions, VarExp } from '@/lib/types';

const monthSelection = vi.hoisted(() => vi.fn());
vi.mock('@/components/AuthProvider', () => ({
  useAuth: () => ({ user: { uid: testUid, email: 'test@example.invalid' }, loading: false }),
}));
vi.mock('@/components/ThemeToggle', () => ({ default: () => null }));
vi.mock('@/components/AnalyticsSection', () => ({ default: () => null }));
vi.mock('@/components/UtilityCardsRow', () => ({ default: () => null }));
vi.mock('@/components/RollingMigrationFlow', () => ({
  default: ({ onCancel }: { onCancel: () => void }) => <button onClick={onCancel}>Defer migration</button>,
}));
vi.mock('@/components/RollingPlanLifecycle', () => ({
  default: ({ snapshot, onComplete, onCancel }: {
    snapshot: object; onComplete: (snapshot: object) => void; onCancel: () => void;
  }) => {
    latestLifecycleComplete = onComplete;
    return <div><button onClick={() => onComplete(snapshot)}>Finish rolling check</button><button onClick={onCancel}>Defer rolling review</button></div>;
  },
}));
vi.mock('@/lib/hooks/useFinancialState', () => ({ useFinancialState: () => useFixtureFinancialState() }));
vi.mock('@/lib/hooks/useBudgetValidation', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/hooks/useBudgetValidation')>();
  return {
    ...actual,
    useBudgetValidation: (params: Parameters<typeof actual.useBudgetValidation>[0]) => {
      const validation = actual.useBudgetValidation(params);
      if (!simulateBudgetIssue) return validation;
      return {
        ...validation,
        checkForIssues: (options?: Parameters<typeof validation.checkForIssues>[0]) =>
          options?.dataOverride?.[64].save === 700
            ? { issues: [] }
            : { issues: ['Budget exceeds available balance'], firstIssue: {
              idx: 64, saveTotal: 750, grocTotal: 100, entTotal: 100, deficit: 50, available: 900,
            } },
        validateBudgetBalance: () => ({ valid: false, availableBudget: 900, deficit: 50, message: 'Budget exceeds available balance' }),
        evaluateManualRebalance: () => ({ valid: true, available: 900, total: 900 }),
      };
    },
  };
});
vi.mock('@/lib/hooks/useMonthSelection', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/hooks/useMonthSelection')>();
  const months = actual.generateMonths(66, new Date(2026, 0, 25));
  return {
    ...actual,
    useMonthSelection: (options: unknown) => {
      monthSelection(options);
      const [sel, setSel] = useState(initialSelectedMonth);
      return { months, sel, setSel, currentIndex: 64 };
    },
  };
});

import FinancialPlanner from '@/app/page';

let latestData: DataItem[] = [];
let latestFixed: FixedExpense[] = [];
let latestVarExp: VarExp;
let startEmpty = false;
let initialExpense = false;
let selectedUntracked = false;
let loadError: string | null = null;
let gapIndex: number | null = null;
let initialSelectedMonth = 64;
let initialConflict = false;
let planKind: 'legacy' | 'rolling' = 'legacy';
let testUid = 'rolling-user';
let loadedPlanKind: 'legacy' | 'rolling' | 'new' | null = null;
const rollingSnapshot = { data: () => ({}) };
let simulateBudgetIssue = false;
let latestLifecycleComplete: (snapshot: object) => void;
const saveHandler = vi.fn(async (_overrides?: { data?: DataItem[]; fixed?: FixedExpense[]; varExp?: VarExp }) => ({ success: true, error: '' }));
const resetHandler = vi.fn(async (_salaryDay: number, _confirmed: boolean) => ({ success: true, error: '' }));

function useFixtureFinancialState() {
  const [data, setData] = useState<DataItem[]>(() => Array.from({ length: 66 }, (_, i) => i === gapIndex ? {
    inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
    grocBonus: 0, entBonus: 0, rolloverProcessed: true, monthLocked: true, entBudgLocked: true, untracked: true,
  } : {
    inc: startEmpty ? 0 : 1000, baseSalary: startEmpty ? 0 : 1000,
    prev: 0, prevManual: true, save: startEmpty ? 0 : 800, defSave: startEmpty ? 0 : 800,
    extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
    ...(selectedUntracked && i === 64 ? { untracked: true, monthLocked: true } : {}),
  }));
  const [fixed, setFixed] = useState<FixedExpense[]>(() => initialExpense ? [{
    id: 1,
    name: 'Existing bill',
    amts: Array.from({ length: 66 }, (_, i) => i >= 63 ? 50 : 0),
    spent: Array(66).fill(false),
    recurrence: { startMonth: 2026 * 12 + 66, interval: 1, endMonth: null, amount: 50 },
  }] : []);
  const [varExp, setVarExp] = useState<VarExp>(() => ({
    grocBudg: Array.from({ length: 66 }, (_, i) => i === gapIndex ? 0 : 100),
    grocSpent: Array.from({ length: 66 }, (_, i) => i === gapIndex ? 0 : 100),
    entBudg: Array.from({ length: 66 }, (_, i) => i === gapIndex ? 0 : 100),
    entSpent: Array.from({ length: 66 }, (_, i) => i === gapIndex ? 0 : 100),
  }));
  const [transactions, setTransactions] = useState<Transactions>(() => ({
    groc: Array.from({ length: 66 }, () => []),
    ent: Array.from({ length: 66 }, () => []),
    extra: Array.from({ length: 66 }, () => []),
  }));
  const [autoRollover, setAutoRollover] = useState(false);
  const [salaryDay, setSalaryDay] = useState(25);
  const [saveConflict, setSaveConflict] = useState(initialConflict);
  const [planStartDate] = useState(() => new Date(2026, 0, 25));
  const saveData = useCallback(async (overrides?: { data?: DataItem[]; fixed?: FixedExpense[]; varExp?: VarExp }) => saveHandler(overrides), []);
  const resetPlanAnchor = useCallback(() => {}, []);
  useEffect(() => {
    latestData = data;
    latestFixed = fixed;
    latestVarExp = varExp;
  }, [data, fixed, varExp]);
  return {
    data, setData, fixed, setFixed, varExp, setVarExp, transactions, setTransactions,
    autoRollover, setAutoRollover, salaryDay, setSalaryDay, saveConflict, setSaveConflict,
    planStartDate, windowStartOffset: 3, savingsStartIndex: 0, resetPlanAnchor, resetRollingData: resetHandler,
    hydrated: true, lastSaved: null, saveData, loadError, planKind, loadedPlanKind,
    rollingSnapshot: planKind === 'rolling' ? rollingSnapshot : null,
  };
}

describe('planner with 66 months', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    startEmpty = false;
    initialExpense = false;
    selectedUntracked = false;
    loadError = null;
    gapIndex = null;
    initialSelectedMonth = 64;
    initialConflict = false;
    planKind = 'legacy';
    testUid = 'rolling-user';
    loadedPlanKind = null;
    simulateBudgetIssue = false;
    saveHandler.mockReset().mockResolvedValue({ success: true, error: '' });
    resetHandler.mockReset().mockResolvedValue({ success: true, error: '' });
    vi.unstubAllEnvs();
  });

  it('keeps migration disabled by default', async () => {
    loadedPlanKind = 'legacy';
    render(<FinancialPlanner />);
    expect(await screen.findByRole('button', { name: 'Add Expense' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Defer migration' })).toBeNull();
  });

  it('offers migration before opening an existing legacy plan when enabled', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    loadedPlanKind = 'legacy';
    render(<FinancialPlanner />);
    expect(await screen.findByRole('button', { name: 'Defer migration' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Expense' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Defer migration' }));
    expect(await screen.findByRole('button', { name: 'Add Expense' })).toBeTruthy();
  });

  it('checks a rolling plan before allowing edits and can defer review safely', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    render(<FinancialPlanner />);
    expect(await screen.findByRole('button', { name: 'Finish rolling check' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Expense' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Defer rolling review' }));
    expect(screen.queryByRole('button', { name: 'Add Expense' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /resume review/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish rolling check' }));
    expect(await screen.findByRole('button', { name: 'Add Expense' })).toBeTruthy();
  });

  it('rechecks the plan when switching away and back to the same user', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    const rendered = render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    expect(await screen.findByRole('button', { name: 'Add Expense' })).toBeTruthy();
    testUid = 'other-user';
    rendered.rerender(<FinancialPlanner />);
    expect(await screen.findByRole('button', { name: 'Finish rolling check' })).toBeTruthy();
    testUid = 'rolling-user';
    rendered.rerender(<FinancialPlanner />);
    expect(await screen.findByRole('button', { name: 'Finish rolling check' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Expense' })).toBeNull();
  });

  it('ignores a late rolling completion from a previous user session', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    const rendered = render(<FinancialPlanner />);
    await screen.findByRole('button', { name: 'Finish rolling check' });
    const oldComplete = latestLifecycleComplete;
    testUid = 'other-user';
    rendered.rerender(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    expect(await screen.findByRole('button', { name: 'Add Expense' })).toBeTruthy();
    act(() => oldComplete({}));
    expect(screen.getByRole('button', { name: 'Add Expense' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Finish rolling check' })).toBeNull();
  });

  it('checks the rolling window after a saved manual salary advancement', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start new salary month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & start' }));
    await waitFor(() => expect(saveHandler).toHaveBeenCalledOnce());
    expect(await screen.findByRole('button', { name: 'Finish rolling check' })).toBeTruthy();
  });

  it('waits for other unsaved changes before checking after manual advancement', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    fireEvent.click(await screen.findByTitle('Update your salary'));
    fireEvent.change(screen.getByLabelText('New salary amount'), { target: { value: '1100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const salaryDialog = await screen.findByRole('dialog');
    fireEvent.change(within(salaryDialog).getAllByPlaceholderText('0')[2], { target: { value: '100' } });
    fireEvent.click(within(salaryDialog).getByRole('button', { name: 'Apply Salary Change Split' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start new salary month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & start' }));
    await waitFor(() => expect(saveHandler).toHaveBeenCalledOnce());
    expect(screen.queryByRole('button', { name: 'Finish rolling check' })).toBeNull();
    expect(screen.getByText(/save.*remaining changes.*rolling window/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('button', { name: 'Finish rolling check' })).toBeTruthy();
  });

  it('does not discard an unfinished expense draft when advancing the salary month', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Add Expense' }));
    fireEvent.change(screen.getByPlaceholderText('Expense Name'), { target: { value: 'Draft bill' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start new salary month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & start' }));
    expect(await screen.findByText(/finish or clear.*expense draft/i)).toBeTruthy();
    expect(saveHandler).not.toHaveBeenCalled();
    expect((screen.getByPlaceholderText('Expense Name') as HTMLInputElement).value).toBe('Draft bill');
  });

  it('does not discard a transaction amount awaiting confirmation', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    const transactionInput = screen.getAllByPlaceholderText('Add transaction amount')[0] as HTMLInputElement;
    fireEvent.change(transactionInput, { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start new salary month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & start' }));
    expect(await screen.findByText(/finish or clear.*transaction draft/i)).toBeTruthy();
    expect(saveHandler).not.toHaveBeenCalled();
    expect(transactionInput.value).toBe('40');
  });

  it('prevents new edits while a manual advancement is being saved', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    let finishSave!: (value: { success: boolean; error: string }) => void;
    saveHandler.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Start new salary month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & start' }));
    expect(await screen.findByText(/saving the new salary month/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Expense' })).toBeNull();
    await act(async () => finishSave({ success: true, error: '' }));
    expect(await screen.findByRole('button', { name: 'Finish rolling check' })).toBeTruthy();
  });

  it('preserves new expense drafts until deferred rolling cleanup can proceed safely', async () => {
    vi.stubEnv('NEXT_PUBLIC_ROLLING_PLANS', 'true');
    planKind = 'rolling';
    loadedPlanKind = 'rolling';
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Finish rolling check' }));
    fireEvent.click(await screen.findByTitle('Update your salary'));
    fireEvent.change(screen.getByLabelText('New salary amount'), { target: { value: '1100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const salaryDialog = await screen.findByRole('dialog');
    fireEvent.change(within(salaryDialog).getAllByPlaceholderText('0')[2], { target: { value: '100' } });
    fireEvent.click(within(salaryDialog).getByRole('button', { name: 'Apply Salary Change Split' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start new salary month' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm & start' }));
    await screen.findByText(/save.*remaining changes.*rolling window/i);
    fireEvent.click(screen.getByRole('button', { name: 'Add Expense' }));
    fireEvent.change(screen.getByPlaceholderText('Expense Name'), { target: { value: 'Draft bill' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/finish or clear.*expense draft/i)).toBeTruthy();
    expect(saveHandler).toHaveBeenCalledOnce();
    expect((screen.getByPlaceholderText('Expense Name') as HTMLInputElement).value).toBe('Draft bill');
  });

  it('can advance from month 65 to the actual last month', async () => {
    render(<FinancialPlanner />);
    const advance = await screen.findByRole('button', { name: 'Start new salary month' }) as HTMLButtonElement;
    expect(advance.disabled).toBe(false);
    fireEvent.click(advance);
    const confirm = screen.getByRole('button', { name: 'Confirm & start' });
    fireEvent.click(confirm);
    await waitFor(() => expect((screen.getByLabelText('Quick month select') as HTMLSelectElement).value).toBe('65'));
    expect((screen.getByRole('button', { name: 'Start new salary month' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('passes the plan length and original-anchor offset to month selection', async () => {
    render(<FinancialPlanner />);
    await screen.findByLabelText('Quick month select');
    expect(monthSelection).toHaveBeenLastCalledWith({
      count: 66, startDate: new Date(2026, 0, 25), offset: 3, salaryDay: 25,
    });
  });

  it('shows no financial values or editing controls for an untracked month', async () => {
    selectedUntracked = true;
    render(<FinancialPlanner />);
    expect(await screen.findByText(/untracked month/i)).toBeTruthy();
    expect(screen.getByText(/no financial data.*saved/i)).toBeTruthy();
    expect(screen.getByLabelText('Quick month select')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add Expense' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Quick month select'), { target: { value: '65' } });
    expect(await screen.findByRole('button', { name: 'Add Expense' })).toBeTruthy();
  });

  it('blocks the planner and setup if loading the saved plan fails', async () => {
    loadError = 'Read failed';
    startEmpty = true;
    render(<FinancialPlanner />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not load.*financial data/i);
    expect(screen.queryByText('Financial Setup')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('does not offer an unsafe force save for a conflicting rolling plan', async () => {
    initialConflict = true;
    planKind = 'rolling';
    render(<FinancialPlanner />);
    expect(await screen.findByText(/save conflict detected/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Force' })).toBeNull();
  });

  it('reports a failed conflict save instead of silently ignoring it', async () => {
    initialConflict = true;
    saveHandler.mockResolvedValue({ success: false, error: 'Offline' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Force' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/offline/i);
    expect(screen.getByText(/save conflict detected/i)).toBeTruthy();
  });

  it('applies setup salary, budgets, and fixed expenses across the full plan', async () => {
    startEmpty = true;
    render(<FinancialPlanner />);
    const heading = await screen.findByText('Financial Setup');
    const setup = heading.parentElement?.parentElement;
    if (!setup) throw new Error('Setup form not found');
    const form = within(setup);

    fireEvent.click(form.getByRole('button', { name: 'Next' }));
    fireEvent.change(form.getByPlaceholderText('0'), { target: { value: '1000' } });
    fireEvent.click(form.getByLabelText('Apply to all months'));
    fireEvent.click(form.getByRole('button', { name: 'Next' }));
    fireEvent.click(form.getByRole('button', { name: 'Next' }));
    fireEvent.change(form.getByPlaceholderText('e.g., Rent'), { target: { value: 'Rent' } });
    fireEvent.change(form.getByPlaceholderText('0'), { target: { value: '200' } });
    fireEvent.click(form.getByRole('button', { name: 'Add Expense' }));
    fireEvent.click(form.getByRole('button', { name: 'Next' }));
    const budgetInputs = form.getAllByPlaceholderText('0');
    fireEvent.change(budgetInputs[0], { target: { value: '600' } });
    fireEvent.change(budgetInputs[1], { target: { value: '100' } });
    fireEvent.change(budgetInputs[2], { target: { value: '100' } });
    fireEvent.click(form.getByLabelText('Apply to all months'));
    fireEvent.click(form.getByRole('button', { name: 'Complete Setup' }));

    await waitFor(() => expect(latestFixed).toHaveLength(1));
    expect(latestData[65].inc).toBe(1000);
    expect(latestData[65].save).toBe(600);
    expect(latestVarExp.grocBudg[65]).toBe(100);
    expect(latestFixed[0].amts[65]).toBe(200);
    expect(latestFixed[0].spent).toHaveLength(66);
  });

  it('keeps the existing rolling anchor fixed when setup opens for an empty plan', async () => {
    startEmpty = true;
    planKind = 'rolling';
    render(<FinancialPlanner />);
    const heading = await screen.findByText('Financial Setup');
    const setup = heading.parentElement?.parentElement;
    if (!setup) throw new Error('Setup form not found');
    const form = within(setup);
    fireEvent.click(form.getByRole('button', { name: 'Next' }));
    expect((form.getByDisplayValue('25') as HTMLInputElement).disabled).toBe(true);
    expect(form.getByText(/salary day.*reset/i)).toBeTruthy();
  });

  it('requires a new salary day and protected confirmation to delete a rolling plan', async () => {
    planKind = 'rolling';
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: /delete all/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm' }));
    const reset = await screen.findByRole('dialog', { name: /reset rolling plan/i });
    expect(resetHandler).not.toHaveBeenCalled();
    fireEvent.change(within(reset).getByLabelText(/new salary day/i), { target: { value: '31' } });
    fireEvent.click(within(reset).getByRole('button', { name: /delete and start fresh/i }));
    await waitFor(() => expect(resetHandler).toHaveBeenCalledWith(31, true));
    expect(latestData[64].inc).toBe(1000);
  });

  it('reports a failed rolling reset without clearing the existing plan', async () => {
    planKind = 'rolling';
    resetHandler.mockResolvedValue({ success: false, error: 'Offline' });
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: /delete all/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm' }));
    const reset = await screen.findByRole('dialog', { name: /reset rolling plan/i });
    fireEvent.click(within(reset).getByRole('button', { name: /delete and start fresh/i }));
    expect((await within(reset).findByRole('alert')).textContent).toMatch(/offline/i);
    expect(latestData[64].inc).toBe(1000);
  });

  it('discards pre-reset drafts after a successful rolling reset', async () => {
    planKind = 'rolling';
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Expense' }));
    fireEvent.change(screen.getByPlaceholderText('Expense Name'), { target: { value: 'Old draft' } });
    fireEvent.click(screen.getByRole('button', { name: /delete all/i }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirm' }));
    const reset = await screen.findByRole('dialog', { name: /reset rolling plan/i });
    fireEvent.click(within(reset).getByRole('button', { name: /delete and start fresh/i }));
    await waitFor(() => expect(resetHandler).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByPlaceholderText('Expense Name')).toBeNull());
  });

  it('ends a recurring expense in the correct calendar month after history was trimmed', async () => {
    initialExpense = true;
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    render(<FinancialPlanner />);
    const name = await screen.findByText('Existing bill');
    const row = name.parentElement?.parentElement?.parentElement;
    if (!row) throw new Error('Expense row not found');
    fireEvent.click(within(row).getAllByRole('button')[1]);
    const heading = await screen.findByText('Delete Expense');
    const dialog = heading.parentElement;
    if (!dialog) throw new Error('Delete form not found');
    const form = within(dialog);
    fireEvent.change(form.getByRole('combobox'), { target: { value: 'future' } });
    fireEvent.change(form.getAllByPlaceholderText('0')[0], { target: { value: '50' } });
    fireEvent.click(form.getByRole('button', { name: 'Confirm' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

    await waitFor(() => expect(latestFixed[0].recurrence?.endMonth).toBe(2026 * 12 + 66));
    expect(latestFixed[0].amts.slice(63)).toEqual([50, 0, 0]);
  });

  it('creates and allocates an expense across months after month 60', async () => {
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Expense' }));
    fireEvent.change(screen.getByPlaceholderText('Expense Name'), { target: { value: 'New bill' } });
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '50' } });
    const form = screen.getByPlaceholderText('Expense Name').parentElement;
    if (!form) throw new Error('Expense form not found');
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/This expense affects 2 month\(s\)/)).toBeTruthy();
    fireEvent.change(within(dialog).getAllByPlaceholderText('0')[0], { target: { value: '50' } });
    fireEvent.click(within(dialog).getByLabelText('Apply same split to all affected months'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm & Add Expense' }));
    await waitFor(() => expect(latestFixed).toHaveLength(1));
    expect(latestFixed[0].amts.slice(63)).toEqual([0, 50, 50]);
    expect(latestFixed[0].spent).toHaveLength(66);
    expect(latestData.slice(63).map(month => month.save)).toEqual([800, 750, 750]);
  });

  it('applies a salary change to future months after month 60', async () => {
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByTitle('Update your salary'));
    fireEvent.change(screen.getByLabelText('New salary amount'), { target: { value: '1100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getAllByPlaceholderText('0')[2], { target: { value: '100' } });
    fireEvent.click(within(dialog).getByLabelText('Apply to all future months'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Salary Change Split' }));
    await waitFor(() => expect(latestData[65].inc).toBe(1100));
    expect(latestData.slice(63).map(month => month.inc)).toEqual([1000, 1100, 1100]);
    expect(latestData.slice(63).map(month => month.save)).toEqual([800, 900, 900]);
  });

  it('skips and identifies untracked months when applying a salary change forward', async () => {
    initialSelectedMonth = 62;
    gapIndex = 63;
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByTitle('Update your salary'));
    fireEvent.change(screen.getByLabelText('New salary amount'), { target: { value: '1100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getAllByPlaceholderText('0')[2], { target: { value: '100' } });
    fireEvent.click(within(dialog).getByLabelText('Apply to all future months'));
    expect(within(dialog).getByText(/untracked months will be skipped/i)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Salary Change Split' }));
    await waitFor(() => expect(latestData[64].inc).toBe(1100));
    expect(latestData[63]).toMatchObject({ untracked: true, inc: 0, save: 0 });
  });

  it('keeps unsaved changes visible and reports a failed save', async () => {
    saveHandler.mockResolvedValue({ success: false, error: 'Offline' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByTitle('Update your salary'));
    fireEvent.change(screen.getByLabelText('New salary amount'), { target: { value: '1100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getAllByPlaceholderText('0')[2], { target: { value: '100' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Salary Change Split' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/offline/i);
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    saveHandler.mockResolvedValue({ success: true, error: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save' })).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('saves rebalanced values and reports an immediate save failure', async () => {
    initialExpense = true;
    simulateBudgetIssue = true;
    saveHandler.mockResolvedValue({ success: false, error: 'Offline' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add Expense' }));
    fireEvent.change(screen.getByPlaceholderText('Expense Name'), { target: { value: 'New bill' } });
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '50' } });
    const form = screen.getByPlaceholderText('Expense Name').parentElement;
    if (!form) throw new Error('Expense form not found');
    fireEvent.click(within(form).getByRole('button', { name: 'Add' }));
    const splitDialog = await screen.findByRole('dialog');
    fireEvent.change(within(splitDialog).getAllByPlaceholderText('0')[0], { target: { value: '50' } });
    fireEvent.click(within(splitDialog).getByLabelText('Apply same split to all affected months'));
    fireEvent.click(within(splitDialog).getByRole('button', { name: 'Confirm & Add Expense' }));
    const rebalance = await screen.findByRole('dialog');
    fireEvent.click(within(rebalance).getByRole('button', { name: /option 1: adjust savings/i }));
    fireEvent.click(within(rebalance).getByRole('button', { name: 'Apply This Month' }));

    await waitFor(() => expect(saveHandler).toHaveBeenCalledOnce());
    expect(saveHandler.mock.calls[0][0]?.data?.[64].save).toBe(700);
    expect((await screen.findByRole('alert')).textContent).toMatch(/offline/i);
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });

  it('keeps later edits unsaved and prevents duplicate saves while a save is in progress', async () => {
    let finishSave!: (result: { success: boolean; error: string }) => void;
    saveHandler.mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }));
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    render(<FinancialPlanner />);
    fireEvent.click(await screen.findByTitle('Update your salary'));
    fireEvent.change(screen.getByLabelText('New salary amount'), { target: { value: '1100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getAllByPlaceholderText('0')[2], { target: { value: '100' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Salary Change Split' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect((screen.getByRole('button', { name: 'Saving...' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByTitle('Update your salary'));
    fireEvent.change(screen.getByLabelText('New salary amount'), { target: { value: '1200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getAllByPlaceholderText('0')[2], { target: { value: '100' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Apply Salary Change Split' }));
    await act(async () => finishSave({ success: true, error: '' }));

    expect(saveHandler).toHaveBeenCalledTimes(1);
    expect(latestData[64].inc).toBe(1200);
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  });
});
