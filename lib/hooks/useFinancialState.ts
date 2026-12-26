/**
 * useFinancialState Hook
 * 
 * Manages core financial state (data, fixed, varExp) with Firestore persistence.
 * Handles loading from Firestore on user authentication and manual save operations.
 * 
 * @returns {object} Financial state and operations
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Timestamp, type DocumentData, type QueryDocumentSnapshot } from 'firebase/firestore';
import { useAuth } from '@/components/AuthProvider';
import { getFinancialData } from '@/lib/finance';
import { saveFinancialDataSafe } from '@/lib/financeSafe';
import { db } from '@/lib/firebase';
import { createRollingPlan, findRollingPlan, resetRollingPlan, saveRollingPlan } from '@/lib/rollingPersistence';
import { validateFinancialDoc } from '@/lib/validators';
import type { RollingMigrationCandidate } from '@/lib/rollingMigration';
import { DEFAULT_START_DATE, generateMonths, getCurrentMonthIndex, resolveSalaryAnchorDate } from '@/lib/hooks/useMonthSelection';
import type { DataItem, FixedExpense, VarExp, Transactions, SerializedTransactions, LegacyTransactions, Tx, ExtraAlloc } from '@/lib/types';

// Formats a Date as a yyyy-MM-dd string (local time, no timezone conversion).
const toDateOnlyString = (d: Date): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const DEFAULT_SALARY_DAY = 25;

// Helper functions for empty state initialization
const createEmptyData = (monthCount = 60): DataItem[] => Array.from({ length: monthCount }, () => ({
  inc: 0,
  baseSalary: undefined,
  prev: null,
  prevManual: false,
  save: 0,
  defSave: 0,
  saveBonus: 0,
  extraInc: 0,
  grocBonus: 0,
  entBonus: 0,
  grocExtra: 0,
  entExtra: 0,
  saveExtra: 0,
  rolloverProcessed: false
}));

const createEmptyFixed = (): FixedExpense[] => [];

const createEmptyVarExp = (monthCount = 60): VarExp => ({
  grocBudg: Array(monthCount).fill(0),
  grocSpent: Array(monthCount).fill(0),
  entBudg: Array(monthCount).fill(0),
  entSpent: Array(monthCount).fill(0)
});

const createEmptyTransactions = (monthCount = 60): Transactions => ({
  groc: Array.from({ length: monthCount }, () => [] as Tx[]),
  ent: Array.from({ length: monthCount }, () => [] as Tx[]),
  extra: Array.from({ length: monthCount }, () => [] as ExtraAlloc[])
});

export function useFinancialState(options?: { rollingEnabled?: boolean }) {
  const { user, loading: authLoading } = useAuth();
  const rollingEnabled = options?.rollingEnabled ?? false;
  const loadedPlan = useRef<
    | { uid: string; kind: 'legacy' }
    | { uid: string; kind: 'new' }
    | { uid: string; kind: 'rolling'; snapshot: QueryDocumentSnapshot<DocumentData> }
    | null
  >(null);
  const saveInProgress = useRef(false);

  // Core financial state
  const [data, setData] = useState<DataItem[]>(() => createEmptyData(rollingEnabled ? 61 : 60));
  const [fixed, setFixed] = useState<FixedExpense[]>(createEmptyFixed());
  const [varExp, setVarExp] = useState<VarExp>(() => createEmptyVarExp(rollingEnabled ? 61 : 60));
  const [transactions, setTransactions] = useState<Transactions>(() => createEmptyTransactions(rollingEnabled ? 61 : 60));
  const [autoRollover, setAutoRollover] = useState(false);
  // Day of month (1-31) the user gets paid. Defaults to 25 (legacy behavior) until
  // loaded from Firestore, or changed by the user during setup.
  const [salaryDay, setSalaryDay] = useState<number>(DEFAULT_SALARY_DAY);
  const [savingsStartIndex, setSavingsStartIndex] = useState(0);
  const [windowStartOffset, setWindowStartOffset] = useState(0);
  // Fixed anchor for the user's 60-month plan once known: either the persisted
  // `startDate`, or the legacy Dec 25, 2025 constant for documents saved before
  // this field existed. Null only while a brand-new user hasn't saved yet, in
  // which case `planStartDate` is computed live from `salaryDay` below.
  const [planStartDateBase, setPlanStartDateBase] = useState<Date | null>(null);
  const planStartDate = useMemo(
    () => planStartDateBase ?? resolveSalaryAnchorDate(new Date(), salaryDay),
    [planStartDateBase, salaryDay]
  );

  // Clears the fixed plan anchor and resets the payday to the default, so
  // `planStartDate` goes back to being computed live from `salaryDay` (the same
  // path a brand-new user takes). Used when the user deletes all their data and
  // re-runs Setup, so picking a new payday actually re-anchors the 60-month plan
  // instead of being silently ignored in favor of the old persisted startDate.
  const resetPlanAnchor = useCallback(() => {
    setPlanStartDateBase(null);
    setSalaryDay(DEFAULT_SALARY_DAY);
    setSavingsStartIndex(0);
    setWindowStartOffset(0);
  }, []);

  // Loading and error state
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Persistence state
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [baseUpdatedAt, setBaseUpdatedAt] = useState<Timestamp | null>(null);
  const [saveConflict, setSaveConflict] = useState(false);

  // Hydration state: tracks WHICH user's data is currently loaded into `data`/`fixed`/etc,
  // rather than a plain boolean. `undefined` = not determined yet (initial mount, before the
  // load effect below has run even once); `null` = confirmed logged-out (empty state loaded);
  // a string = the uid whose real data is currently loaded.
  //
  // `hydrated` is then DERIVED from this + the current `user`, computed fresh on every render
  // (not stored as its own state). This matters for a subtle React timing issue: when `user`
  // transitions (e.g. null -> a real, already-registered user), the load effect below and the
  // page-level "auto-open Setup wizard if no data" effect in app/page.tsx both run in the SAME
  // commit, using that commit's render values. A plain boolean `hydrated` state set by the load
  // effect wouldn't be visible to the page-level effect until the NEXT render, so the page-level
  // effect would see a stale hydrated=true (left over from the previous user/session) together
  // with the still-empty `data` for the new user, and wrongly decide "no data, show Setup" -
  // flashing the wizard open before the real data arrived a moment later. Comparing against the
  // uid instead of a boolean fixes this: `dataUid` still holds the OLD uid/null in that same
  // render, which correctly does not match the new `user.uid`, so `hydrated` is immediately
  // (and consistently, in every reader) false for that render - no flash.
  const [dataUid, setDataUid] = useState<string | null | undefined>(undefined);
  const [loadedRolling, setLoadedRolling] = useState<boolean | undefined>(undefined);
  const hydrated = user ? dataUid === user.uid && loadedRolling === rollingEnabled : dataUid === null;


  // Transaction deserialization helper
  const deserializeTransactions = useCallback((stored: SerializedTransactions | LegacyTransactions | null | undefined, monthCount: number): Transactions => {
    const emptyTx = Array.from({ length: monthCount }, () => [] as Tx[]);
    const emptyExtra = Array.from({ length: monthCount }, () => [] as ExtraAlloc[]);
    if (!stored) return { groc: emptyTx.map(a=>a.slice()), ent: emptyTx.map(a=>a.slice()), extra: emptyExtra.map(a=>a.slice()) };
    
    // Handle legacy array format
    if (Array.isArray((stored as LegacyTransactions).groc) || Array.isArray((stored as LegacyTransactions).ent)) {
      const legacy = stored as LegacyTransactions;
      const now = new Date().toISOString();
      const groc = Array.from({ length: monthCount }, (_, i) => (Array.isArray(legacy.groc?.[i]) ? (legacy.groc[i] as number[]).map(n=>({ amt: n, ts: now })) : []));
      const ent = Array.from({ length: monthCount }, (_, i) => (Array.isArray(legacy.ent?.[i]) ? (legacy.ent[i] as number[]).map(n=>({ amt: n, ts: now })) : []));
      return { groc, ent, extra: emptyExtra.map(a=>a.slice()) };
    }
    
    // Handle structured object format
    const structured = stored as SerializedTransactions;
    const groc = Array.from({ length: monthCount }, (_, i) => Array.isArray(structured.groc?.[String(i)]) ? (structured.groc[String(i)] as Tx[]).map(x=>({ amt: x.amt, ts: x.ts, ...(x.compensation ? { compensation: x.compensation } : {}) })) : []);
    const ent = Array.from({ length: monthCount }, (_, i) => Array.isArray(structured.ent?.[String(i)]) ? (structured.ent[String(i)] as Tx[]).map(x=>({ amt: x.amt, ts: x.ts, ...(x.compensation ? { compensation: x.compensation } : {}) })) : []);
    const extra = Array.from({ length: monthCount }, (_, i) => Array.isArray(structured.extra?.[String(i)]) ? (structured.extra[String(i)] as ExtraAlloc[]).map(x=>({ groc: x.groc, ent: x.ent, save: x.save, ts: x.ts })) : []);
    return { groc, ent, extra };
  }, []);

  // Transaction serialization helper
  const serializeTransactions = useCallback((t: Transactions, monthCount: number): SerializedTransactions => {
    if ([t.groc, t.ent, t.extra].some(months => months.length !== monthCount)) {
      throw new Error('Transaction month arrays do not match the plan');
    }
    const grocObj: Record<string, Tx[]> = {};
    const entObj: Record<string, Tx[]> = {};
    const extraObj: Record<string, ExtraAlloc[]> = {};
    for (let i = 0; i < t.groc.length; i++) {
      if (t.groc[i] && t.groc[i].length) grocObj[String(i)] = t.groc[i].slice();
      if (t.ent[i] && t.ent[i].length) entObj[String(i)] = t.ent[i].slice();
      if (t.extra[i] && t.extra[i].length) extraObj[String(i)] = t.extra[i].slice();
    }
    return { groc: grocObj, ent: entObj, extra: extraObj };
  }, []);

  // Firestore sanitization helper
  const sanitizeForFirestore = useCallback((v: unknown): null | boolean | string | number | unknown[] | Record<string, unknown> => {
    if (v === undefined || v === null) return null;
    if (Array.isArray(v)) return v.map(sanitizeForFirestore);
    if (typeof v === 'object') {
      const out: Record<string, unknown> = {};
      Object.entries(v as Record<string, unknown>).forEach(([k, val]) => {
        out[k] = sanitizeForFirestore(val);
      });
      return out;
    }
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
    return null;
  }, []);

  // Load data from Firestore when user authenticates
  useEffect(() => {
    let cancelled = false;
    const loadFromFirestore = async () => {
      if (!user) {
        loadedPlan.current = null;
        // Reset to empty state when user logs out
        setData(createEmptyData(rollingEnabled ? 61 : 60));
        setFixed(createEmptyFixed());
        setVarExp(createEmptyVarExp(rollingEnabled ? 61 : 60));
        setTransactions(createEmptyTransactions(rollingEnabled ? 61 : 60));
        setAutoRollover(false);
        setSalaryDay(DEFAULT_SALARY_DAY);
        setSavingsStartIndex(0);
        setWindowStartOffset(0);
        setPlanStartDateBase(null);
        setLastSaved(null);
        setBaseUpdatedAt(null);
        setSaveConflict(false);
        setError(null);
        setLoadError(null);
        setIsLoading(false);
        setDataUid(null);
        setLoadedRolling(rollingEnabled);
        return;
      }

      // Skip redundant reloads: data for this exact user is already loaded.
      if (dataUid === user.uid && loadedRolling === rollingEnabled) {
        return;
      }

      try {
        setIsLoading(true);
        setError(null);
        setLoadError(null);
        loadedPlan.current = null;
        let snapshot = rollingEnabled ? await findRollingPlan(db, user.uid) : null;
        if (cancelled) return;
        let saved = snapshot
          ? validateFinancialDoc(snapshot.data(), snapshot.data().data.length).value
          : await getFinancialData(user.uid);
        if (cancelled) return;
        if (rollingEnabled && !snapshot) {
          snapshot = await findRollingPlan(db, user.uid);
          if (cancelled) return;
          if (snapshot) saved = validateFinancialDoc(snapshot.data(), snapshot.data().data.length).value;
        }
        loadedPlan.current = snapshot
          ? { uid: user.uid, kind: 'rolling', snapshot }
          : { uid: user.uid, kind: rollingEnabled && !saved ? 'new' : 'legacy' };
        setWindowStartOffset(snapshot ? snapshot.data().windowStartOffset : 0);
        
        if (saved) {
          const des = deserializeTransactions(saved.transactions, saved.data.length);
          setTransactions(des);
          
          const normalizeData = (items: DataItem[]): DataItem[] => items.map(item => {
            const base = createEmptyData()[0];
            return {
              // Preserve all scalar fields from item, with defaults from base
              inc: item.inc ?? base.inc,
              baseSalary: item.baseSalary ?? base.baseSalary,
              prev: item.prev !== undefined ? item.prev : base.prev,
              prevManual: item.prevManual ?? base.prevManual,
              save: item.save ?? base.save,
              defSave: item.defSave ?? base.defSave,
              saveBonus: item.saveBonus !== undefined ? item.saveBonus : base.saveBonus,
              saveExtra: item.saveExtra !== undefined ? item.saveExtra : base.saveExtra,
              extraInc: item.extraInc ?? base.extraInc,
              grocBonus: item.grocBonus ?? base.grocBonus,
              entBonus: item.entBonus ?? base.entBonus,
              grocExtra: item.grocExtra !== undefined ? item.grocExtra : base.grocExtra,
              entExtra: item.entExtra !== undefined ? item.entExtra : base.entExtra,
              rolloverProcessed: item.rolloverProcessed ?? base.rolloverProcessed,
              monthLocked: item.monthLocked ?? base.monthLocked,
              rolloverIncome: item.rolloverIncome ?? base.rolloverIncome,
              salarySavingsDraw: item.salarySavingsDraw ?? 0,
              entBudgLocked: item.entBudgLocked ?? base.entBudgLocked,
              ...(item.untracked !== undefined ? { untracked: item.untracked } : {})
            };
          });

          const savedData = normalizeData(saved.data);
          const savedFixed = saved.fixed;
          setData(savedData);
          setFixed(savedFixed);
          
          // Migration: ensure varExp has entBudg array for old data
          const varExpData = saved.varExp;
          if (!varExpData.entBudg || !Array.isArray(varExpData.entBudg)) {
            varExpData.entBudg = Array(60).fill(0).map((_, i) => i === 0 ? 3000 : 0);
          }
          setVarExp(varExpData);
          
          setAutoRollover(saved.autoRollover ?? false);
          setSalaryDay(saved.salaryDay ?? DEFAULT_SALARY_DAY);
          // Existing documents saved before per-user plan start dates were introduced
          // don't have `startDate` yet; fall back to the legacy fixed anchor so their
          // month-indexed data (fixed expenses, budgets, etc.) stays aligned.
          const startDate = saved.startDate ? new Date(`${saved.startDate}T00:00:00`) : DEFAULT_START_DATE;
          setPlanStartDateBase(startDate);
          // Migrate legacy history once, then persist the cutover instead of moving it on payday.
          setSavingsStartIndex(saved.savingsStartIndex ?? getCurrentMonthIndex(generateMonths(saved.data.length, startDate, 0, saved.salaryDay ?? 25)));
          setLastSaved((saved.updatedAt as Timestamp | undefined)?.toDate?.() ?? null);
          setBaseUpdatedAt((saved.updatedAt as Timestamp | null | undefined) ?? null);
        } else {
          // No data found: this is a brand-new user. Leave planStartDateBase unset so
          // planStartDate is computed live from their (possibly still-default) salaryDay
          // until their first save persists a fixed startDate.
          console.info('No financial data found for user; initializing empty state', { uid: user.uid });
          setData(createEmptyData(rollingEnabled ? 61 : 60));
          setFixed(createEmptyFixed());
          setVarExp(createEmptyVarExp(rollingEnabled ? 61 : 60));
          setTransactions(createEmptyTransactions(rollingEnabled ? 61 : 60));
          setAutoRollover(false);
          setSalaryDay(DEFAULT_SALARY_DAY);
          setSavingsStartIndex(0);
          setPlanStartDateBase(null);
        }
      } catch (err) {
        if (cancelled) return;
        console.error('Failed to load from Firestore', err);
        const message = err instanceof Error ? err.message : 'Failed to load financial data';
        setError(message);
        setLoadError(message);
        // Initialize empty state on error to prevent crashes
        setData(createEmptyData(rollingEnabled ? 61 : 60));
        setFixed(createEmptyFixed());
        setVarExp(createEmptyVarExp(rollingEnabled ? 61 : 60));
        setTransactions(createEmptyTransactions(rollingEnabled ? 61 : 60));
      } finally {
        if (!cancelled) {
          setIsLoading(false);
          setDataUid(user.uid);
          setLoadedRolling(rollingEnabled);
        }
      }
    };

    loadFromFirestore();
    return () => { cancelled = true; };
  }, [user, authLoading, dataUid, loadedRolling, rollingEnabled, deserializeTransactions]);

  // Manual save function
  const saveData = useCallback(async (overrides?: {
    data?: DataItem[];
    fixed?: FixedExpense[];
    varExp?: VarExp;
    autoRollover?: boolean;
    transactions?: Transactions;
    baseUpdatedAt?: Timestamp | null;
  }) => {
    if (!user) {
      console.warn('Cannot save: no user authenticated');
      return;
    }
    const binding = loadedPlan.current;
    if (dataUid !== user.uid || loadedRolling !== rollingEnabled || loadError || binding?.uid !== user.uid) {
      const message = 'Cannot save until your financial data has loaded successfully';
      setError(message);
      return { success: false, error: message };
    }
    if (saveInProgress.current) {
      return { success: false, error: 'A save is already in progress. Please try again when it finishes.' };
    }
    saveInProgress.current = true;

    try {
      setError(null);
      const payload = {
        data: overrides?.data ?? data,
        fixed: overrides?.fixed ?? fixed,
        varExp: overrides?.varExp ?? varExp,
        autoRollover: overrides?.autoRollover ?? autoRollover,
        // Persist once resolved; never recomputed on subsequent saves so the plan's
        // anchor month never shifts under the user's existing month-indexed data.
        startDate: toDateOnlyString(planStartDate),
        salaryDay,
        savingsStartIndex,
        transactions: serializeTransactions(overrides?.transactions ?? transactions, (overrides?.data ?? data).length)
      };

      let newUpdatedAt: Timestamp;
      if (binding.kind === 'rolling' || binding.kind === 'new') {
        const serialized = payload.transactions;
        const plan: RollingMigrationCandidate = {
          ...payload,
          data: payload.data.map(month => Object.fromEntries(
            Object.entries(month).map(([key, value]) => [key, value === undefined ? null : value]),
          )),
          fixed: payload.fixed.map(expense => ({
            id: expense.id, name: expense.name, amts: expense.amts, spent: expense.spent,
            ...(expense.recurrence ? { recurrence: expense.recurrence } : {}),
          })),
          transactions: {
            groc: serialized.groc ?? {}, ent: serialized.ent ?? {}, extra: serialized.extra ?? {},
          },
          schemaVersion: 1,
          windowStartOffset,
        };
        const next = binding.kind === 'new'
          ? await createRollingPlan(db, user.uid, plan)
          : await saveRollingPlan(db, user.uid, binding.snapshot, plan);
        const savedAt = next.data().updatedAt;
        if (!(savedAt instanceof Timestamp)) throw new Error('Saved rolling plan has no confirmed timestamp');
        if (loadedPlan.current !== binding) {
          return { success: false, error: 'The active financial plan changed while saving; reload before editing' };
        }
        loadedPlan.current = { uid: user.uid, kind: 'rolling', snapshot: next };
        newUpdatedAt = savedAt;
      } else {
        newUpdatedAt = await saveFinancialDataSafe(
          user.uid,
          sanitizeForFirestore(payload),
          overrides?.baseUpdatedAt ?? baseUpdatedAt,
          rollingEnabled,
        );
        if (loadedPlan.current !== binding) {
          return { success: false, error: 'The active financial plan changed while saving; reload before editing' };
        }
      }

      setLastSaved(newUpdatedAt.toDate());
      setBaseUpdatedAt(newUpdatedAt);
      setSaveConflict(false);
      
      return { success: true };
    } catch (err) {
      console.error('Failed to save financial data', err);
      if (loadedPlan.current !== binding) {
        return { success: false, error: err instanceof Error ? err.message : 'Failed to save financial data' };
      }
      if (err instanceof Error && (err.message.startsWith('Save committed,') ||
          err.message === 'A financial plan already exists; reload before saving')) {
        setLoadError(err.message);
      }
      
      if (err instanceof Error && (err.message === 'conflict' || err.message === 'Rolling financial data changed; reload before saving')) {
        setSaveConflict(true);
        setError('Save conflict: data was modified by another session');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to save financial data');
      }
      
      return { success: false, error: err instanceof Error ? err.message : 'Unknown error' };
    } finally {
      saveInProgress.current = false;
    }
  }, [user, dataUid, loadedRolling, rollingEnabled, loadError, data, fixed, varExp, autoRollover, planStartDate, salaryDay, savingsStartIndex, windowStartOffset, transactions, baseUpdatedAt, serializeTransactions, sanitizeForFirestore]);

  const resetRollingData = useCallback(async (newSalaryDay: number, confirmed: boolean) => {
    const binding = loadedPlan.current;
    if (!user || dataUid !== user.uid || loadError || binding?.uid !== user.uid || binding.kind !== 'rolling') {
      return { success: false, error: 'The rolling plan must be loaded before resetting it.' };
    }
    if (saveInProgress.current) {
      return { success: false, error: 'A save is already in progress. Please try again when it finishes.' };
    }
    saveInProgress.current = true;
    try {
      await resetRollingPlan(db, user.uid, binding.snapshot, newSalaryDay, confirmed);
      if (loadedPlan.current !== binding) {
        return { success: false, error: 'The active financial plan changed while resetting; reload before editing.' };
      }
      loadedPlan.current = null;
      setIsLoading(true);
      setDataUid(undefined);
      return { success: true };
    } catch (err) {
      console.error('Failed to reset rolling financial data', err);
      const message = err instanceof Error ? err.message : 'Failed to reset financial data';
      if (loadedPlan.current === binding) {
        setError(message);
        if (message.startsWith('Save committed,') || message.includes('changed; reload')) setLoadError(message);
      }
      return { success: false, error: message };
    } finally {
      saveInProgress.current = false;
    }
  }, [user, dataUid, loadError]);

  const binding = user && hydrated && loadedPlan.current?.uid === user.uid ? loadedPlan.current : null;
  const loadedPlanKind = binding?.kind ?? null;
  const rollingSnapshot = binding?.kind === 'rolling' ? binding.snapshot : null;
  const planKind: 'legacy' | 'rolling' = loadedPlanKind === 'rolling' ? 'rolling' : 'legacy';
  return {
    // Core state
    data,
    setData,
    fixed,
    setFixed,
    varExp,
    setVarExp,
    transactions,
    setTransactions,
    autoRollover,
    setAutoRollover,
    planStartDate,
    salaryDay,
    savingsStartIndex,
    windowStartOffset,
    setWindowStartOffset,
    setSalaryDay,
    resetPlanAnchor,
    resetRollingData,
    loadedPlanKind,
    rollingSnapshot,
    
    // Loading and error state
    isLoading,
    error,
    loadError,
    hydrated,
    planKind,
    
    // Persistence state
    lastSaved,
    baseUpdatedAt,
    saveConflict,
    setSaveConflict,
    
    // Operations
    saveData,
  };
}
