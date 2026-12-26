/**
 * TDD Test Suite for useFinancialState Hook (Step 2.1)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import type { DataItem, FixedExpense, VarExp } from '../../lib/types';

// Mock Firebase functions before importing the hook
vi.mock('../../lib/finance', () => ({
  getFinancialData: vi.fn(),
}));

vi.mock('../../lib/financeSafe', () => ({
  saveFinancialDataSafe: vi.fn(),
}));

const rolling = vi.hoisted(() => ({ find: vi.fn(), save: vi.fn(), create: vi.fn(), reset: vi.fn() }));
vi.mock('../../lib/rollingPersistence', () => ({
  findRollingPlan: rolling.find,
  saveRollingPlan: rolling.save,
  createRollingPlan: rolling.create,
  resetRollingPlan: rolling.reset,
}));
vi.mock('../../lib/firebase', () => ({ db: {} }));

vi.mock('../../components/AuthProvider', () => ({
  useAuth: vi.fn(),
}));

import { getFinancialData } from '../../lib/finance';
import { saveFinancialDataSafe } from '../../lib/financeSafe';
import { useAuth } from '../../components/AuthProvider';
import { Timestamp } from 'firebase/firestore';
import { useFinancialState } from '../../lib/hooks/useFinancialState';
import { calculateMonthly } from '../../lib/calc';
import { advanceSalaryMonth, hasPendingBudgetRollover } from '../../lib/salaryRollover';
import { generateMonths } from '../../lib/hooks/useMonthSelection';
import { validateFinancialDoc } from '../../lib/validators';

describe('useFinancialState Hook - TDD Test Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    rolling.find.mockReset().mockResolvedValue(null);
    rolling.save.mockReset();
    rolling.create.mockReset();
    rolling.reset.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Positive Test Cases', () => {
    it('loads and saves a rolling plan without falling back to legacy data', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'rolling-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      const savedAt = Timestamp.now();
      const plan = {
        data: Array.from({ length: 61 }, () => ({
          inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
          extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: {
          grocBudg: Array(61).fill(100), grocSpent: Array(61).fill(0),
          entBudg: Array(61).fill(100), entSpent: Array(61).fill(0),
        },
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2026-01-25', salaryDay: 25, autoRollover: false,
        savingsStartIndex: 0, windowStartOffset: 2, schemaVersion: 1, updatedAt: savedAt,
      };
      const snapshot = { data: () => plan };
      const nextSnapshot = { data: () => ({ ...plan, updatedAt: savedAt }) };
      rolling.find.mockResolvedValue(snapshot);
      rolling.save.mockResolvedValue(nextSnapshot);
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      expect(result.current.data).toHaveLength(61);
      expect(result.current.windowStartOffset).toBe(2);
      expect(result.current.loadedPlanKind).toBe('rolling');
      expect(result.current.rollingSnapshot).toBe(snapshot);
      expect(getFinancialData).not.toHaveBeenCalled();

      const saved = await act(async () => result.current.saveData());
      expect(saved?.success).toBe(true);
      expect(rolling.save).toHaveBeenCalledWith(
        expect.anything(), 'rolling-user', snapshot,
        expect.objectContaining({ schemaVersion: 1, windowStartOffset: 2 }),
      );
      expect(saveFinancialDataSafe).not.toHaveBeenCalled();
    });

    it('does not fall back to legacy data when rolling discovery fails', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'rolling-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      rolling.find.mockRejectedValue(new Error('Rolling read failed'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.loadError).toBe('Rolling read failed');
      expect(getFinancialData).not.toHaveBeenCalled();
      expect((await act(async () => result.current.saveData()))?.success).toBe(false);
      expect(saveFinancialDataSafe).not.toHaveBeenCalled();
    });

    it('resets against the loaded rolling snapshot and reloads the fresh plan', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'rolling-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      const makePlan = (income: number, salaryDay: number) => ({
        data: Array.from({ length: 61 }, () => ({
          inc: income, prev: null, prevManual: false, save: 0, defSave: 0,
          extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: {
          grocBudg: Array(61).fill(0), grocSpent: Array(61).fill(0),
          entBudg: Array(61).fill(0), entSpent: Array(61).fill(0),
        },
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2026-01-25', salaryDay, autoRollover: false,
        savingsStartIndex: 0, windowStartOffset: 0, schemaVersion: 1, updatedAt: Timestamp.now(),
      });
      const snapshot = { data: () => makePlan(1000, 25) };
      const resetSnapshot = { data: () => makePlan(0, 31) };
      rolling.find.mockResolvedValueOnce(snapshot).mockResolvedValue(resetSnapshot);
      rolling.reset.mockResolvedValue(resetSnapshot);
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      expect((await act(async () => result.current.resetRollingData(31, true)))?.success).toBe(true);
      expect(rolling.reset).toHaveBeenCalledWith(expect.anything(), 'rolling-user', snapshot, 31, true);
      await waitFor(() => expect(result.current.hydrated && result.current.salaryDay === 31).toBe(true));
      expect(result.current.data[0].inc).toBe(0);
      expect(result.current.rollingSnapshot).toBe(resetSnapshot);
    });

    it('does not reset while a rolling save is in flight', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'rolling-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      const savedAt = Timestamp.now();
      const plan = {
        data: Array.from({ length: 61 }, () => ({
          inc: 1000, prev: null, prevManual: false, save: 0, defSave: 0,
          extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: {
          grocBudg: Array(61).fill(0), grocSpent: Array(61).fill(0),
          entBudg: Array(61).fill(0), entSpent: Array(61).fill(0),
        },
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2026-01-25', salaryDay: 25, autoRollover: false,
        savingsStartIndex: 0, windowStartOffset: 0, schemaVersion: 1, updatedAt: savedAt,
      };
      const snapshot = { data: () => plan };
      rolling.find.mockResolvedValue(snapshot);
      let finishSave!: (value: typeof snapshot) => void;
      rolling.save.mockReturnValue(new Promise(resolve => { finishSave = resolve; }));
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      let save!: ReturnType<typeof result.current.saveData>;
      act(() => { save = result.current.saveData(); });
      expect(await act(async () => result.current.resetRollingData(31, true)))
        .toMatchObject({ success: false, error: expect.stringMatching(/save.*progress/i) });
      expect(rolling.reset).not.toHaveBeenCalled();
      await act(async () => { finishSave(snapshot); await save; });
    });

    it('rechecks rolling storage before treating a missing legacy plan as a new user', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'rolling-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      const plan = {
        data: Array.from({ length: 61 }, () => ({
          inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
          extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: {
          grocBudg: Array(61).fill(100), grocSpent: Array(61).fill(0),
          entBudg: Array(61).fill(100), entSpent: Array(61).fill(0),
        },
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2026-01-25', salaryDay: 25, autoRollover: false,
        savingsStartIndex: 0, windowStartOffset: 0, schemaVersion: 1,
      };
      rolling.find.mockResolvedValueOnce(null).mockResolvedValueOnce({ data: () => plan });
      vi.mocked(getFinancialData).mockResolvedValue(null);
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      expect(result.current.planKind).toBe('rolling');
      expect(result.current.data).toHaveLength(61);
      expect(rolling.find).toHaveBeenCalledTimes(2);
    });

    it('guards a legacy save against a concurrent rolling migration when opted in', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'legacy-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      vi.mocked(getFinancialData).mockResolvedValue({
        data: Array.from({ length: 60 }, () => ({
          inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
          extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: {
          grocBudg: Array(60).fill(100), grocSpent: Array(60).fill(0),
          entBudg: Array(60).fill(100), entSpent: Array(60).fill(0),
        },
      });
      vi.mocked(saveFinancialDataSafe).mockResolvedValue(Timestamp.now());
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      await act(async () => result.current.saveData());
      expect(saveFinancialDataSafe).toHaveBeenCalledWith(
        'legacy-user', expect.anything(), null, true,
      );
    });

    it('rejects concurrent saves until the first save completes', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'legacy-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      vi.mocked(getFinancialData).mockResolvedValue(null);
      let finishSave!: (value: Timestamp) => void;
      vi.mocked(saveFinancialDataSafe).mockReturnValueOnce(new Promise(resolve => { finishSave = resolve; }));
      const { result } = renderHook(() => useFinancialState());
      await waitFor(() => expect(result.current.hydrated).toBe(true));

      let firstSave!: ReturnType<typeof result.current.saveData>;
      act(() => { firstSave = result.current.saveData(); });
      const secondSave = await act(async () => result.current.saveData());
      expect(secondSave).toMatchObject({ success: false, error: expect.stringMatching(/save.*progress/i) });
      expect(saveFinancialDataSafe).toHaveBeenCalledOnce();
      await act(async () => { finishSave(Timestamp.now()); await firstSave; });
    });

    it('creates a new rolling plan on the first save without creating legacy data', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'new-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      vi.mocked(getFinancialData).mockResolvedValue(null);
      const savedAt = Timestamp.now();
      const snapshot = { data: () => ({ updatedAt: savedAt }) };
      rolling.create.mockResolvedValue(snapshot);
      rolling.save.mockResolvedValue(snapshot);
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      expect(result.current.data).toHaveLength(61);
      expect(result.current.varExp.grocBudg).toHaveLength(61);
      expect(result.current.transactions.groc).toHaveLength(61);
      expect(result.current.loadedPlanKind).toBe('new');
      expect(result.current.rollingSnapshot).toBeNull();
      expect((await act(async () => result.current.saveData()))?.success).toBe(true);
      expect(rolling.create).toHaveBeenCalledWith(
        expect.anything(), 'new-user',
        expect.objectContaining({ schemaVersion: 1, windowStartOffset: 0, data: expect.arrayContaining([expect.anything()]) }),
      );
      expect(saveFinancialDataSafe).not.toHaveBeenCalled();
      expect(result.current.planKind).toBe('rolling');
      await act(async () => result.current.saveData());
      expect(rolling.save).toHaveBeenCalledOnce();
    });

    it('requires a reload after a new rolling save may have committed without confirmation', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'new-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      vi.mocked(getFinancialData).mockResolvedValue(null);
      rolling.create.mockRejectedValue(new Error('Save committed, but the latest plan could not be confirmed; reload before editing'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { result } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      expect((await act(async () => result.current.saveData()))?.success).toBe(false);
      expect(result.current.loadError).toMatch(/reload/i);
      expect((await act(async () => result.current.saveData()))?.success).toBe(false);
      expect(rolling.create).toHaveBeenCalledOnce();
    });

    it('does not replace another user baseline when an earlier save completes late', async () => {
      const savedAt = Timestamp.now();
      const plan = {
        data: Array.from({ length: 61 }, () => ({
          inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
          extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: {
          grocBudg: Array(61).fill(100), grocSpent: Array(61).fill(0),
          entBudg: Array(61).fill(100), entSpent: Array(61).fill(0),
        },
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2026-01-25', salaryDay: 25, autoRollover: false,
        savingsStartIndex: 0, windowStartOffset: 0, schemaVersion: 1, updatedAt: savedAt,
      };
      const firstSnapshot = { data: () => plan };
      const secondSnapshot = { data: () => plan };
      let finishFirstSave: (value: typeof firstSnapshot) => void = () => { throw new Error('Save not started'); };
      const firstSave = new Promise<typeof firstSnapshot>(resolve => { finishFirstSave = resolve; });
      rolling.find.mockResolvedValueOnce(firstSnapshot).mockResolvedValueOnce(secondSnapshot);
      rolling.save.mockReturnValueOnce(firstSave).mockResolvedValueOnce(secondSnapshot);
      const firstUser = { user: { uid: 'first' }, loading: false } as ReturnType<typeof useAuth>;
      const secondUser = { user: { uid: 'second' }, loading: false } as ReturnType<typeof useAuth>;
      vi.mocked(useAuth).mockReturnValue(firstUser);
      const { result, rerender } = renderHook(() => useFinancialState({ rollingEnabled: true }));
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      let pending: ReturnType<typeof result.current.saveData>;
      act(() => { pending = result.current.saveData(); });
      vi.mocked(useAuth).mockReturnValue(secondUser);
      rerender();
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      await act(async () => { finishFirstSave(firstSnapshot); await pending; });
      await act(async () => result.current.saveData());

      expect(rolling.save).toHaveBeenLastCalledWith(
        expect.anything(), 'second', secondSnapshot, expect.anything(),
      );
      expect(saveFinancialDataSafe).not.toHaveBeenCalled();
    });

    it('should initialize with empty 60-month data structure', () => {
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: null,
        loading: false,
      });

      const { result } = renderHook(() => useFinancialState());
      
      expect(result.current.data).toHaveLength(60);
      expect(result.current.fixed).toEqual([]);
      expect(result.current.varExp.grocBudg).toHaveLength(60);
      expect(result.current.varExp.entBudg).toHaveLength(60);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.error).toBeNull();
    });

    it('should load financial data from Firestore when user is authenticated', async () => {
      const mockUser = { uid: 'test-user-123' };
      const mockData: DataItem[] = Array.from({ length: 60 }, () => ({
        inc: 5000,
        baseSalary: 5000,
        prev: null,
        prevManual: false,
        save: 1000,
        defSave: 1000,
        extraInc: 0,
        grocBonus: 0,
        entBonus: 0,
        grocExtra: 0,
        entExtra: 0,
        saveExtra: 0,
        rolloverProcessed: false,
      }));
      const mockFixed: FixedExpense[] = [
        { id: 1, name: 'Rent', amts: Array(60).fill(2000), spent: Array(60).fill(false) },
      ];
      const mockVarExp: VarExp = {
        grocBudg: Array(60).fill(1500),
        grocSpent: Array(60).fill(0),
        entBudg: Array(60).fill(500),
        entSpent: Array(60).fill(0),
      };
      const mockUpdatedAt = Timestamp.now();

      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: mockUser,
        loading: false,
      });

      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: mockData,
        fixed: mockFixed,
        varExp: mockVarExp,
        autoRollover: false,
        transactions: { groc: {}, ent: {}, extra: {} },
        updatedAt: mockUpdatedAt,
      });

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const normalizedMockData = mockData.map(item => ({
        ...item,
        saveBonus: item.saveBonus !== undefined ? item.saveBonus : 0,
        grocExtra: item.grocExtra !== undefined ? item.grocExtra : 0,
        entExtra: item.entExtra !== undefined ? item.entExtra : 0,
        saveExtra: item.saveExtra !== undefined ? item.saveExtra : 0,
        rolloverIncome: item.rolloverIncome !== undefined ? item.rolloverIncome : undefined,
        salarySavingsDraw: item.salarySavingsDraw ?? 0,
        monthLocked: item.monthLocked !== undefined ? item.monthLocked : undefined,
        entBudgLocked: item.entBudgLocked !== undefined ? item.entBudgLocked : undefined
      }));

      expect(getFinancialData).toHaveBeenCalledWith('test-user-123');
      expect(result.current.data).toEqual(normalizedMockData);
      expect(result.current.fixed).toEqual(mockFixed);
      expect(result.current.varExp).toEqual(mockVarExp);
      expect(result.current.error).toBeNull();
    });

    it('should save financial data when saveData is called', async () => {
      const mockUser = { uid: 'test-user-123' };
      const mockUpdatedAt = Timestamp.now();

      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: mockUser,
        loading: false,
      });

      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mockResolvedValue(mockUpdatedAt);

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      act(() => {
        const newData = [...result.current.data];
        newData[0].inc = 6000;
        result.current.setData(newData);
      });

      await act(async () => {
        await result.current.saveData();
      });

      expect(saveFinancialDataSafe).toHaveBeenCalled();
      const callArgs = (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs[0]).toBe('test-user-123');
      expect(callArgs[1]).toHaveProperty('data');
      expect(callArgs[1]).not.toHaveProperty('windowStartOffset');
      expect(callArgs[1]).not.toHaveProperty('setWindowStartOffset');
    });

    it('preserves fixed-expense recurrence through save, validation, and reload', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'recurrence-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      vi.mocked(getFinancialData).mockResolvedValue(null);
      vi.mocked(saveFinancialDataSafe).mockResolvedValue(Timestamp.now());

      const first = renderHook(() => useFinancialState());
      await waitFor(() => expect(first.result.current.hydrated).toBe(true));
      const expense: FixedExpense = {
        id: 1,
        name: 'Quarterly',
        amts: Array.from({ length: 60 }, (_, i) => i % 3 === 0 ? 100 : 0),
        spent: Array(60).fill(false),
        recurrence: { startMonth: 24322, interval: 3, endMonth: null, amount: 100 },
      };
      await act(async () => {
        await first.result.current.saveData({ fixed: [expense] });
      });

      const payload = vi.mocked(saveFinancialDataSafe).mock.calls[0][1];
      const saved = validateFinancialDoc(payload);
      expect(saved.value.fixed[0].recurrence).toEqual(expense.recurrence);
      first.unmount();

      vi.mocked(getFinancialData).mockResolvedValue(saved.value);
      const second = renderHook(() => useFinancialState());
      await waitFor(() => expect(second.result.current.hydrated).toBe(true));
      expect(second.result.current.fixed[0].recurrence).toEqual(expense.recurrence);
      second.unmount();
    });

    it('loads and saves transactions beyond the legacy 60-month boundary', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'expanded-plan-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      const month: DataItem = {
        inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
        extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
      };
      const transaction = { amt: 25, ts: '2026-01-01T00:00:00.000Z' };
      const allocation = { groc: 5, ent: 10, save: 15, ts: transaction.ts };
      vi.mocked(getFinancialData).mockResolvedValue({
        data: Array.from({ length: 66 }, () => ({ ...month })),
        fixed: [],
        varExp: {
          grocBudg: Array(66).fill(100), grocSpent: Array(66).fill(0),
          entBudg: Array(66).fill(100), entSpent: Array(66).fill(0),
        },
        transactions: { groc: { '64': [transaction] }, ent: {}, extra: { '65': [allocation] } },
      });
      vi.mocked(saveFinancialDataSafe).mockResolvedValue(Timestamp.now());

      const { result } = renderHook(() => useFinancialState());
      await waitFor(() => expect(result.current.hydrated).toBe(true));
      expect(result.current.transactions.groc).toHaveLength(66);
      expect(result.current.transactions.groc[64]).toEqual([transaction]);
      expect(result.current.transactions.extra[65]).toEqual([allocation]);

      await act(async () => { await result.current.saveData(); });
      const payload = vi.mocked(saveFinancialDataSafe).mock.calls[0][1];
      expect(payload).toMatchObject({
        transactions: { groc: { '64': [transaction] }, extra: { '65': [allocation] } },
      });
    });

    it.each([
      { groc: [[]], ent: [[], []], extra: [[]] },
      { groc: [[]], ent: [[]], extra: [[]] },
    ])('rejects saving transaction arrays that do not match the plan: %#', async transactions => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'expanded-plan-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      vi.mocked(getFinancialData).mockResolvedValue(null);
      const { result } = renderHook(() => useFinancialState());
      await waitFor(() => expect(result.current.hydrated).toBe(true));

      let saveResult: Awaited<ReturnType<typeof result.current.saveData>>;
      await act(async () => {
        saveResult = await result.current.saveData({ transactions });
      });
      expect(saveResult!).toMatchObject({ success: false });
      expect(saveFinancialDataSafe).not.toHaveBeenCalled();
    });

    it('should not save when user is not authenticated', async () => {
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: null,
        loading: false,
      });

      const { result } = renderHook(() => useFinancialState());

      await act(async () => {
        await result.current.saveData();
      });

      expect(saveFinancialDataSafe).not.toHaveBeenCalled();
    });
  });

  describe('BUG FIX: per-user plan start date (registration month)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    describe('early salary rollover across payday', () => {
      afterEach(() => vi.useRealTimers());

      it.each(['carryToSavings', 'carryToBudgets'] as const)(
        'preserves savings, balance and transactions after saving and reloading on payday (%s)',
        async choice => {
          vi.useFakeTimers({ shouldAdvanceTime: true });
          vi.setSystemTime(new Date(2026, 11, 23));
          const data: DataItem[] = Array.from({ length: 60 }, () => ({
            inc: 10000, prev: null, prevManual: false, save: 2000, defSave: 2000,
            extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false
          }));
          data[0].prev = 5000;
          const varExp: VarExp = {
            grocBudg: Array(60).fill(2000), grocSpent: Array(60).fill(0),
            entBudg: Array(60).fill(1000), entSpent: Array(60).fill(0)
          };
          varExp.grocSpent[0] = 1500;
          varExp.entSpent[0] = 800;
          (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
            user: { uid: 'early-payday' }, loading: false
          });
          vi.mocked(getFinancialData).mockResolvedValue({
            data, varExp, fixed: [], startDate: '2026-11-25'
          });
          vi.mocked(saveFinancialDataSafe).mockResolvedValue(Timestamp.now());
          const first = renderHook(() => useFinancialState());
          await waitFor(() => expect(first.result.current.hydrated).toBe(true));
          expect(first.result.current.savingsStartIndex).toBe(0);
          const advanced = advanceSalaryMonth({
            data: first.result.current.data, varExp: first.result.current.varExp,
            currentIdx: 0, choice
          });
          expect(advanced.status).toBe('ok');
          advanced.varExp.grocSpent[1] = 300;
          advanced.varExp.entSpent[1] = 100;
          const transactions = {
            ...first.result.current.transactions,
            groc: first.result.current.transactions.groc.map((tx, i) =>
              i === 1 ? [{ amt: 300, ts: new Date().toISOString() }] : tx)
          };
          await act(async () => {
            await first.result.current.saveData({
              data: advanced.data, varExp: advanced.varExp, transactions
            });
          });
          const payload = vi.mocked(saveFinancialDataSafe).mock.calls[0][1];
          const persisted = validateFinancialDoc(payload).value;
          expect(persisted.savingsStartIndex).toBe(0);
          expect(persisted.data[0].monthLocked).toBe(true);
          expect(persisted.data[1].rolloverIncome).toBe(700);
          const months = generateMonths(60, new Date(2026, 10, 25));
          const before = calculateMonthly({
            data: persisted.data, fixed: [], varExp: persisted.varExp, months,
            includePreviousSavingsFrom: first.result.current.savingsStartIndex
          }).items;
          expect(before[0].totSave).toBe(12000);
          expect(before[1].bal).toBe(22300);
          expect(before[1].totSave).toBe(choice === 'carryToSavings' ? 19700 : 19000);
          first.unmount();
          vi.setSystemTime(new Date(2026, 11, 25));
          vi.mocked(getFinancialData).mockResolvedValue(persisted);
          const second = renderHook(() => useFinancialState());
          await waitFor(() => expect(second.result.current.hydrated).toBe(true));
          expect(second.result.current.savingsStartIndex).toBe(0);
          const after = calculateMonthly({
            data: second.result.current.data, fixed: [], varExp: second.result.current.varExp,
            months, includePreviousSavingsFrom: second.result.current.savingsStartIndex
          }).items;
          expect(after.map(({ prev, actSave, totSave, bal }) => ({ prev, actSave, totSave, bal })))
            .toEqual(before.map(({ prev, actSave, totSave, bal }) => ({ prev, actSave, totSave, bal })));
          expect(after[1].hasRollover).toBe(false);
          expect(second.result.current.transactions.groc[1]).toEqual(transactions.groc[1]);
          vi.setSystemTime(new Date(2026, 11, 30));
          expect(hasPendingBudgetRollover(second.result.current.data, 1)).toBe(false);
          second.unmount();
        }
      );
    });

    it('anchors a brand-new user (no saved document) to their current salary cycle, not a fixed past date', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 5, 15)); // "registers" in June 2026, before the default 25th payday

      const mockUser = { uid: 'new-user-123' };
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: mockUser, loading: false });
      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue(null);

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // Default salary day is the 25th; June 25 hasn't happened yet on June 15,
      // so the active cycle is still May 25.
      expect(result.current.planStartDate?.getFullYear()).toBe(2026);
      expect(result.current.planStartDate?.getMonth()).toBe(4); // May
      expect(result.current.planStartDate?.getDate()).toBe(25);
    });

    it('reuses the persisted startDate for a returning user, regardless of today\'s date', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 6, 10)); // logs in July 2026

      const mockUser = { uid: 'returning-user-123' };
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: mockUser, loading: false });
      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: Array.from({ length: 60 }, () => ({
          inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
          grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: { grocBudg: Array(60).fill(0), grocSpent: Array(60).fill(0), entBudg: Array(60).fill(0), entSpent: Array(60).fill(0) },
        autoRollover: false,
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2026-03-01',
      });

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.planStartDate?.getFullYear()).toBe(2026);
      expect(result.current.planStartDate?.getMonth()).toBe(2); // March (0-indexed)
    });

    it('falls back to the legacy Dec 2025 anchor for existing documents saved before startDate existed', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 6, 10));

      const mockUser = { uid: 'legacy-user-123' };
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: mockUser, loading: false });
      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: Array.from({ length: 60 }, () => ({
          inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
          grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: { grocBudg: Array(60).fill(0), grocSpent: Array(60).fill(0), entBudg: Array(60).fill(0), entSpent: Array(60).fill(0) },
        autoRollover: false,
        transactions: { groc: {}, ent: {}, extra: {} },
        // no startDate field - simulates a document saved before this fix
      });

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.planStartDate?.getFullYear()).toBe(2025);
      expect(result.current.planStartDate?.getMonth()).toBe(11); // December
    });

    it('persists the resolved startDate (salary-day-aware) when saving', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 5, 15));

      const mockUser = { uid: 'new-user-456' };
      const mockUpdatedAt = Timestamp.now();
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: mockUser, loading: false });
      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mockResolvedValue(mockUpdatedAt);

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.saveData();
      });

      const callArgs = (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mock.calls[0];
      // Default salary day 25; June 25 hasn't occurred yet on June 15, so anchor is May 25.
      expect(callArgs[1]).toHaveProperty('startDate', '2026-05-25');
      expect(callArgs[1]).toHaveProperty('salaryDay', 25);
    });

    it('lets a new user set a custom salary day before first save, which anchors their plan', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 5, 15)); // June 15, 2026

      const mockUser = { uid: 'new-user-789' };
      const mockUpdatedAt = Timestamp.now();
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: mockUser, loading: false });
      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mockResolvedValue(mockUpdatedAt);

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      act(() => {
        result.current.setSalaryDay(10); // paid on the 10th
      });

      // June 10 already passed by June 15, so the anchor should be this month's 10th.
      expect(result.current.planStartDate?.getFullYear()).toBe(2026);
      expect(result.current.planStartDate?.getMonth()).toBe(5); // June
      expect(result.current.planStartDate?.getDate()).toBe(10);

      await act(async () => {
        await result.current.saveData();
      });

      const callArgs = (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(callArgs[1]).toHaveProperty('startDate', '2026-06-10');
      expect(callArgs[1]).toHaveProperty('salaryDay', 10);
    });

    it('reuses the persisted salaryDay for a returning user instead of the default 25', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 6, 10));

      const mockUser = { uid: 'returning-user-456' };
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: mockUser, loading: false });
      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: Array.from({ length: 60 }, () => ({
          inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
          grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: { grocBudg: Array(60).fill(0), grocSpent: Array(60).fill(0), entBudg: Array(60).fill(0), entSpent: Array(60).fill(0) },
        autoRollover: false,
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2026-01-05',
        salaryDay: 5,
      });

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.salaryDay).toBe(5);
    });

    it('BUG FIX: resetPlanAnchor lets a returning user pick a new salary day after deleting all data', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.setSystemTime(new Date(2026, 6, 10)); // July 10, 2026

      const mockUser = { uid: 'returning-user-999' };
      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({ user: mockUser, loading: false });
      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue({
        data: Array.from({ length: 60 }, () => ({
          inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
          grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: { grocBudg: Array(60).fill(0), grocSpent: Array(60).fill(0), entBudg: Array(60).fill(0), entSpent: Array(60).fill(0) },
        autoRollover: false,
        transactions: { groc: {}, ent: {}, extra: {} },
        startDate: '2025-12-25',
        salaryDay: 25,
      });

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      // Before reset: existing plan is fixed at the persisted anchor (25th).
      expect(result.current.salaryDay).toBe(25);
      expect(result.current.planStartDate?.getDate()).toBe(25);

      // Simulate "delete all data" -> reset plan anchor, then user picks a new payday (10th).
      act(() => {
        result.current.resetPlanAnchor();
      });
      act(() => {
        result.current.setSalaryDay(10);
      });

      // The plan should now be anchored live to the NEW salary day (10th), not the old one (25th).
      expect(result.current.salaryDay).toBe(10);
      expect(result.current.planStartDate?.getDate()).toBe(10);
    });
  });

  describe('Negative Test Cases', () => {
    it('should handle Firestore read errors gracefully', async () => {
      const mockUser = { uid: 'test-user-123' };

      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: mockUser,
        loading: false,
      });

      (getFinancialData as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Firestore permission denied')
      );

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.error).toBeTruthy();
      expect(result.current.data).toHaveLength(60);
    });

    it('does not save an empty fallback after the saved plan fails to load', async () => {
      vi.mocked(useAuth).mockReturnValue({
        user: { uid: 'load-failure-user' }, loading: false,
      } as ReturnType<typeof useAuth>);
      vi.mocked(getFinancialData).mockRejectedValue(new Error('Read failed'));
      const { result } = renderHook(() => useFinancialState());
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      expect(result.current.loadError).toBe('Read failed');
      const saved = await act(async () => result.current.saveData());
      expect(saved?.success).toBe(false);
      expect(saveFinancialDataSafe).not.toHaveBeenCalled();
    });

    it('should handle Firestore write errors gracefully', async () => {
      const mockUser = { uid: 'test-user-123' };

      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: mockUser,
        loading: false,
      });

      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mockRejectedValue(
        new Error('Network error')
      );

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      const saveResult = await act(async () => {
        return await result.current.saveData();
      });

      expect(saveResult?.success).toBe(false);
      expect(result.current.error).toBeTruthy();
    });

    it('should handle save conflict errors', async () => {
      const mockUser = { uid: 'test-user-123' };

      (useAuth as ReturnType<typeof vi.fn>).mockReturnValue({
        user: mockUser,
        loading: false,
      });

      (getFinancialData as ReturnType<typeof vi.fn>).mockResolvedValue(null);
      
      const conflictError = new Error('conflict');
      (saveFinancialDataSafe as ReturnType<typeof vi.fn>).mockRejectedValue(conflictError);

      const { result } = renderHook(() => useFinancialState());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      await act(async () => {
        await result.current.saveData();
      });

      expect(result.current.error).toContain('conflict');
      expect(result.current.saveConflict).toBe(true);
    });
  });
});

