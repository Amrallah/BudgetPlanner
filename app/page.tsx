"use client";
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { DollarSign, Plus, Trash2, Save, Check, AlertTriangle, Clock, Wallet, PiggyBank, TrendingUp, Upload, Lock } from "lucide-react";
import CompensationModal, { getCompensationSourceIcon, getCompensationSourceColor, getCompensationSourceLabel } from "@/components/CompensationModal";
import type { CompensationOption } from "@/components/CompensationModal";
import { checkTransactionOverspend, applyCompensation, reverseCompensation } from "@/lib/compensation";
import Auth from "@/components/Auth";
import ThemeToggle from "@/components/ThemeToggle";
import { useAuth } from "@/components/AuthProvider";
import { useFinancialState } from "@/lib/hooks/useFinancialState";
import { useFixedExpenses } from "@/lib/hooks/useFixedExpenses";
import { useVariableExpenses } from "@/lib/hooks/useVariableExpenses";
import { useTransactions } from "@/lib/hooks/useTransactions";
import { useModalState } from "@/lib/hooks/useModalState";
import { useBudgetRebalanceModal } from "@/lib/hooks/useBudgetRebalanceModal";
import { useForceRebalanceModal } from "@/lib/hooks/useForceRebalanceModal";
import { useSalarySplitModal } from "@/lib/hooks/useSalarySplitModal";
import { useExtraSplitModal } from "@/lib/hooks/useExtraSplitModal";
import { useNewExpenseSplitModal } from "@/lib/hooks/useNewExpenseSplitModal";
import { useConfirmAction } from "@/lib/hooks/useConfirmAction";
import { useBudgetValidation } from "@/lib/hooks/useBudgetValidation";
import { useMonthSelection, getPayPeriodLabelDate } from "@/lib/hooks/useMonthSelection";
import IncomeSection from "@/components/IncomeSection";
import { type MonthlyFieldKey } from "@/components/MonthlySection";
import BudgetSection, { type BudgetField, type BudgetType, type SavingsField } from "@/components/BudgetSection";
import SetBudgetsModal, { type SetBudgetsPayload } from "@/components/SetBudgetsModal";
import TransactionModal, { type TransactionType } from "@/components/TransactionModal";
import ConfirmDialog from "@/components/ConfirmDialog";
import SetupSection from "@/components/SetupSection";
import AnalyticsSection from "@/components/AnalyticsSection";
import AdditionalFeaturesSection from "@/components/AdditionalFeaturesSection";
import UtilityCardsRow from "@/components/UtilityCardsRow";
import ExportFinancialDataButton from "@/components/ExportFinancialDataButton";
import RollingMigrationFlow from "@/components/RollingMigrationFlow";
import RollingPlanLifecycle from "@/components/RollingPlanLifecycle";
import { useBudgetsViewMode } from "@/lib/hooks/useBudgetsViewMode";
import { applyForceRebalanceAcrossMonths, extractIssueMonthIndices } from '@/lib/forceRebalance';
import { applySaveChanges } from '@/lib/saveChanges';
import { calculateMonthly } from "@/lib/calc";
import { applySetBudgets } from "@/lib/setBudgets";
import { computeAvailableBudget, computePlannedSavings } from "@/lib/budgetBalance";
import { applySalarySavingsReduction } from "@/lib/salarySavings";
import { advanceSalaryMonth, hasPendingBudgetRollover, type RolloverChoice } from "@/lib/salaryRollover";
import { sanitizeNumberInput, validateSplit, applyPendingToFixed } from '@/lib/uiHelpers';
import { computeFixedExpenseAmts, createExpenseRecurrence } from '@/lib/newExpenseAmts';
import { signOut } from 'firebase/auth';
import { auth } from '@/lib/firebase';
import type {
  Split,
  Change,
  FixedExpense,
  DataItem,
  VarExp,
  CompensationSource,
  Tx,
  ExtraAlloc,
  Transactions
} from '@/lib/types';
import type {
  TransactionEdit,
  AdjustmentHistory,
  LastExtraApply,
  ExpenseEdit,
  SetupStep
} from '@/lib/hooks/types';

export default function FinancialPlanner() {
  const { user } = useAuth();
  const [resetGeneration, setResetGeneration] = useState(0);
  return <FinancialPlannerSession key={`${user?.uid ?? 'signed-out'}:${resetGeneration}`} onResetComplete={() => setResetGeneration(value => value + 1)} />;
}

function FinancialPlannerSession({ onResetComplete }: { onResetComplete: () => void }) {
  const sessionActive = useRef(false);
  useEffect(() => {
    sessionActive.current = true;
    return () => { sessionActive.current = false; };
  }, []);
  const completeActiveSession = () => {
    if (sessionActive.current) onResetComplete();
  };
  const rollingEnabled = process.env.NEXT_PUBLIC_ROLLING_PLANS === 'true';
  // Financial state hook (manages data, fixed, varExp, transactions, autoRollover, loading, saving).
  // Called before useMonthSelection so the user's actual plan start date (resolved
  // from Firestore, or "today" for brand-new registrations) can anchor the month range.
  const {
    data,
    setData,
    fixed,
    setFixed,
    varExp: varExpFromState,
    setVarExp: setVarExpState,
    transactions: transactionsFromState,
    setTransactions: setTransactionsState,
    autoRollover,
    setAutoRollover,
    planStartDate,
    salaryDay,
    savingsStartIndex,
    windowStartOffset,
    setSalaryDay,
    resetPlanAnchor,
    resetRollingData,
    hydrated: financialHydrated,
    loadError,
    planKind,
    loadedPlanKind,
    rollingSnapshot,
    lastSaved,
    saveConflict,
    setSaveConflict,
    saveData
  } = useFinancialState({ rollingEnabled });
  const { months, sel, setSel, currentIndex } = useMonthSelection(
    { count: data.length, startDate: planStartDate, offset: windowStartOffset, salaryDay }
  );
  // Budgets card layout preference (all 3 budgets side-by-side vs one at a time via tabs).
  const { viewMode: budgetsViewMode, setViewMode: setBudgetsViewMode } = useBudgetsViewMode();
  const [showAdd, setShowAdd] = useState(false);
  const [newExp, setNewExp] = useState({ name: '', amt: 0, type: 'monthly', start: currentIndex, duration: '' });
  const [adj, setAdj] = useState({ groc: 0, ent: 0, save: 0 });
  const [editPrev, setEditPrev] = useState(false);
  const [hasChanges, setHasChangesState] = useState(false);
  const changeVersion = useRef(0);
  const setHasChanges = useCallback((changed: boolean) => {
    if (changed) changeVersion.current++;
    setHasChangesState(changed);
  }, []);
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [pendingChanges, setPendingChanges] = useState<Change[]>([]);
  const [newTrans, setNewTrans] = useState<Record<'groc'|'ent', string>>({ groc: '', ent: '' });
  const [showRollover, setShowRollover] = useState(false);
  const [rolloverChoice, setRolloverChoice] = useState<RolloverChoice>('carryToBudgets');
  const [rolloverConfirmOpen, setRolloverConfirmOpen] = useState(false);
  const [rolloverError, setRolloverError] = useState<string | null>(null);
  // Generic confirm popup used to replace native window.confirm() dialogs so every
  // confirmation in the app has the same look/feel and always offers a Cancel that
  // simply closes without applying anything. Supports chained/nested confirms.
  const { confirmAction, askConfirm, handleConfirm: handleConfirmAction, handleCancel: handleCancelAction } = useConfirmAction();
  const [editSpent, setEditSpent] = useState({ groc: false, ent: false });
  const [applyFuture, setApplyFuture] = useState(false);
  const [savingEdited, setSavingEdited] = useState(false);
  const [applySavingsForward, setApplySavingsForward] = useState<number | null>(null);
  // "Set Budgets" modal - the supported way to set the 3 budgets as exact amounts, for the
  // selected month or in bulk across a range of months.
  const [setBudgetsOpen, setSetBudgetsOpen] = useState(false);
  const [splitError, setSplitError] = useState('');
  const [entSavingsPercent, setEntSavingsPercent] = useState(10);
  const [withdrawAmount, setWithdrawAmount] = useState(0);
  const [editingGroc, setEditingGroc] = useState(false);
  const [editingEnt, setEditingEnt] = useState(false);
  const [whatIfSalaryDelta, setWhatIfSalaryDelta] = useState(0);
  const [whatIfGrocCut, setWhatIfGrocCut] = useState(false);
  const [entInput, setEntInput] = useState('');
  const [grocInput, setGrocInput] = useState('');
  const [extraIncInitial, setExtraIncInitial] = useState<number>(0);
  const [salaryInitial, setSalaryInitial] = useState<number>(0);
  const [savingsInitial, setSavingsInitial] = useState<number>(0);
  const [grocInitial, setGrocInitial] = useState<number>(0);
  const [entInitial, setEntInitial] = useState<number>(0);
  const [incomeBeforeEdit, setIncomeBeforeEdit] = useState<number>(0);
  const [extraIncBeforeEdit, setExtraIncBeforeEdit] = useState<number>(0);
  const [saveBeforeEdit, setSaveBeforeEdit] = useState<number>(0);
  const [grocBeforeEdit, setGrocBeforeEdit] = useState<number>(0);
  const [entBeforeEdit, setEntBeforeEdit] = useState<number>(0);
  const [salaryModalSessionCaptured, setSalaryModalSessionCaptured] = useState(false);
  const [extraModalSessionCaptured, setExtraModalSessionCaptured] = useState(false);
  const [budgetModalSessionCaptured, setBudgetModalSessionCaptured] = useState<{ groc: boolean; ent: boolean }>({ groc: false, ent: false });
  const [lastAddedExpenseId, setLastAddedExpenseId] = useState<number | null>(null);
  const [lastExtraApply, setLastExtraApply] = useState<LastExtraApply | null>(null);
  const {
    changeModal,
    setChangeModal,
    deleteModal,
    setDeleteModal,
    transModal,
    setTransModal,
    undoPrompt,
    setUndoPrompt
  } = useModalState();
  const {
    budgetRebalanceModal,
    budgetRebalanceError,
    budgetRebalanceApplyFuture,
    setBudgetRebalanceModal,
    setValidationError: setBudgetRebalanceError,
    setApplyFuture: setBudgetRebalanceApplyFuture
  } = useBudgetRebalanceModal();
  const {
    forceRebalanceOpen,
    forceRebalanceError,
    forceRebalanceValues,
    forceRebalanceTarget,
    forceRebalanceInitialized,
    selectedOption,
    setForceRebalanceOpen,
    setForceRebalanceError,
    setForceRebalanceValues,
    setForceRebalanceTarget,
    setSelectedOption
  } = useForceRebalanceModal();
  const {
    salarySplitActive,
    salarySplitAdj,
    salarySplitError,
    salarySplitApplyFuture,
    openSalarySplit,
    closeSalarySplit,
    setAllAdjustments: setSalarySplitAdj,
    setError: setSalarySplitError,
    setApplyFuture: setSalarySplitApplyFuture
  } = useSalarySplitModal();
  const setSalarySplitActive = useCallback((value: boolean) => (value ? openSalarySplit() : closeSalarySplit()), [closeSalarySplit, openSalarySplit]);
  const {
    extraSplitActive,
    extraAdj,
    extraSplitError,
    openExtraSplit,
    closeExtraSplit,
    setAllAdjustments: setExtraAdj,
    setError: setExtraSplitError
  } = useExtraSplitModal();
  const setExtraSplitActive = useCallback((value: boolean) => (value ? openExtraSplit() : closeExtraSplit()), [closeExtraSplit, openExtraSplit]);
  const {
    newExpenseSplit,
    newExpenseSplitError,
    setNewExpenseSplit,
    setError: setNewExpenseSplitError
  } = useNewExpenseSplitModal();
  const [editingExpenseDraft, setEditingExpenseDraft] = useState<Record<string, string>>({});
  const [editingExpenseOriginal, setEditingExpenseOriginal] = useState<ExpenseEdit | null>(null);

  // Variable expense management hook
  const {
    varExp,
    setVarExp
  } = useVariableExpenses(varExpFromState, setVarExpState);

  // Transaction management hook
  const {
    transactions,
    setTransactions
  } = useTransactions(transactionsFromState, setTransactionsState);

  const { validateBudgetBalance, checkForIssues, evaluateManualRebalance } = useBudgetValidation({
    data, varExp, fixed, months, hydrated: financialHydrated,
    includePreviousSavingsFrom: savingsStartIndex
  });
  const [transEdit, setTransEdit] = useState<TransactionEdit>({ idx: null, value: '' });
  const [compModalState, setCompModalState] = useState<{
    open: boolean;
    mode: 'add' | 'edit';
    type: 'groc' | 'ent';
    amount: number;
    overspend: number;
    options: CompensationOption[];
  }>({ open: false, mode: 'add', type: 'groc', amount: 0, overspend: 0, options: [] });
  const [pendingTx, setPendingTx] = useState<{ type: 'groc' | 'ent'; amount: number } | null>(null);
  const [pendingEdit, setPendingEdit] = useState<{
    type: 'groc' | 'ent';
    monthIdx: number;
    txIdx: number;
    amount: number;
    baseVar: VarExp;
    baseData: DataItem[];
  } | null>(null);
  const [budgetBalanceIssues, setBudgetBalanceIssues] = useState<string[]>([]);
  const [lastAdjustments, setLastAdjustments] = useState<AdjustmentHistory>({});

  // Setup wizard state
  const [showSetup, setShowSetup] = useState<boolean | undefined>(undefined);
  const [rollingResetOpen, setRollingResetOpen] = useState(false);
  const [rollingResetDay, setRollingResetDay] = useState('');
  const [rollingResetError, setRollingResetError] = useState('');
  const [rollingResetting, setRollingResetting] = useState(false);
  const rollingResetInProgress = useRef(false);
  const [setupStep, setSetupStep] = useState<SetupStep>('prev');
  const [setupPrev, setSetupPrev] = useState('');
  const [setupSalary, setSetupSalary] = useState('');
  const [setupSalaryApplyAll, setSetupSalaryApplyAll] = useState(false);
  const [setupSalaryDay, setSetupSalaryDay] = useState(String(salaryDay));
  const [setupExtraInc, setSetupExtraInc] = useState('0');
  const [setupSave, setSetupSave] = useState('');
  const [setupGroc, setSetupGroc] = useState('');
  const [setupEnt, setSetupEnt] = useState('');
  const [setupBudgetsApplyAll, setSetupBudgetsApplyAll] = useState(false);

  // Fixed expense management
  const {
    setupFixedExpenses,
    setupFixedName,
    setSetupFixedName,
    setupFixedAmt,
    setSetupFixedAmt,
    setupError,
    setSetupError,
    handleAddFixedExpense,
    handleRemoveFixedExpense,
    createFromSetup
  } = useFixedExpenses();

  const { user, loading: authLoading } = useAuth();
  const [rollingCheckedUid, setRollingCheckedUid] = useState<string | null>(null);
  const [migrationDeferredUid, setMigrationDeferredUid] = useState<string | null>(null);
  const [rollingReviewDeferred, setRollingReviewDeferred] = useState(false);
  const [rollingGateError, setRollingGateError] = useState('');
  const [manualAdvanceNeedsSave, setManualAdvanceNeedsSave] = useState(false);
  const [manualAdvanceSaving, setManualAdvanceSaving] = useState(false);
  const migrationRequired = Boolean(rollingEnabled && user && loadedPlanKind === 'legacy' && migrationDeferredUid !== user.uid);
  const rollingCheckRequired = Boolean(rollingEnabled && user && loadedPlanKind === 'rolling' && rollingCheckedUid !== user.uid);
  const plannerReady = !rollingEnabled || Boolean(loadedPlanKind && !migrationRequired && !rollingCheckRequired);

  useEffect(() => {
    if (rollingEnabled && user && loadedPlanKind === 'new') setRollingCheckedUid(user.uid);
  }, [rollingEnabled, user, loadedPlanKind]);

  // Tracks the most recent fully-valid (no budget balance issues) snapshot of the core
  // budget arrays, so the Force Rebalance popup's Cancel button can revert to "the state
  // right before whatever edit made a month invalid" instead of just closing and leaving
  // the invalid data in place.
  const lastValidBudgetSnapshotRef = useRef<{ data: DataItem[]; varExp: VarExp; fixed: FixedExpense[] } | null>(null);

  const recomputeBudgetIssues = useCallback((opts?: { dataOverride?: DataItem[]; varOverride?: VarExp; fixedOverride?: FixedExpense[] }) => {
    const result = checkForIssues(opts);

    setBudgetBalanceIssues(result.issues);

    if (result.issues.length === 0) {
      const validData = opts?.dataOverride ?? data;
      const validVar = opts?.varOverride ?? varExp;
      const validFixed = opts?.fixedOverride ?? fixed;
      lastValidBudgetSnapshotRef.current = {
        data: validData.map(d => ({ ...d })),
        varExp: { ...validVar, grocBudg: [...validVar.grocBudg], entBudg: [...validVar.entBudg] },
        fixed: validFixed.map(f => ({ ...f, amts: [...f.amts], spent: [...f.spent] }))
      };
      setForceRebalanceOpen(false);
      setForceRebalanceError('');
      setForceRebalanceTarget(null);
      forceRebalanceInitialized.current = false;
      return;
    }

    if (result.firstIssue) {
      setForceRebalanceTarget(result.firstIssue.idx);
      // Only set initial values if modal is not already open or values haven't been initialized
      if (!forceRebalanceOpen || !forceRebalanceInitialized.current) {
        setForceRebalanceValues({ save: result.firstIssue.saveTotal, groc: result.firstIssue.grocTotal, ent: result.firstIssue.entTotal });
        forceRebalanceInitialized.current = true;
      }
      setForceRebalanceError('');
      setForceRebalanceOpen(true);
    } else {
      // If there are issues but no summary, keep modal closed to avoid loops
      setForceRebalanceOpen(false);
    }
  }, [
    checkForIssues,
    data,
    fixed,
    varExp,
    forceRebalanceInitialized,
    forceRebalanceOpen,
    setBudgetBalanceIssues,
    setForceRebalanceError,
    setForceRebalanceOpen,
    setForceRebalanceTarget,
    setForceRebalanceValues
  ]);

  const recomputeBudgetIssuesRef = useRef(recomputeBudgetIssues);
  useEffect(() => {
    recomputeBudgetIssuesRef.current = recomputeBudgetIssues;
  }, [recomputeBudgetIssues]);

  // Detect if a newly added fixed expense vanishes after the confirm handler ran
  useEffect(() => {
    if (lastAddedExpenseId === null) return;
    const exists = fixed.some(f => f.id === lastAddedExpenseId);
    if (!exists) {
      console.warn('New fixed expense missing after render', {
        lastAddedExpenseId,
        fixedSummary: fixed.map((f, idx) => ({ idx, id: f.id, name: f.name, amt: f.amts[sel] })),
        pendingChanges,
        budgetBalanceIssuesCount: budgetBalanceIssues.length,
        hasChanges
      });
    }
  }, [fixed, lastAddedExpenseId, pendingChanges, budgetBalanceIssues.length, hasChanges, sel]);

  // Sync setup wizard visibility with hook's hydration (loading spinner is derived
  // directly from authLoading/financialHydrated at render time - see the early
  // `if (authLoading || !financialHydrated) return <spinner>` below).
  useEffect(() => {
    if (financialHydrated) {
      // Auto-manage wizard visibility based on data existence
      // Don't interfere if wizard is actively being used (user has entered data in wizard fields)
      const hasWizardInput = setupPrev || setupSalary || setupExtraInc !== '0' || setupFixedExpenses.length > 0 || setupSave || setupGroc || setupEnt;
      const isActivelyUsingWizard = showSetup && setupStep !== 'prev' && hasWizardInput;

      if (user && !isActivelyUsingWizard) {
        // Check if user has existing data in the main app state
        const hasData = data.some(d => d.inc > 0 || d.save > 0) || fixed.length > 0;

        // Only update showSetup state after we know whether data exists
        setShowSetup(!hasData);
      }
    }
  }, [financialHydrated, user, data, fixed, setupStep, setupPrev, setupSalary, setupExtraInc, setupFixedExpenses, setupSave, setupGroc, setupEnt]);

  // Run budget check only on initial load (see loadFromFirestore) and explicit actions

  // Keep the Setup wizard's salary-day field in sync with the real, persisted
  // salaryDay whenever the wizard (re)opens - e.g. it may have finished loading
  // from Firestore after the wizard's input state was first initialized, or the
  // wizard may be reopening after "delete all data" wiped month data (but not
  // the payday setting). Only runs on the open transition, so it won't clobber
  // whatever the user is actively typing mid-wizard.
  useEffect(() => {
    if (showSetup) {
      setSetupSalaryDay(String(salaryDay));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSetup]);

  const handleApplyUndo = useCallback(() => {
    if (!undoPrompt) return;
    if (undoPrompt.kind === 'salary' && lastAdjustments.salary) {
      const revertedData = [...data].map(d => ({ ...d }));
      const revertedVar = {
        ...varExp,
        grocBudg: [...varExp.grocBudg],
        entBudg: [...varExp.entBudg]
      };
      lastAdjustments.salary.dataSnapshots.forEach(snap => {
        revertedData[snap.idx] = { ...snap.data };
      });
      lastAdjustments.salary.varSnapshots.forEach(snap => {
        revertedVar.grocBudg[snap.idx] = snap.grocBudg;
        revertedVar.entBudg[snap.idx] = snap.entBudg;
      });
      setData(revertedData);
      setVarExp(revertedVar);
      setLastAdjustments(prev => ({ ...prev, salary: undefined }));
    } else if (undoPrompt.kind === 'budget' && lastAdjustments.budget) {
      const revertedData = [...data].map(d => ({ ...d }));
      const revertedVar = {
        ...varExp,
        grocBudg: [...varExp.grocBudg],
        entBudg: [...varExp.entBudg]
      };
      lastAdjustments.budget.dataSnapshots.forEach(snap => {
        revertedData[snap.idx] = { ...snap.data };
      });
      lastAdjustments.budget.varSnapshots.forEach(snap => {
        revertedVar.grocBudg[snap.idx] = snap.grocBudg;
        revertedVar.entBudg[snap.idx] = snap.entBudg;
      });
      setData(revertedData);
      setVarExp(revertedVar);
      setLastAdjustments(prev => ({ ...prev, budget: undefined }));
    } else if (undoPrompt.kind === 'extra' && lastAdjustments.extra) {
      const n = [...data].map(d => ({ ...d }));
      const tcopy = { groc: transactions.groc.map(a=>a.slice()), ent: transactions.ent.map(a=>a.slice()), extra: transactions.extra.map(a=>a.slice()) } as { groc: Tx[][]; ent: Tx[][]; extra: ExtraAlloc[][] };
      const selIdx = lastAdjustments.extra.sel;
      if (lastAdjustments.extra.txIdx !== null && tcopy.extra[selIdx][lastAdjustments.extra.txIdx]) {
        tcopy.extra[selIdx].splice(lastAdjustments.extra.txIdx, 1);
      }
      n[selIdx].grocExtra = lastAdjustments.extra.prev.grocExtra;
      n[selIdx].entExtra = lastAdjustments.extra.prev.entExtra;
      n[selIdx].saveExtra = lastAdjustments.extra.prev.saveExtra;
      n[selIdx].extraInc = lastAdjustments.extra.prev.extraInc;
      n[selIdx].inc = lastAdjustments.extra.prev.inc;
      setData(n);
      setTransactions(tcopy);
      setLastAdjustments(prev => ({ ...prev, extra: undefined }));
    } else if (undoPrompt.kind === 'newExpense' && lastAdjustments.newExpense) {
      const revertedData = [...data].map(d => ({ ...d }));
      const revertedVar = {
        ...varExp,
        grocBudg: [...varExp.grocBudg],
        entBudg: [...varExp.entBudg]
      };
      lastAdjustments.newExpense.dataSnapshots.forEach(snap => {
        revertedData[snap.idx] = { ...snap.data };
      });
      lastAdjustments.newExpense.varSnapshots.forEach(snap => {
        revertedVar.grocBudg[snap.idx] = snap.grocBudg;
        revertedVar.entBudg[snap.idx] = snap.entBudg;
      });
      const revertedFixed = lastAdjustments.newExpense.fixedBefore.map(f => ({ ...f, amts: [...f.amts], spent: [...f.spent] }));
      setData(revertedData);
      setVarExp(revertedVar);
      setFixed(revertedFixed);
      setLastAdjustments(prev => ({ ...prev, newExpense: undefined }));
    }
    setUndoPrompt(null);
    setHasChanges(true);
  }, [data, lastAdjustments, setData, setFixed, setHasChanges, setLastAdjustments, setTransactions, setUndoPrompt, setVarExp, transactions, undoPrompt, varExp]);


  // Warn before leaving with unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasChanges) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [hasChanges]);

  const handleSetupNext = () => {
    setSetupError('');
    if (setupStep === 'prev') {
      const prevVal = parseFloat(setupPrev || '0');
      if (prevVal < 0) {
        setSetupError('Previous savings must be a positive number');
        return;
      }
      const n = [...data];
      n[0].prev = prevVal;
      n[0].prevManual = true;
      setData(n);
      setSetupStep('salary');
      setHasChanges(true);
    } else if (setupStep === 'salary') {
      const salVal = parseFloat(setupSalary || '0');
      if (salVal < 0) {
        setSetupError('Salary must be a positive number');
        return;
      }
      const salaryDayVal = parseInt(setupSalaryDay || '25', 10);
      if (!Number.isFinite(salaryDayVal) || salaryDayVal < 1 || salaryDayVal > 31) {
        setSetupError('Salary day must be a number between 1 and 31');
        return;
      }
      setSalaryDay(salaryDayVal);
      const n = [...data];
      n[0].inc = salVal;
      n[0].baseSalary = salVal;
      if (setupSalaryApplyAll) {
        for (let i = 1; i < n.length; i++) {
          n[i].inc = salVal;
          n[i].baseSalary = salVal;
        }
      }
      setData(n);
      setSetupStep('extraInc');
      setHasChanges(true);
    } else if (setupStep === 'extraInc') {
      const extraVal = parseFloat(setupExtraInc || '0');
      if (extraVal < 0) {
        setSetupError('Extra income must be a positive number');
        return;
      }
      const n = [...data];
      n[0].extraInc = extraVal;
      setData(n);
      setSetupStep('fixedExpenses');
      setHasChanges(true);
    } else if (setupStep === 'fixedExpenses') {
      // Fixed expenses validation passed, move to next step
      setSetupStep('budgets');
      setHasChanges(true);
    } else if (setupStep === 'budgets') {
      const salVal = parseFloat(setupSalary || '0');
      const extraVal = parseFloat(setupExtraInc || '0');
      const fixedTotal = setupFixedExpenses.reduce((sum, f) => sum + parseFloat(f.amt || '0'), 0);
      const saveVal = parseFloat(setupSave || '0');
      const grocVal = parseFloat(setupGroc || '0');
      const entVal = parseFloat(setupEnt || '0');
      
      if (saveVal < 0 || grocVal < 0 || entVal < 0) {
        setSetupError('All budgets must be positive numbers');
        return;
      }
      
      const available = salVal + extraVal - fixedTotal;
      const needed = saveVal + grocVal + entVal;
      if (needed > available) {
        setSetupError(`Total budgets (${needed.toFixed(0)} SEK) exceed available funds (${available.toFixed(0)} SEK)`);
        return;
      }
      
      const n = [...data];
      n[0].inc = salVal;
      n[0].baseSalary = salVal;
      n[0].extraInc = extraVal;
      n[0].save = saveVal;
      n[0].defSave = saveVal;
      
      const nv = {...varExp, grocBudg: varExp.grocBudg.slice(), entBudg: varExp.entBudg.slice()};
      nv.grocBudg[0] = grocVal;
      nv.entBudg[0] = entVal;
      
      // Create fixed expenses from user input using hook function
      const createdFixed: FixedExpense[] = createFromSetup(data.length);
      createdFixed.forEach(expense => {
        expense.recurrence = createExpenseRecurrence({
          startDate: months[0].date,
          type: setupBudgetsApplyAll ? 'monthly' : 'once',
          amt: expense.amts[0],
        });
      });
      
      if (setupBudgetsApplyAll) {
        for (let i = 1; i < n.length; i++) {
          n[i].save = saveVal;
          n[i].defSave = saveVal;
          nv.grocBudg[i] = grocVal;
          nv.entBudg[i] = entVal;
          // Apply fixed expenses to all months
          createdFixed.forEach(f => {
            f.amts[i] = f.amts[0];
          });
        }
      }
      
      setData(n);
      setVarExp(nv);
      setFixed(createdFixed);
      setShowSetup(false);
      setHasChanges(true);
    }
  };

  const handleSetupLogout = useCallback(async () => {
    try {
      await signOut(auth);
    } catch (err) {
      console.error('Failed to log out from setup wizard', err);
      setSetupError('Failed to log out. Please try again.');
    }
  }, [setSetupError]);

  // Reset split-related states on month change
  useEffect(() => {
    setSavingEdited(false);
    setAdj({ groc: 0, ent: 0, save: 0 });
    setExtraSplitActive(false);
    setExtraAdj({ groc: 0, ent: 0, save: 0 });
    setSplitError('');
    setExtraSplitError('');
    setWithdrawAmount(0);
  }, [sel, setAdj, setExtraAdj, setExtraSplitActive, setExtraSplitError, setSavingEdited, setSplitError, setWithdrawAmount]);

  // Clear baseline capture flags when salary split modal closes
  useEffect(() => {
    if (!salarySplitActive) {
      setSalaryModalSessionCaptured(false);
    }
  }, [salarySplitActive]);

  // Clear baseline capture flags when extra split modal closes
  useEffect(() => {
    if (!extraSplitActive) {
      setExtraModalSessionCaptured(false);
    }
  }, [extraSplitActive]);

  // Clear baseline capture flags when budget editing ends (when not editing either budget)
  useEffect(() => {
    if (!editingGroc && !editingEnt) {
      setBudgetModalSessionCaptured({ groc: false, ent: false });
    }
  }, [editingGroc, editingEnt]);

  const calcResult = useMemo(() => calculateMonthly({
    data, fixed, varExp, months, now: new Date(), includePreviousSavingsFrom: savingsStartIndex
  }), [data, fixed, varExp, months, savingsStartIndex]);
  const calc = calcResult.items;

  

  // Auto-rollover logic (must be after calc is defined)
  useEffect(() => {
    if (!financialHydrated || !plannerReady || !autoRollover || !calc || calc.length === 0) return;
    
    const now = new Date();
    const nextData = data.map(d => ({ ...d }));
    let changed = false;
    calc.forEach((monthData, i) => {
      if (!hasPendingBudgetRollover(nextData, i)) return;
      
      const rolloverDate = new Date(monthData.date);
      rolloverDate.setDate(rolloverDate.getDate() + 5);
      
      const prevMonth = calc[i - 1];
      if (now >= rolloverDate && (prevMonth.grocRem > 0 || prevMonth.entRem > 0)) {
        const rolloverAmt = prevMonth.grocRem + prevMonth.entRem;
        if (rolloverAmt > 0) {
          nextData[i].rolloverIncome = (nextData[i].rolloverIncome || 0) + rolloverAmt;
          nextData[i].rolloverProcessed = true;
          changed = true;
        }
      }
    });
    if (changed) {
      setData(nextData);
      setHasChanges(true);
    }
  }, [financialHydrated, plannerReady, autoRollover, calc, data, setData, setHasChanges]);

  const cur = calc[sel];

  const isMonthLocked = Boolean(data[sel]?.monthLocked);
  const isEntertainmentLocked = Boolean(data[sel]?.entBudgLocked || isMonthLocked);
  const isEndOfRange = sel >= data.length - 1;
  const isProcessedMonth = Boolean(data[sel]?.rolloverProcessed);
  let activeManualIndex = currentIndex;
  while (activeManualIndex < data.length - 1 && data[activeManualIndex]?.monthLocked) {
    activeManualIndex++;
  }
  const isActiveManualMonth = sel === activeManualIndex && !isMonthLocked;
  const noRolloverLeftovers = cur.grocRem === 0 && cur.entRem === 0;
  const manualAdvanceDisabled = isEndOfRange || isProcessedMonth;
  const manualAdvanceReason = isEndOfRange
    ? 'You are at the final planned month.'
    : isProcessedMonth
      ? 'This month has already been processed.'
      : '';

  // Savings block for the Budgets card - the 3rd "bucket" alongside Groceries/Entertainment.
  const savingsField: SavingsField = useMemo(() => {
    const saveExtra = data[sel].saveExtra || 0;
    const saveBonus = data[sel].saveBonus || 0;
    const saveBase = data[sel].save;
    const savingsIsDerived = sel >= savingsStartIndex;
    const savingsTotal = savingsIsDerived
      ? computePlannedSavings(sel, data, varExp, fixed, savingsStartIndex)
      : saveBase + saveBonus + saveExtra;
    // Only show the "Base X" breakdown when base is non-negative - once compensation/edits have
    // pulled more than the base itself (base goes negative), showing "Base -100" is confusing;
    // the total is still exactly correct, just no longer meaningfully split into "base + extra".
    const savingsLabel = savingsIsDerived
      ? 'Savings (calculated)'
      : (saveBonus > 0 || saveExtra > 0)
      ? (saveBase >= 0
          ? `Savings (Base ${saveBase.toFixed(0)}${saveBonus > 0 ? ` +${saveBonus.toFixed(0)} freed` : ''}${saveExtra > 0 ? ` +${saveExtra.toFixed(0)} extra` : ''})`
          : 'Savings')
      : 'Savings';

    return {
      label: savingsLabel,
      value: savingsTotal,
      editable: !isMonthLocked && !savingsIsDerived,
      previousValue: cur.prev,
      previousEditable: editPrev && !isMonthLocked
    };
  }, [cur.prev, savingsStartIndex, data, editPrev, fixed, isMonthLocked, sel, varExp]);

  // Current TOTALS (base + bonus + extra) for the selected month, used to seed the Set Budgets modal.
  const currentBudgetTotals = useMemo(() => ({
    groc: varExp.grocBudg[sel] + data[sel].grocBonus + (data[sel].grocExtra || 0),
    ent: varExp.entBudg[sel] + data[sel].entBonus + (data[sel].entExtra || 0),
    save: sel >= savingsStartIndex
      ? computePlannedSavings(sel, data, varExp, fixed, savingsStartIndex)
      : data[sel].save + (data[sel].saveBonus || 0) + (data[sel].saveExtra || 0)
  }), [savingsStartIndex, data, fixed, sel, varExp]);

  const handleApplySetBudgets = (payload: SetBudgetsPayload) => {
    const { data: nextData, varExp: nextVar } = applySetBudgets({
      months: payload.months,
      targets: payload.targets,
      distribution: payload.distribution,
      data,
      varExp,
      fixed,
      includePreviousSavingsFrom: savingsStartIndex
    });
    setData(nextData);
    setVarExp(nextVar);
    // Any pending single-field rebalance prompt is now stale - the modal set exact amounts.
    setBudgetRebalanceModal(null);
    setBudgetRebalanceError('');
    setSetBudgetsOpen(false);
    setHasChanges(true);
  };

  const budgetFields: BudgetField[] = useMemo<BudgetField[]>(() => ([    {
      type: 'groc',
      label: '🛒 Groceries',
      totalBudget: varExp.grocBudg[sel] + data[sel].grocBonus + (data[sel].grocExtra || 0),
      baseBudget: varExp.grocBudg[sel],
      bonus: data[sel].grocBonus,
      extra: data[sel].grocExtra || 0,
      spent: varExp.grocSpent[sel],
      remaining: cur.grocRem,
      isEditing: editingGroc && !isMonthLocked,
      inputValue: grocInput,
      editSpent: editSpent.groc && !isMonthLocked,
      recentTransactions: transactions.groc[sel]?.slice(-5) || [],
      newTransactionValue: newTrans.groc,
      locked: isMonthLocked
    },
    {
      type: 'ent',
      label: '🎭 Entertainment',
      totalBudget: cur.entBudg,
      baseBudget: varExp.entBudg[sel],
      bonus: data[sel].entBonus,
      extra: data[sel].entExtra || 0,
      spent: varExp.entSpent[sel],
      remaining: cur.entRem,
      isEditing: editingEnt && !isEntertainmentLocked,
      inputValue: entInput,
      editSpent: editSpent.ent && !isEntertainmentLocked,
      recentTransactions: transactions.ent[sel]?.slice(-5) || [],
      newTransactionValue: newTrans.ent,
      locked: isEntertainmentLocked
    }
  ]), [cur.entBudg, cur.entRem, cur.grocRem, data, editSpent.ent, editSpent.groc, editingEnt, editingGroc, entInput, grocInput, isEntertainmentLocked, isMonthLocked, newTrans.ent, newTrans.groc, sel, transactions.ent, transactions.groc, varExp.entBudg, varExp.entSpent, varExp.grocBudg, varExp.grocSpent]);

  const handleBudgetFocus = (type: BudgetType) => {
    const lockedForType = type === 'ent' ? isEntertainmentLocked : isMonthLocked;
    if (lockedForType) return;
    if (type === 'groc') {
      setEditingGroc(true);
      if (!budgetModalSessionCaptured.groc) {
        const currentTotal = varExp.grocBudg[sel] + data[sel].grocBonus + (data[sel].grocExtra || 0);
        setGrocInput(String(currentTotal));
        setGrocInitial(currentTotal);
        setGrocBeforeEdit(currentTotal); // Capture baseline once per edit session
        setBudgetModalSessionCaptured(prev => ({ ...prev, groc: true }));
      }
    } else if (type === 'ent') {
      setEditingEnt(true);
      if (!budgetModalSessionCaptured.ent) {
        const currentTotal = varExp.entBudg[sel] + data[sel].entBonus + (data[sel].entExtra || 0);
        setEntInput(String(currentTotal));
        setEntInitial(currentTotal);
        setEntBeforeEdit(currentTotal); // Capture baseline once per edit session
        setBudgetModalSessionCaptured(prev => ({ ...prev, ent: true }));
      }
    }
  };

  const handleBudgetChange = (type: BudgetType, value: string) => {
    const lockedForType = type === 'ent' ? isEntertainmentLocked : isMonthLocked;
    if (lockedForType) return;
    if (type === 'groc') {
      setGrocInput(value);
    } else if (type === 'ent') {
      setEntInput(value);
    }
  };

  const handleBudgetBlur = (type: BudgetType, value: string) => {
    const lockedForType = type === 'ent' ? isEntertainmentLocked : isMonthLocked;
    if (lockedForType) return;
    const val = sanitizeNumberInput(value);
    if (type === 'groc') {
      const currentTotal = grocBeforeEdit; // Use captured value from first focus
      const difference = val - currentTotal;

      if (lastAdjustments.budget && lastAdjustments.budget.type === 'groc' && Math.abs(val - lastAdjustments.budget.oldVal) < 0.01 && lastAdjustments.budget.months.includes(sel)) {
        if (!hasChanges) {
          setUndoPrompt({ kind: 'budget', payload: lastAdjustments.budget });
        } else {
          const revertedData = [...data].map(d => ({ ...d }));
          const revertedVar = {
            ...varExp,
            grocBudg: [...varExp.grocBudg],
            entBudg: [...varExp.entBudg]
          };
          lastAdjustments.budget.dataSnapshots.forEach(snap => {
            revertedData[snap.idx] = { ...snap.data };
          });
          lastAdjustments.budget.varSnapshots.forEach(snap => {
            revertedVar.grocBudg[snap.idx] = snap.grocBudg;
            revertedVar.entBudg[snap.idx] = snap.entBudg;
          });
          setData(revertedData);
          setVarExp(revertedVar);
          setBudgetRebalanceModal(null);
          setBudgetRebalanceError('');
          setBudgetRebalanceApplyFuture(false);
          setLastAdjustments(prev => ({ ...prev, budget: undefined }));
          setHasChanges(true);
        }
        setEditingGroc(false);
        setGrocInput('');
        return;
      }

      setEditingGroc(false);
      setGrocInput('');

      if (Math.abs(difference) > 0.01) {
        setBudgetRebalanceModal({ 
          type: 'groc', 
          oldVal: currentTotal, 
          newVal: val, 
          split: { a: 0, b: 0 } 
        });
        setBudgetRebalanceError('');
      }
    } else if (type === 'ent') {
      const currentTotal = entBeforeEdit; // Use captured value from first focus
      const difference = val - currentTotal;

      if (lastAdjustments.budget && lastAdjustments.budget.type === 'ent' && Math.abs(val - lastAdjustments.budget.oldVal) < 0.01 && lastAdjustments.budget.months.includes(sel)) {
        if (!hasChanges) {
          setUndoPrompt({ kind: 'budget', payload: lastAdjustments.budget });
        } else {
          const revertedData = [...data].map(d => ({ ...d }));
          const revertedVar = {
            ...varExp,
            grocBudg: [...varExp.grocBudg],
            entBudg: [...varExp.entBudg]
          };
          lastAdjustments.budget.dataSnapshots.forEach(snap => {
            revertedData[snap.idx] = { ...snap.data };
          });
          lastAdjustments.budget.varSnapshots.forEach(snap => {
            revertedVar.grocBudg[snap.idx] = snap.grocBudg;
            revertedVar.entBudg[snap.idx] = snap.entBudg;
          });
          setData(revertedData);
          setVarExp(revertedVar);
          setBudgetRebalanceModal(null);
          setBudgetRebalanceError('');
          setBudgetRebalanceApplyFuture(false);
          setLastAdjustments(prev => ({ ...prev, budget: undefined }));
          setHasChanges(true);
        }
        setEditingEnt(false);
        setEntInput('');
        return;
      }
      
      setEditingEnt(false);
      setEntInput('');
      
      if (Math.abs(difference) > 0.01) {
        setBudgetRebalanceModal({ 
          type: 'ent', 
          oldVal: currentTotal, 
          newVal: val, 
          split: { a: 0, b: 0 } 
        });
        setBudgetRebalanceError('');
      }
    }
  };

  const handleToggleEditSpent = (type: BudgetType) => {
    const lockedForType = type === 'ent' ? isEntertainmentLocked : isMonthLocked;
    if (lockedForType) return;
    setEditSpent({ ...editSpent, [type]: !editSpent[type] });
  };

  const handleSpentChange = (type: BudgetType, value: string) => {
    const lockedForType = type === 'ent' ? isEntertainmentLocked : isMonthLocked;
    if (lockedForType) return;
    if (editSpent[type]) {
      const val = sanitizeNumberInput(value);
      const n = { ...varExp };
      n[type === 'groc' ? 'grocSpent' : 'entSpent'][sel] = val;
      setVarExp(n);
      setHasChanges(true);
    }
  };

  const handleAddTransaction = (type: BudgetType) => {
    const lockedForType = type === 'ent' ? isEntertainmentLocked : isMonthLocked;
    if (lockedForType) {
      alert('This month is locked. Transactions are view-only.');
      return;
    }
    const amt = sanitizeNumberInput(newTrans[type]);
    if (!amt || amt <= 0) {
      alert('Please enter a valid amount between 0 and 1,000,000');
      return;
    }

    const check = checkTransactionOverspend(type, amt, sel, varExp, { ...data[sel], prev: cur.prev });

    if (check.wouldOverspend) {
      if (check.availableSources.length === 0) {
        alert(`This transaction exceeds your budget by ${check.overspendAmount.toFixed(0)} SEK and no sources can cover it.`);
        return;
      }

      const options: CompensationOption[] = check.availableSources.map((s) => ({
        source: s.source,
        available: s.available,
        label: getCompensationSourceLabel(s.source),
        icon: getCompensationSourceIcon(s.source),
        color: getCompensationSourceColor(s.source)
      }));

      setPendingTx({ type, amount: amt });
      setPendingEdit(null);
      setCompModalState({ open: true, mode: 'add', type, amount: amt, overspend: check.overspendAmount, options });
      return;
    }

    // No overspend: add immediately
    const n = { ...varExp };
    n[type === 'groc' ? 'grocSpent' : 'entSpent'][sel] += amt;
    setVarExp(n);
    const now = new Date().toISOString();
    const nt = { groc: transactions.groc.map(a => a.slice()), ent: transactions.ent.map(a => a.slice()), extra: transactions.extra.map(a => a.slice()) } as { groc: Tx[][]; ent: Tx[][]; extra: ExtraAlloc[][] };
    if (type === 'groc') nt.groc[sel].push({ amt, ts: now }); else nt.ent[sel].push({ amt, ts: now });
    setTransactions(nt);
    setNewTrans({ ...newTrans, [type]: '' });
    setHasChanges(true);
  };

  const handleTransactionInputChange = (type: BudgetType, value: string) => {
    const lockedForType = type === 'ent' ? isEntertainmentLocked : isMonthLocked;
    if (lockedForType) return;
    setNewTrans({ ...newTrans, [type]: value });
  };

  const handleCompensationCancel = () => {
    setCompModalState(prev => ({ ...prev, open: false }));
    setPendingTx(null);
  };

  const applyCompensationSelection = (source: CompensationSource) => {
    const overspend = compModalState.overspend;

    if (compModalState.mode === 'add') {
      if (!pendingTx) return;
      const { type, amount } = pendingTx;

      let newVar: VarExp = {
        ...varExp,
        grocBudg: [...varExp.grocBudg],
        entBudg: [...varExp.entBudg],
        grocSpent: [...varExp.grocSpent],
        entSpent: [...varExp.entSpent]
      };
      const newData = [...data].map(d => ({ ...d }));

      // Apply the base transaction spend
      if (type === 'groc') newVar.grocSpent[sel] += amount; else newVar.entSpent[sel] += amount;

      // Apply compensation transforms based on source
      const compensationData = source === 'prev'
        ? { ...newData[sel], prev: cur.prev + (newData[sel].salarySavingsDraw ?? 0) }
        : newData[sel];
      const applied = applyCompensation(source, overspend, sel, newVar, compensationData, type);
      newVar = applied.varExp;
      newData[sel] = applied.dataItem;

      setVarExp(newVar);
      setData(newData);

      const now = new Date().toISOString();
      const nt = { groc: transactions.groc.map(a => a.slice()), ent: transactions.ent.map(a => a.slice()), extra: transactions.extra.map(a => a.slice()) } as { groc: Tx[][]; ent: Tx[][]; extra: ExtraAlloc[][] };
      const txPayload = { amt: amount, ts: now, compensation: { source, amount: overspend } } as Tx;
      if (type === 'groc') nt.groc[sel].push(txPayload); else nt.ent[sel].push(txPayload);
      setTransactions(nt);
      setNewTrans({ ...newTrans, [type]: '' });
      setHasChanges(true);
      setCompModalState(prev => ({ ...prev, open: false }));
      setPendingTx(null);
      return;
    }

    // Edit mode
    if (!pendingEdit) return;
    const { type, monthIdx, txIdx, amount, baseVar, baseData } = pendingEdit;

    let newVar: VarExp = {
      ...baseVar,
      grocBudg: [...baseVar.grocBudg],
      entBudg: [...baseVar.entBudg],
      grocSpent: [...baseVar.grocSpent],
      entSpent: [...baseVar.entSpent]
    };
    const newData = baseData.map(d => ({ ...d }));

    // Apply the base transaction spend
    if (type === 'groc') newVar.grocSpent[monthIdx] += amount; else newVar.entSpent[monthIdx] += amount;

    // Apply compensation transforms based on source
    const previousSavings = calculateMonthly({ data: newData, fixed, varExp: newVar, months }).items[monthIdx].prev;
    const compensationData = source === 'prev'
      ? { ...newData[monthIdx], prev: previousSavings + (newData[monthIdx].salarySavingsDraw ?? 0) }
      : newData[monthIdx];
    const applied = applyCompensation(source, overspend, monthIdx, newVar, compensationData, type);
    newVar = applied.varExp;
    newData[monthIdx] = applied.dataItem;

    const txs: Transactions = { groc: transactions.groc.map(a => a.slice()), ent: transactions.ent.map(a => a.slice()), extra: transactions.extra.map(a => a.slice()) };
    const old = txs[type][monthIdx][txIdx];
    txs[type][monthIdx][txIdx] = { amt: amount, ts: old.ts, compensation: { source, amount: overspend } } as Tx;

    setTransactions(txs);
    setVarExp(newVar);
    setData(newData);
    setTransEdit({ idx: null, value: '' });
    setHasChanges(true);
    setCompModalState(prev => ({ ...prev, open: false }));
    setPendingEdit(null);
  };

  const handleOpenHistory = (type: BudgetType) => {
    setTransModal({ open: true, type });
  };

  const handleMonthlyFocus = (key: MonthlyFieldKey) => {
    if (isMonthLocked) return;
    if (key === 'extraInc') {
      // Only capture on first focus of this modal session
      if (!extraModalSessionCaptured) {
        setExtraIncInitial(data[sel].extraInc);
        setExtraIncBeforeEdit(data[sel].extraInc);
        setExtraModalSessionCaptured(true);
      }
    } else if (key === 'inc') {
      // Only capture on first focus of this modal session
      if (!salaryModalSessionCaptured) {
        setSalaryInitial(data[sel].baseSalary ?? data[sel].inc);
        setIncomeBeforeEdit(data[sel].baseSalary ?? data[sel].inc);
        setSalaryModalSessionCaptured(true);
      }
    } else if (key === 'save') {
      // Only capture on first focus of this modal session (part of salary modal)
      if (!salaryModalSessionCaptured) {
        const savingsTotal = data[sel].save + (data[sel].saveBonus || 0) + (data[sel].saveExtra || 0);
        setSavingsInitial(savingsTotal);
        setSaveBeforeEdit(savingsTotal);
        setSalaryModalSessionCaptured(true);
      }
    }
  };

  const handleMonthlyChange = (key: MonthlyFieldKey, value: number) => {
    if (isMonthLocked) return;
    if (key === 'inc') {
      const n = [...data];
      n[sel].inc = value;
      n[sel].baseSalary = value;
      setData(n);
    } else if (key === 'extraInc') {
      const n = [...data];
      n[sel].extraInc = value;
      setData(n);
    } else if (key === 'prev') {
      const n = [...data];
      n[sel].prev = value + (n[sel].salarySavingsDraw ?? 0);
      n[sel].prevManual = true;
      setData(n);
    } else if (key === 'save') {
      setSavingEdited(true);
      const n = [...data];
      const currentExtra = n[sel].saveExtra || 0;
      const currentBonus = n[sel].saveBonus || 0;
      // User edits the TOTAL savings; bonus/extra are kept as historical/analytics-only values
      // and are never adjusted here. The base absorbs the entire delta (can go negative if the
      // user's desired total is less than the existing bonus/extra) so the effective total
      // (base+bonus+extra) always equals exactly what the user typed.
      n[sel].save = value - currentExtra - currentBonus;
      setData(n);
    }
    setHasChanges(true);
  };

  const handleMonthlyBlur = (key: MonthlyFieldKey, value: number) => {
    if (isMonthLocked) return;
    if (key === 'inc') {
      if (lastAdjustments.salary && Math.abs(value - lastAdjustments.salary.oldVal) < 0.01 && lastAdjustments.salary.months.includes(sel)) {
        if (!hasChanges) {
          setUndoPrompt({ kind: 'salary', payload: lastAdjustments.salary });
        } else {
          const revertedData = [...data].map(d => ({ ...d }));
          const revertedVar = {
            ...varExp,
            grocBudg: [...varExp.grocBudg],
            entBudg: [...varExp.entBudg]
          };
          lastAdjustments.salary.dataSnapshots.forEach(snap => {
            revertedData[snap.idx] = { ...snap.data };
          });
          lastAdjustments.salary.varSnapshots.forEach(snap => {
            revertedVar.grocBudg[snap.idx] = snap.grocBudg;
            revertedVar.entBudg[snap.idx] = snap.entBudg;
          });
          setData(revertedData);
          setVarExp(revertedVar);
          setSalarySplitActive(false);
          setSalarySplitAdj({ groc: 0, ent: 0, save: 0 });
          setSalarySplitError('');
          setSalarySplitApplyFuture(false);
          setLastAdjustments(prev => ({ ...prev, salary: undefined }));
          setHasChanges(true);
        }
        return;
      }
      const oldVal = incomeBeforeEdit; // Use captured value from first focus
      const n = [...data];
      n[sel].inc = value;
      n[sel].baseSalary = value;
      if (value !== oldVal) {
        setSalarySplitActive(true);
        setSalarySplitAdj({ groc: 0, ent: 0, save: 0 });
      }
      setData(n);
      setHasChanges(true);
    } else if (key === 'extraInc') {
      if (lastAdjustments.extra && lastAdjustments.extra.sel === sel && Math.abs(value - lastAdjustments.extra.prev.extraInc) < 0.01) {
        if (!hasChanges) {
          setUndoPrompt({ kind: 'extra', payload: lastAdjustments.extra });
        } else {
          const n = [...data].map(d => ({ ...d }));
          const tcopy = { groc: transactions.groc.map(a => a.slice()), ent: transactions.ent.map(a => a.slice()), extra: transactions.extra.map(a => a.slice()) } as { groc: Tx[][]; ent: Tx[][]; extra: ExtraAlloc[][] };
          if (lastAdjustments.extra.txIdx !== null && tcopy.extra[sel][lastAdjustments.extra.txIdx]) {
            tcopy.extra[sel].splice(lastAdjustments.extra.txIdx, 1);
          }
          n[sel].grocExtra = lastAdjustments.extra.prev.grocExtra;
          n[sel].entExtra = lastAdjustments.extra.prev.entExtra;
          n[sel].saveExtra = lastAdjustments.extra.prev.saveExtra;
          n[sel].extraInc = lastAdjustments.extra.prev.extraInc;
          n[sel].inc = lastAdjustments.extra.prev.inc;
          setData(n);
          setTransactions(tcopy);
          setExtraAdj({ groc: 0, ent: 0, save: 0 });
          setExtraSplitActive(false);
          setExtraSplitError('');
          setLastExtraApply(null);
          setLastAdjustments(prev => ({ ...prev, extra: undefined }));
          setHasChanges(true);
        }
        return;
      }
      const oldVal = extraIncBeforeEdit; // Use captured value from first focus
      const n = [...data];
      n[sel].extraInc = value;
      if (value > 0 && value !== oldVal) {
        setExtraSplitActive(true);
        setExtraAdj({ groc: 0, ent: 0, save: 0 });
      } else if (value === 0) {
        n[sel].grocExtra = 0;
        n[sel].entExtra = 0;
        n[sel].saveExtra = 0;
        setExtraAdj({ groc: 0, ent: 0, save: 0 });
        setExtraSplitActive(false);
        setExtraSplitError('');
      }
      setData(n);
      setHasChanges(true);
    } else if (key === 'save') {
      if (lastAdjustments.budget && lastAdjustments.budget.type === 'save' && Math.abs(value - lastAdjustments.budget.oldVal) < 0.01 && lastAdjustments.budget.months.includes(sel)) {
        if (!hasChanges) {
          setUndoPrompt({ kind: 'budget', payload: lastAdjustments.budget });
        } else {
          const revertedData = [...data].map(d => ({ ...d }));
          const revertedVar = {
            ...varExp,
            grocBudg: [...varExp.grocBudg],
            entBudg: [...varExp.entBudg]
          };
          lastAdjustments.budget.dataSnapshots.forEach(snap => {
            revertedData[snap.idx] = { ...snap.data };
          });
          lastAdjustments.budget.varSnapshots.forEach(snap => {
            revertedVar.grocBudg[snap.idx] = snap.grocBudg;
            revertedVar.entBudg[snap.idx] = snap.entBudg;
          });
          setData(revertedData);
          setVarExp(revertedVar);
          setBudgetRebalanceModal(null);
          setBudgetRebalanceError('');
          setBudgetRebalanceApplyFuture(false);
          setLastAdjustments(prev => ({ ...prev, budget: undefined }));
          setSavingEdited(false);
          setAdj({ groc: 0, ent: 0, save: 0 });
          setApplyFuture(false);
          setApplySavingsForward(null);
          setHasChanges(true);
        }
        return;
      }
      const oldVal = savingsInitial;
      const n = [...data];
      const currentExtra = n[sel].saveExtra || 0;
      n[sel].save = Math.max(0, value - currentExtra);
      if (Math.abs(value - oldVal) > 0.01) {
        setBudgetRebalanceModal({
          type: 'save',
          oldVal: oldVal,
          newVal: value,
          split: { a: 0, b: 0 }
        });
        setBudgetRebalanceError('');
      }
      setAdj({ groc: 0, ent: 0, save: 0 });
      setApplyFuture(false);
      setApplySavingsForward(null);
      setData(n);
    }
  };

  const monthlyExpenseBaseline = useMemo(() => {
    if (!cur) return 0;
    return Math.max(0, cur.fixExp + cur.grocBudg + cur.entBudg);
  }, [cur]);

  const monthlyNet = useMemo(() => {
    if (!cur) return 0;
    const baseSalary = data[sel].baseSalary ?? cur.inc;
    return baseSalary + cur.extraInc - monthlyExpenseBaseline;
  }, [cur, data, monthlyExpenseBaseline, sel]);

  const emergencyBufferMonths = monthlyExpenseBaseline > 0 ? cur.totSave / monthlyExpenseBaseline : null;
  const savingsRunwayMonths = monthlyNet < 0 ? cur.totSave / Math.abs(monthlyNet) : null;

  const whatIfProjection = useMemo(() => {
    if (!cur) return null;
    const baseSalary = data[sel].baseSalary ?? cur.inc;
    const adjSalary = baseSalary * (1 + whatIfSalaryDelta / 100);
    const grocAdj = cur.grocBudg * (whatIfGrocCut ? 0.95 : 1);
    const projectedNet = adjSalary + cur.extraInc - (cur.fixExp + grocAdj + cur.entBudg);
    const baselineNet = baseSalary + cur.extraInc - (cur.fixExp + cur.grocBudg + cur.entBudg);
    return { adjSalary, grocAdj, projectedNet, delta: projectedNet - baselineNet };
  }, [cur, data, sel, whatIfGrocCut, whatIfSalaryDelta]);

  const forceRebalanceTotals = useMemo(() => {
    const idx = forceRebalanceTarget ?? sel;
    const grocExtras = (data[idx]?.grocBonus || 0) + (data[idx]?.grocExtra || 0);
    const entExtras = (data[idx]?.entBonus || 0) + (data[idx]?.entExtra || 0);

    let error = '';
    if (forceRebalanceValues.groc < grocExtras) {
      error = `Groceries must be at least ${grocExtras.toFixed(0)} SEK due to bonuses/extras.`;
    } else if (forceRebalanceValues.ent < entExtras) {
      error = `Entertainment must be at least ${entExtras.toFixed(0)} SEK due to bonuses/extras.`;
    }

    const grocTotal = (varExp.grocBudg[idx] || 0) + grocExtras;
    const entTotal = (varExp.entBudg[idx] || 0) + entExtras;
    const saveTotal = (data[idx]?.save || 0) + (data[idx]?.saveBonus || 0) + (data[idx]?.saveExtra || 0);
    const check = validateBudgetBalance(idx, saveTotal, grocTotal, entTotal, { dataOverride: data, fixedOverride: fixed });
    const available = check.availableBudget;
    const deficit = !check.valid && check.deficit ? check.deficit : 0;
    return { idx, grocTotal, entTotal, saveTotal, available, deficit, error };
  }, [data, fixed, forceRebalanceTarget, sel, validateBudgetBalance, varExp, forceRebalanceValues.groc, forceRebalanceValues.ent]);

  const forceRebalanceInputError = forceRebalanceTotals?.error ?? '';

  const forceRebalanceTotal = forceRebalanceValues.save + forceRebalanceValues.groc + forceRebalanceValues.ent;

  const previewFixed = useMemo(() => applyPendingToFixed(fixed, pendingChanges), [fixed, pendingChanges]);

  const persistRebalance = useCallback(async (nextData: DataItem[], nextVarExp: VarExp) => {
    setSaveError('');
    try {
      const result = await saveData({ data: nextData, varExp: nextVarExp });
      if (!result?.success) {
        const message = result?.error ?? 'Please try again.';
        console.error('Failed to save rebalance:', message);
        setSaveError(`Could not save changes: ${message}`);
      }
    } catch (err) {
      console.error('Failed to save rebalance:', err);
      setSaveError('Could not save changes. Please try again.');
    }
  }, [saveData]);

  const applyForceRebalance = useCallback(() => {
    if (forceRebalanceTarget === null) {
      setForceRebalanceError('Select a month to rebalance.');
      return;
    }

    if (forceRebalanceInputError) {
      setForceRebalanceError(forceRebalanceInputError);
      return;
    }

    const idx = forceRebalanceTarget;
    const evaluation = evaluateManualRebalance({
      monthIdx: idx,
      save: forceRebalanceValues.save,
      groc: forceRebalanceValues.groc,
      ent: forceRebalanceValues.ent,
      dataOverride: data,
      fixedOverride: fixed
    });
    if (!evaluation.valid) {
      setForceRebalanceError(evaluation.error ?? 'Budgets are not balanced.');
      return;
    }

    const tempData = data.map(d => ({ ...d }));
    const tempVar = {
      ...varExp,
      grocBudg: [...varExp.grocBudg],
      entBudg: [...varExp.entBudg]
    };

    tempData[idx].save = forceRebalanceValues.save;
    tempData[idx].defSave = forceRebalanceValues.save;
    // Clear prior extras so manual override becomes authoritative and old extras are not re-applied
    tempData[idx].grocBonus = 0;
    tempData[idx].grocExtra = 0;
    tempData[idx].entBonus = 0;
    tempData[idx].entExtra = 0;
    tempData[idx].saveExtra = 0;
    // With extras cleared, base budgets should equal the user-entered totals
    tempVar.grocBudg[idx] = Math.max(0, forceRebalanceValues.groc);
    tempVar.entBudg[idx] = Math.max(0, forceRebalanceValues.ent);

    // Validation already passed above, apply the changes
    setData(tempData);
    setVarExp(tempVar);
    setHasChanges(true);
    // Close modal and reset state
    setForceRebalanceOpen(false);
    setForceRebalanceError('');
    setForceRebalanceTarget(null);
    setBudgetBalanceIssues([]);
    forceRebalanceInitialized.current = false;
    recomputeBudgetIssues({ dataOverride: tempData, varOverride: tempVar, fixedOverride: fixed });

    if (user) void persistRebalance(tempData, tempVar);

  }, [
    data,
    evaluateManualRebalance,
    fixed,
    forceRebalanceInputError,
    forceRebalanceTarget,
    forceRebalanceValues.ent,
    forceRebalanceValues.groc,
    forceRebalanceValues.save,
    forceRebalanceInitialized,
    recomputeBudgetIssues,
    persistRebalance,
    setBudgetBalanceIssues,
    setData,
    setForceRebalanceError,
    setForceRebalanceOpen,
    setForceRebalanceTarget,
    setHasChanges,
    setVarExp,
    user,
    varExp
  ]);

  const applyForceRebalanceToAll = useCallback(() => {
    // Require that user has selected an option before applying to all months
    if (!selectedOption) {
      setForceRebalanceError('Please select an option or enter manual values first');
      return;
    }
    // "Manual" values are specific to the current month's own available balance and
    // can't be safely copied verbatim into other months with different available
    // balances - the UI hides the "Fix All" button for this case, but guard here too.
    if (selectedOption === 'manual') {
      setForceRebalanceError('Manual values only apply to this month. Choose a Quick Fix option to fix all months at once.');
      return;
    }

    const result = checkForIssues();
    if (result.issues.length === 0) {
      setForceRebalanceOpen(false);
      return;
    }

    const issueMonthIndices = extractIssueMonthIndices(result.issues, months);
    if (issueMonthIndices.length === 0) {
      setForceRebalanceOpen(false);
      return;
    }

    const { data: tempData, varExp: tempVar } = applyForceRebalanceAcrossMonths({
      monthIndices: issueMonthIndices,
      selectedOption,
      forceRebalanceValues,
      data,
      varExp,
      fixed,
      includePreviousSavingsFrom: savingsStartIndex
    });

    setData(tempData);
    setVarExp(tempVar);
    setHasChanges(true);
    setForceRebalanceOpen(false);
    setForceRebalanceError('');
    setSelectedOption(null);
    forceRebalanceInitialized.current = false;
    setBudgetBalanceIssues([]);
    setForceRebalanceTarget(null);
    recomputeBudgetIssues({ dataOverride: tempData, varOverride: tempVar, fixedOverride: fixed });

    if (user) void persistRebalance(tempData, tempVar);

  }, [
    checkForIssues,
    data,
    fixed,
    forceRebalanceInitialized,
    forceRebalanceValues,
    months,
    recomputeBudgetIssues,
    persistRebalance,
    selectedOption,
    setBudgetBalanceIssues,
    setData,
    setForceRebalanceError,
    setForceRebalanceOpen,
    setForceRebalanceTarget,
    setSelectedOption,
    setHasChanges,
    setVarExp,
    user,
    varExp
  ]);

  // Cancel button for the Force Rebalance popup: reverts data/varExp/fixed to the most
  // recent snapshot that had NO budget balance issues (captured in recomputeBudgetIssues),
  // i.e. "undo whatever edit caused this month to become invalid". If no such snapshot
  // exists yet (e.g. issue present since before this session), just closes the popup.
  const cancelForceRebalance = useCallback(() => {
    const snapshot = lastValidBudgetSnapshotRef.current;
    if (snapshot) {
      setData(snapshot.data);
      setVarExp(snapshot.varExp);
      setFixed(snapshot.fixed);
      setHasChanges(true);
      setSelectedOption(null);
      recomputeBudgetIssues({ dataOverride: snapshot.data, varOverride: snapshot.varExp, fixedOverride: snapshot.fixed });
    } else {
      setForceRebalanceOpen(false);
      setForceRebalanceError('');
      setForceRebalanceTarget(null);
      setSelectedOption(null);
      forceRebalanceInitialized.current = false;
    }
  }, [
    forceRebalanceInitialized,
    recomputeBudgetIssues,
    setData,
    setFixed,
    setForceRebalanceError,
    setForceRebalanceOpen,
    setForceRebalanceTarget,
    setHasChanges,
    setSelectedOption,
    setVarExp
  ]);

  const hasUnfinishedDraft = Boolean(showAdd || newExp.name.trim() || newExp.amt || newExp.duration ||
    Object.keys(editingExpenseDraft).length > 0 || newTrans.groc || newTrans.ent);

  const saveChanges = async () => {
    if (savingRef.current) return;
    if (manualAdvanceNeedsSave && hasUnfinishedDraft) {
      setSaveError('Finish or clear your expense draft or transaction draft before updating the rolling window.');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    if (manualAdvanceNeedsSave) setManualAdvanceSaving(true);
    setSaveError('');
    try {
      const { fixed: nf, data: nd } = applySaveChanges({ fixed, data, pendingChanges, applySavingsForward, planStartDate, windowStartOffset });
      setFixed(nf);
      setData(nd);
      setPendingChanges([]);
      setApplyFuture(false);
      setApplySavingsForward(null);
      setSavingEdited(false);
      recomputeBudgetIssues({ dataOverride: nd, fixedOverride: nf, varOverride: varExp });
      const savedVersion = changeVersion.current;
      const result = await saveData({ data: nd, fixed: nf });
      if (result?.success) {
        if (changeVersion.current === savedVersion) {
          setHasChanges(false);
          if (manualAdvanceNeedsSave && rollingEnabled && loadedPlanKind === 'rolling') {
            setManualAdvanceNeedsSave(false);
            setRollingCheckedUid(null);
          } else {
            alert('All changes saved successfully!');
          }
        }
      } else {
        const message = result?.error ?? 'Please try again.';
        console.error('Failed to save changes', message);
        setSaveError(`Could not save changes: ${message}`);
      }
    } catch (err: unknown) {
      console.error('Failed to save changes', err);
      setSaveError('Could not save changes. Please try again.');
    } finally {
      savingRef.current = false;
      setSaving(false);
      setManualAdvanceSaving(false);
    }
  };

  const deleteCurrentMonth = () => {
    askConfirm(
      `This will erase all financial data for ${months[sel].name}.`,
      () => {
        const n = [...data];
        n[sel] = {
          inc: 0,
          prev: null,
          prevManual: false,
          save: 0,
          defSave: 0,
          extraInc: 0,
          grocBonus: 0,
          entBonus: 0,
          saveBonus: 0,
          grocExtra: 0,
          entExtra: 0,
          saveExtra: 0,
          rolloverProcessed: false
        };
        const nf = fixed.map(f => ({...f, amts: f.amts.map((amt, i) => i === sel ? 0 : amt)}));
        const nv = {
          ...varExp,
          grocBudg: varExp.grocBudg.map((b, i) => i === sel ? 0 : b),
          entBudg: varExp.entBudg.map((b, i) => i === sel ? 0 : b),
          grocSpent: varExp.grocSpent.map((s, i) => i === sel ? 0 : s),
          entSpent: varExp.entSpent.map((s, i) => i === sel ? 0 : s)
        };
        setData(n);
        setFixed(nf);
        setVarExp(nv);
        setHasChanges(true);
      },
      { title: 'Reset this month?', danger: true }
    );
  };

  const deleteAllMonths = () => {
    if (planKind === 'rolling') {
      askConfirm(
        'This will permanently erase all financial data and start a fresh rolling plan.',
        () => {
          setRollingResetDay(String(salaryDay));
          setRollingResetError('');
          setRollingResetOpen(true);
        },
        { title: 'Delete all data?', danger: true }
      );
      return;
    }
    const eraseEverything = () => {
      const n = Array(60).fill(0).map(() => ({
        inc: 0,
        prev: null,
        prevManual: false,
        save: 0,
        defSave: 0,
        extraInc: 0,
        grocBonus: 0,
        entBonus: 0,
        saveBonus: 0,
        grocExtra: 0,
        entExtra: 0,
        saveExtra: 0,
        rolloverProcessed: false
      }));
      const nf: FixedExpense[] = []; // Clear all fixed expenses completely
      const nv = {
        ...varExp,
        grocBudg: Array(60).fill(0),
        entBudg: Array(60).fill(0),
        grocSpent: Array(60).fill(0),
        entSpent: Array(60).fill(0)
      };

      setData(n);
      setFixed(nf);
      setVarExp(nv);
      setTransactions({ groc: Array(60).fill(0).map(()=>[]), ent: Array(60).fill(0).map(()=>[]), extra: Array(60).fill(0).map(()=>[]) });
      setHasChanges(true);
      setSel(0);
      // Reset the plan anchor/payday too, so re-running Setup with a new salary
      // day actually re-anchors the 60-month plan instead of keeping the old one.
      resetPlanAnchor();
      // Open setup wizard from the first step
      setShowSetup(true);
      setSetupStep('prev');
    };

    askConfirm(
      'This will erase ALL financial data from all months. This cannot be undone.',
      () => {
        askConfirm(
          'This is your last chance. Really delete everything?',
          eraseEverything,
          { title: 'Final confirmation', danger: true }
        );
      },
      { title: 'Delete all data?', danger: true }
    );
  };

  const confirmRollingReset = async () => {
    const newDay = Number(rollingResetDay);
    if (!rollingResetDay.trim() || !Number.isInteger(newDay) || newDay < 1 || newDay > 31) {
      setRollingResetError('Enter a salary day between 1 and 31.');
      return;
    }
    if (rollingResetInProgress.current) return;
    rollingResetInProgress.current = true;
    setRollingResetting(true);
    setRollingResetError('');
    try {
      const result = await resetRollingData(newDay, true);
      if (!result.success) {
        setRollingResetError(result.error ?? 'Could not reset the rolling plan.');
        return;
      }
      completeActiveSession();
    } catch (error) {
      console.error('Failed to reset rolling plan', error);
      setRollingResetError(error instanceof Error ? error.message : 'Could not reset the rolling plan.');
    } finally {
      setRollingResetting(false);
      rollingResetInProgress.current = false;
    }
  };

  const openManualRollover = () => {
    if (!isActiveManualMonth || manualAdvanceDisabled) return;
    setRolloverError(null);
    setRolloverChoice('carryToSavings');
    setRolloverConfirmOpen(true);
  };

  const handleConfirmManualRollover = async () => {
    if (!isActiveManualMonth) {
      setRolloverError('Only the active salary month can be advanced.');
      return;
    }
    if (rollingEnabled && loadedPlanKind === 'rolling' && hasUnfinishedDraft) {
      setRolloverError('Finish or clear your expense draft or transaction draft before starting a new salary month.');
      return;
    }
    const result = advanceSalaryMonth({ data, varExp, currentIdx: sel, choice: rolloverChoice });
    if (result.status === 'blocked') {
      const reason = result.reason === 'end-of-range' ? 'You are already at the final planned month. Extend the plan to continue.' : 'Next month data is missing.';
      setRolloverError(reason);
      return;
    }
    if (result.status === 'already-processed') {
      setRolloverError('This month is already locked and processed.');
      return;
    }

    const hadUnsavedChanges = hasChanges || pendingChanges.length > 0 || applySavingsForward !== null;
    setData(result.data);
    setVarExp(result.varExp);
    if (typeof result.nextIdx === 'number') {
      setSel(result.nextIdx);
    }
    setHasChanges(true);
    const rolloverVersion = changeVersion.current;
    setRolloverConfirmOpen(false);

    try {
      if (user) {
        if (rollingEnabled && loadedPlanKind === 'rolling') setManualAdvanceSaving(true);
        const saved = await saveData({ data: result.data, varExp: result.varExp });
        if (!saved?.success) {
          setRolloverError(saved?.error ?? 'Failed to save the new salary month.');
          setRolloverConfirmOpen(true);
          if (rollingEnabled && loadedPlanKind === 'rolling') setManualAdvanceNeedsSave(true);
        } else if (rollingEnabled && loadedPlanKind === 'rolling') {
          if (hadUnsavedChanges || changeVersion.current !== rolloverVersion) {
            setManualAdvanceNeedsSave(true);
          } else {
            setHasChanges(false);
            setRollingCheckedUid(null);
          }
        }
      }
    } catch (err) {
      console.error('Failed to save manual rollover', err);
      setRolloverError(err instanceof Error ? err.message : 'Failed to save the new salary month.');
      setRolloverConfirmOpen(true);
      if (rollingEnabled && loadedPlanKind === 'rolling') setManualAdvanceNeedsSave(true);
    } finally {
      setManualAdvanceSaving(false);
    }
  };

  const handleReloadRemote = async () => {
    if (!user) return;
    // Hook handles loading automatically
    // User can refresh the page to reload fresh data
    window.location.reload();
  };

  const handleForceSave = async () => {
    if (!user) return;
    const savedVersion = changeVersion.current;
    setSaveError('');
    try {
      const result = await saveData();
      if (result?.success) {
        setSaveConflict(false);
        if (changeVersion.current === savedVersion) setHasChanges(false);
      } else {
        const message = result?.error ?? 'Please try again.';
        console.error('Failed to save after conflict', message);
        setSaveError(`Could not save changes: ${message}`);
      }
    } catch (err: unknown) {
      console.error('Failed to force save', err);
      setSaveError('Could not save changes. Please try again.');
    }
  };

  const handleDeleteTransaction = (type: 'groc' | 'ent', monthIdx: number, txIdx: number) => {
    const txs: Transactions = { groc: transactions.groc.map(a => a.slice()), ent: transactions.ent.map(a => a.slice()), extra: transactions.extra.map(a => a.slice()) };
    const removed = txs[type][monthIdx][txIdx];
    if (!removed) return;
    txs[type][monthIdx].splice(txIdx, 1);
    setTransactions(txs);
    let nv: VarExp = {
      ...varExp,
      grocBudg: [...varExp.grocBudg],
      entBudg: [...varExp.entBudg],
      grocSpent: [...varExp.grocSpent],
      entSpent: [...varExp.entSpent]
    };
    const nd = [...data].map(d => ({ ...d }));

    if (removed.compensation) {
      const comp = removed.compensation;
      const reverted = reverseCompensation(comp, monthIdx, nv, nd[monthIdx], type);
      nv = reverted.varExp;
      nd[monthIdx] = reverted.dataItem;
    }

    if (type === 'groc') nv.grocSpent[monthIdx] = Math.max(0, nv.grocSpent[monthIdx] - removed.amt);
    else nv.entSpent[monthIdx] = Math.max(0, nv.entSpent[monthIdx] - removed.amt);
    setVarExp(nv);
    setData(nd);
    setHasChanges(true);
  };

  const handleSaveTransactionEdit = (type: 'groc' | 'ent', monthIdx: number, txIdx: number) => {
    if (transEdit.idx === null) return;
    const newAmt = sanitizeNumberInput(transEdit.value);
    if (!newAmt || newAmt <= 0) {
      alert('Please enter a valid amount');
      return;
    }

    const txs: Transactions = { groc: transactions.groc.map(a => a.slice()), ent: transactions.ent.map(a => a.slice()), extra: transactions.extra.map(a => a.slice()) };
    const old = txs[type][monthIdx][txIdx];
    if (!old) return;

    // Base copies
    let baseVar: VarExp = {
      ...varExp,
      grocBudg: [...varExp.grocBudg],
      entBudg: [...varExp.entBudg],
      grocSpent: [...varExp.grocSpent],
      entSpent: [...varExp.entSpent]
    };
    const baseData: DataItem[] = [...data].map(d => ({ ...d }));

    // Revert old compensation effects
    if ((old as Record<string, unknown>).compensation) {
      const comp = (old as Record<string, unknown>).compensation as { source: CompensationSource; amount: number };
      const reverted = reverseCompensation(comp, monthIdx, baseVar, baseData[monthIdx], type);
      baseVar = reverted.varExp;
      baseData[monthIdx] = reverted.dataItem;
    }

    // Remove old spent
    if (type === 'groc') {
      baseVar.grocSpent[monthIdx] = Math.max(0, baseVar.grocSpent[monthIdx] - old.amt);
    } else {
      baseVar.entSpent[monthIdx] = Math.max(0, baseVar.entSpent[monthIdx] - old.amt);
    }

    // Check new overspend against base state
    const previousSavings = calculateMonthly({ data: baseData, fixed, varExp: baseVar, months }).items[monthIdx].prev;
    const check = checkTransactionOverspend(type, newAmt, monthIdx, baseVar, { ...baseData[monthIdx], prev: previousSavings });
    if (check.wouldOverspend) {
      if (check.availableSources.length === 0) {
        alert(`This edit would exceed your budget by ${check.overspendAmount.toFixed(0)} SEK and no sources can cover it.`);
        return;
      }
      const options: CompensationOption[] = check.availableSources.map((s) => ({
        source: s.source,
        available: s.available,
        label: getCompensationSourceLabel(s.source),
        icon: getCompensationSourceIcon(s.source),
        color: getCompensationSourceColor(s.source)
      }));

      setPendingTx(null);
      setPendingEdit({ type, monthIdx, txIdx, amount: newAmt, baseVar, baseData });
      setCompModalState({ open: true, mode: 'edit', type, amount: newAmt, overspend: check.overspendAmount, options });
      return;
    }

    // No overspend: apply edit directly
    txs[type][monthIdx][txIdx] = { amt: newAmt, ts: old.ts } as Tx;
    setTransactions(txs);
    const nv = baseVar;
    if (type === 'groc') nv.grocSpent[monthIdx] = Math.max(0, nv.grocSpent[monthIdx] + newAmt);
    else nv.entSpent[monthIdx] = Math.max(0, nv.entSpent[monthIdx] + newAmt);
    setVarExp(nv);
    setData(baseData);
    setTransEdit({ idx: null, value: '' });
    setHasChanges(true);
  };

  // use `validateSplit` and `sanitizeNumberInput` from `lib/uiHelpers`

if (authLoading || !financialHydrated) {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="text-center">
        <div className="animate-spin rounded-full h-16 w-16 border-b-4 border-primary mx-auto mb-4"></div>
        <p className="text-muted-foreground text-lg">Loading your financial data...</p>
      </div>
    </div>
  );
}

if (!user) {
  return <Auth />;
}

if (loadError) {
  return (
    <main className="min-h-screen bg-background flex items-center justify-center p-4">
      <div role="alert" className="w-full max-w-lg rounded-xl border border-border bg-card p-6 shadow-xl">
        <h1 className="text-xl font-semibold">Could not load your financial data</h1>
        <p className="mt-2 text-sm text-muted-foreground">Your plan could not be opened safely. Check your connection and try again.</p>
        <button type="button" onClick={() => window.location.reload()} className="mt-4 rounded-lg bg-primary px-4 py-2 font-semibold text-white">
          Retry
        </button>
      </div>
    </main>
  );
}

if (rollingEnabled && !loadedPlanKind) {
  return <div role="status" className="p-6">Loading your financial plan...</div>;
}

if (migrationRequired) {
  return <RollingMigrationFlow uid={user.uid} onComplete={completeActiveSession} onCancel={() => setMigrationDeferredUid(user.uid)} />;
}

if (rollingCheckRequired) {
  if (!rollingSnapshot) {
    return <div role="alert" className="p-6">The rolling plan could not be opened safely. Reload before editing.</div>;
  }
  if (rollingReviewDeferred) {
    return <main className="min-h-screen bg-background p-6">
      <h1 className="text-xl font-semibold">Rolling plan review paused</h1>
      <p className="mt-2 text-sm">Resume the review before editing. No pending review changes have been saved.</p>
      {rollingGateError && <p role="alert" className="mt-2 text-sm text-red-600">{rollingGateError}</p>}
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={() => setRollingReviewDeferred(false)} className="rounded-lg bg-primary px-4 py-2 text-white">Resume review</button>
        <button type="button" onClick={() => {
          void signOut(auth).catch(error => {
            console.error('Failed to log out', error);
            setRollingGateError('Could not log out. Please try again.');
          });
        }} className="rounded-lg border border-border px-4 py-2">Log out</button>
      </div>
    </main>;
  }
  return <RollingPlanLifecycle
    uid={user.uid}
    snapshot={rollingSnapshot}
    onComplete={snapshot => {
      if (snapshot === rollingSnapshot) setRollingCheckedUid(user.uid);
      else completeActiveSession();
    }}
    onCancel={() => setRollingReviewDeferred(true)}
  />;
}

if (manualAdvanceSaving) {
  return <div role="status" className="p-6">{manualAdvanceNeedsSave ? 'Saving changes before updating the rolling window...' : 'Saving the new salary month...'}</div>;
}

if (data[sel]?.untracked) {
  return (
    <main className="min-h-screen bg-background p-4">
      <div className="mx-auto max-w-2xl rounded-xl border border-border bg-card p-6 shadow-xl">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-xl font-semibold">Untracked month</h1>
          <button type="button" onClick={() => signOut(auth)} className="rounded-md bg-primary px-3 py-1 text-sm font-semibold text-white">
            Log out
          </button>
        </div>
        <label htmlFor="untracked-month-select" className="mt-4 block text-sm font-semibold">Month</label>
        <select
          id="untracked-month-select"
          aria-label="Quick month select"
          value={sel}
          onChange={event => setSel(parseInt(event.target.value, 10))}
          className="mt-2 w-full rounded-md border border-border bg-background p-2"
        >
          {months.map((month, index) => (
            <option key={index} value={index}>{month.name}{data[index]?.untracked ? ' (untracked)' : ''}</option>
          ))}
        </select>
        <p className="mt-4 text-sm text-muted-foreground">
          No financial data was saved for this month. It is read-only and its amounts are unknown.
        </p>
      </div>
    </main>
  );
}

return (
  <div className="min-h-screen bg-background p-2 sm:p-4">
    <div className="max-w-7xl mx-auto">
        {manualAdvanceNeedsSave && <p role="status" className="mb-4 rounded-lg border border-border bg-card p-3 text-sm">Save your remaining changes to finish updating the rolling window.</p>}
        {undoPrompt && (
          <div className="bg-primary/10 border-2 border-primary/40 rounded-xl p-4 mb-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="text-primary text-sm font-medium">
              Previous split detected. Click below to undo the last {undoPrompt.kind === 'salary' ? 'salary change' : undoPrompt.kind === 'budget' ? 'budget change' : undoPrompt.kind === 'extra' ? 'extra income split' : 'added expense'}.
            </div>
            <div className="flex gap-2">
              <button onClick={handleApplyUndo} className="bg-primary text-white px-4 py-2 rounded-lg hover:bg-primary/90 transition-all">UNDO PREVIOUS SPLIT</button>
              <button onClick={()=>setUndoPrompt(null)} className="bg-card text-primary px-4 py-2 rounded-lg border border-primary/40 hover:bg-primary/15 transition-all">Dismiss</button>
            </div>
          </div>
        )}
        <div className="mb-4 sm:mb-5">
          <div className="bg-card/90 backdrop-blur-md border border-border rounded-xl shadow-xl p-3 sm:p-4 flex flex-col gap-3">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 sm:gap-3">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-primary to-indigo-600 text-white flex items-center justify-center shadow-md">
                  <DollarSign className="w-5 h-5" />
                </div>
                <div>
                  <h1 className="text-xl sm:text-2xl font-bold text-foreground leading-tight">Finance Dashboard</h1>
                  <p className="text-xs sm:text-sm text-muted-foreground leading-snug">Monthly Budget Planner</p>
                </div>
              </div>
              <div className="flex items-center justify-between gap-3 sm:justify-end w-full sm:w-auto">
                <ThemeToggle />
                <div className="flex items-center justify-between gap-3 bg-muted/50 border border-border rounded-lg px-3 py-2 shadow-sm text-sm flex-1 sm:flex-none sm:w-auto">
                  <span className="font-semibold truncate max-w-[180px] sm:max-w-[220px] text-left">{user?.email ?? 'Account'}</span>
                  <button
                    onClick={() => signOut(auth)}
                    className="px-3 py-1 rounded-md bg-primary text-white text-xs font-semibold hover:bg-secondary"
                  >
                    Log out
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-3 w-full">
                <div className="flex items-center gap-2 w-full sm:w-auto">
                  <div className="flex items-center gap-2 bg-muted/50 border border-border rounded-lg px-3 py-2 shadow-sm text-sm w-full sm:w-72 md:w-80">
                    <span className="text-[11px] text-muted-foreground shrink-0">Month</span>
                    <select
                      value={sel}
                      onChange={(e) => setSel(parseInt(e.target.value))}
                      className="text-sm bg-transparent focus:outline-none w-full py-1 truncate"
                      aria-label="Quick month select"
                    >
                      {months.map((m, i) => {
                        const icon = i < currentIndex ? '✅' : i === currentIndex ? '🟢' : '🔴';
                        const paidLabel = `${m.day} ${m.date.toLocaleString('en-US', { month: 'short' })}`;
                        // Salary is understood as paid in arrears: "for" the calendar month
                        // containing the true majority of days in the pay period leading up
                        // to this payday (not simply "payday's month minus one" - see
                        // getPayPeriodLabelDate for why that flat rule is wrong).
                        const workMonthDate = getPayPeriodLabelDate(m.date, salaryDay);
                        const workMonthLabel = workMonthDate.toLocaleString('en-US', { month: 'short' });
                        return (
                          <option key={i} value={i}>{`${m.name} (for ${workMonthLabel}, paid ${paidLabel}) ${icon}`}</option>
                        );
                      })}
                    </select>
                  </div>
                </div>
                <div className="flex flex-wrap justify-end gap-2 w-full sm:w-auto">
                  {isActiveManualMonth && <button
                    onClick={openManualRollover}
                    disabled={manualAdvanceDisabled}
                    title={manualAdvanceReason || 'Lock this month and move to the next salary period.'}
                    className={`flex-1 sm:flex-none px-3 py-2 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap ${manualAdvanceDisabled ? 'bg-muted text-muted-foreground cursor-not-allowed' : 'bg-primary text-white hover:bg-primary/90 active:bg-primary/80'}`}
                  >
                    <Clock size={16} />Start new salary month
                  </button>}
                  {undoPrompt && (
                    <button
                      onClick={handleApplyUndo}
                      className="flex-1 sm:flex-none px-3 py-2 rounded-lg text-xs sm:text-sm font-semibold bg-amber-100 dark:bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-300 dark:border-amber-500/30 hover:bg-amber-200 dark:hover:bg-amber-500/20 shadow-sm min-w-[110px]"
                    >
                      Undo last change
                    </button>
                  )}
                  {hasChanges && (
                    <button
                      onClick={saveChanges}
                      disabled={budgetBalanceIssues.length > 0 || saving}
                      className={`flex-1 sm:flex-none px-3 py-2 rounded-lg flex items-center justify-center gap-2 shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap ${budgetBalanceIssues.length > 0 ? 'bg-muted text-muted-foreground cursor-not-allowed' : 'bg-green-600 text-white hover:bg-green-700 active:bg-green-800'}`}
                      title={budgetBalanceIssues.length > 0 ? 'Resolve budget balance issues before saving.' : ''}
                    >
                      <Save size={16} />{saving ? 'Saving...' : 'Save'}
                    </button>
                  )}
                  <button onClick={deleteCurrentMonth} className="flex-1 sm:flex-none px-3 py-2 rounded-lg bg-orange-600 text-white hover:bg-orange-700 active:bg-orange-800 flex items-center justify-center gap-2 shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap">
                    <Trash2 size={14} />Reset
                  </button>
                  <button onClick={deleteAllMonths} className="flex-1 sm:flex-none px-3 py-2 rounded-lg bg-red-700 text-white hover:bg-red-800 active:bg-red-900 flex items-center justify-center gap-2 shadow-sm transition-all text-xs sm:text-sm whitespace-nowrap">
                    <Trash2 size={14} />Delete all
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={autoRollover}
                    onClick={() => setAutoRollover(!autoRollover)}
                    className={`inline-flex items-center gap-2 rounded-full px-3 py-2 text-xs sm:text-sm font-semibold border shadow-sm transition-all ${autoRollover ? 'bg-primary text-white border-primary' : 'bg-muted/50 text-foreground/90 border-border hover:border-border'}`}
                  >
                    <span className="leading-none">Auto-rollover</span>
                    <span className="text-[11px] opacity-80 leading-none">after 5 days</span>
                  </button>
                  <ExportFinancialDataButton uid={user.uid} planKind={planKind} />
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 text-xs sm:text-sm">
                  {lastSaved && (
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-green-100 dark:bg-green-500/15 text-green-700 dark:text-green-400 border border-green-300 dark:border-green-500/30">
                      <Check className="w-4 h-4" /> Saved {lastSaved.toLocaleTimeString()}
                    </div>
                  )}
                  {pendingChanges.length > 0 && (
                    <div className="flex items-center gap-2 bg-yellow-100 dark:bg-yellow-500/10 px-3 py-1.5 rounded-full border border-yellow-300 dark:border-yellow-500/30 text-yellow-700 dark:text-yellow-400 shadow-sm">
                      <AlertTriangle className="w-4 h-4" />
                      <span className="text-sm font-medium">{pendingChanges.length} pending changes</span>
                    </div>
                  )}
                  {isMonthLocked && (
                    <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-muted text-foreground/90 border border-border">
                      <Lock className="w-4 h-4" /> Month locked
                    </div>
                  )}
                </div>
              </div>

              {saveConflict && (
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 bg-red-500/10 px-3 py-2 rounded-xl border border-red-500/30 shadow-sm">
                  <div className="flex items-center gap-2 text-red-700 dark:text-red-400 text-sm font-medium">
                    <AlertTriangle className="w-4 h-4" />
                    <span>Save conflict detected — remote changes exist.</span>
                  </div>
                  <div className="flex gap-2">
                    <button onClick={handleReloadRemote} className="bg-card text-red-700 dark:text-red-400 px-3 py-1 rounded-md shadow-sm border border-red-500/30">Reload</button>
                    {planKind !== 'rolling' && <button onClick={handleForceSave} className="bg-red-700 text-white px-3 py-1 rounded-md shadow-sm">Force</button>}
                  </div>
                </div>
              )}
              {saveError && (
                <p role="alert" className="rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-400">
                  {saveError}
                </p>
              )}
            </div>
            {budgetBalanceIssues.length > 0 && (
              <div className="flex flex-col gap-2 bg-red-50 dark:bg-red-500/10 border border-red-300 px-3 py-2 rounded-lg w-full shadow-sm">
                <div className="flex items-center gap-2 text-red-800 dark:text-red-300 text-sm font-medium">
                  <AlertTriangle className="w-4 h-4" />
                  Budget allocations exceed available budget balance. Saving is disabled until budgets are rebalanced.
                </div>
                <ul className="text-xs text-red-700 dark:text-red-400 list-disc pl-5">
                  {budgetBalanceIssues.slice(0,3).map((msg, idx) => (
                    <li key={idx}>{msg}</li>
                  ))}
                  {budgetBalanceIssues.length > 3 && <li>...and {budgetBalanceIssues.length - 3} more</li>}
                </ul>
              </div>
            )}
          </div>
        </div>

        <AnalyticsSection
          totalSavings={cur.totSave}
          balance={cur.bal}
          income={data[sel].baseSalary ?? cur.inc}
          groceriesRemaining={cur.grocRem}
          groceriesBudget={cur.grocBudg}
          entertainmentRemaining={cur.entRem}
          entertainmentBudget={cur.entBudg}
          emergencyBufferMonths={emergencyBufferMonths}
          monthlyExpenseBaseline={monthlyExpenseBaseline}
          savingsRunwayMonths={savingsRunwayMonths}
          monthlyNet={monthlyNet}
          overspendWarning={cur.overspendWarning ?? null}
          criticalOverspend={cur.criticalOverspend ?? false}
          hasRollover={cur.hasRollover ?? false}
          showRollover={showRollover}
          rolloverAmount={(cur.prevGrocRem ?? 0) + (cur.prevEntRem ?? 0)}
          rolloverDaysRemaining={cur.rolloverDaysRemaining ?? null}
          autoRollover={autoRollover}
          onShowRolloverClick={() => setShowRollover(true)}
          onConfirmRollover={() => {
            const n = [...data];
            n[sel].save += (cur.prevGrocRem ?? 0) + (cur.prevEntRem ?? 0);
            n[sel].rolloverProcessed = true;
            n[sel].monthLocked = true;
            n[sel].entBudgLocked = true;
            setData(n);
            setShowRollover(false);
            setHasChanges(true);
          }}
          onCancelRollover={() => setShowRollover(false)}
        />

        {/* Responsive layout: Left column (Monthly + Variable), Right column (Fixed).
            lg:items-start prevents the default flex "stretch" from force-equalizing both
            columns' heights - without it, a long Fixed Expenses list (right column) stretched
            the left column (and therefore made the Budgets card's own box) taller than its
            actual content, leaving a large dead empty area under/inside the Budgets card. */}
        <div className="flex flex-col lg:flex-row lg:items-start gap-4 lg:gap-5 mb-6">
          {/* Left column: Monthly + Variable Expenses stacked */}
          <div className="w-full lg:flex-1 flex flex-col gap-4 lg:gap-5">
            {/* Income & Salary - compact card: read-only value + explicit action button per
                row (the buttons are the ONE real way to change these values now, not a
                redundant shortcut to an already-editable input). */}
            <IncomeSection
              income={data[sel].baseSalary ?? data[sel].inc}
              // Display the SUM of extra income already allocated this month (groc+ent+save
              // extras), not the transient "not yet split" data[sel].extraInc queue value -
              // that resets to 0 right after a split is applied, which made the stat look
              // like the extra income "disappeared" even though it was fully allocated.
              extraIncome={(data[sel].grocExtra || 0) + (data[sel].entExtra || 0) + (data[sel].saveExtra || 0)}
              locked={isMonthLocked}
              onChangeSalary={(newValue) => {
                handleMonthlyFocus('inc');
                handleMonthlyChange('inc', newValue);
                handleMonthlyBlur('inc', newValue);
              }}
              onAddExtraIncome={(amountToAdd) => {
                const newTotal = data[sel].extraInc + amountToAdd;
                handleMonthlyFocus('extraInc');
                handleMonthlyChange('extraInc', newTotal);
                handleMonthlyBlur('extraInc', newTotal);
              }}
              onOpenExtraHistory={() => setTransModal({ open: true, type: 'extra' })}
            />
            {salarySplitActive && (
              <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
              <div className="bg-card rounded-xl p-6 w-full max-w-lg shadow-2xl max-h-[90vh] overflow-y-auto">
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle className="w-5 h-5 text-primary" />
                <h3 className="font-bold text-primary">Salary Changed: {salaryInitial !== 0 ? (data[sel].inc - salaryInitial > 0 ? 'Increase' : 'Decrease') : 'New'} of {Math.abs(data[sel].inc - salaryInitial).toFixed(0)} SEK</h3>
              </div>
              <p className="text-sm text-primary mb-3">
                {salaryInitial < data[sel].inc 
                  ? 'Your salary increased. Allocate the additional amount across categories.' 
                  : 'Your salary decreased. Choose how to reduce your budgets.'}
              </p>
              
              {salarySplitError && (
                <div className="mb-3 p-3 bg-red-50 dark:bg-red-500/15 border border-red-300 dark:border-red-400 rounded-lg text-red-800 dark:text-red-300 text-sm flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  {salarySplitError}
                </div>
              )}
              
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Groceries</label>
                  <input 
                    type="number" 
                    placeholder="0" 
                    value={salarySplitAdj.groc || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      setSalarySplitAdj({
                        groc: v,
                        ent: Math.max(0, Math.abs(data[sel].inc - salaryInitial) - v - salarySplitAdj.save),
                        save: salarySplitAdj.save
                      });
                      setSalarySplitError('');
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                  />
                </div>
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Entertainment</label>
                  <input 
                    type="number" 
                    placeholder="0" 
                    value={salarySplitAdj.ent || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      setSalarySplitAdj({
                        ent: v,
                        groc: Math.max(0, Math.abs(data[sel].inc - salaryInitial) - v - salarySplitAdj.save),
                        save: salarySplitAdj.save
                      });
                      setSalarySplitError('');
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                  />
                </div>
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Savings</label>
                  <input 
                    type="number" 
                    placeholder="0" 
                    value={salarySplitAdj.save || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      setSalarySplitAdj({
                        save: v,
                        groc: salarySplitAdj.groc,
                        ent: Math.max(0, Math.abs(data[sel].inc - salaryInitial) - v - salarySplitAdj.groc)
                      });
                      setSalarySplitError('');
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                  />
                </div>
                <div className="col-span-full">
                  <div className="text-sm text-muted-foreground mb-2">
                    Allocated: {(salarySplitAdj.groc + salarySplitAdj.ent + salarySplitAdj.save).toFixed(0)} / {Math.abs(data[sel].inc - salaryInitial).toFixed(0)} SEK
                  </div>
                  {data[sel].inc < salaryInitial && (
                    <p className="text-sm text-muted-foreground mb-2">
                      Savings reductions use this month&apos;s savings first, then draw from previous savings if needed.
                    </p>
                  )}
                  <label className="flex items-center gap-2 mb-3 text-sm text-foreground/90">
                    <input 
                      type="checkbox"
                      checked={salarySplitApplyFuture}
                      onChange={(e) => setSalarySplitApplyFuture(e.target.checked)}
                      className="w-4 h-4 rounded"
                    />
                    <span>Apply to all future months</span>
                  </label>
                  {salarySplitApplyFuture && data.slice(sel + 1).some(month => month.untracked) && (
                    <p className="mb-3 text-sm text-muted-foreground">Untracked months will be skipped.</p>
                  )}
                  <button
                    onClick={() => {
                      const total = salarySplitAdj.groc + salarySplitAdj.ent + salarySplitAdj.save;
                      const diff = Math.abs(data[sel].inc - salaryInitial);
                      if(Math.abs(total - diff) > 0.01) {
                        setSalarySplitError(`Total must equal ${diff.toFixed(0)} SEK. Current total: ${total.toFixed(0)} SEK`);
                        return;
                      }
                      const isIncrease = data[sel].inc > salaryInitial;
                      const affectedMonths = salarySplitApplyFuture
                        ? Array.from({ length: data.length - sel }, (_, i) => sel + i).filter(index => !data[index].untracked)
                        : [sel];
                      const dataSnapshots = affectedMonths.map(idx => ({
                        idx,
                        data: {
                          ...data[idx],
                          inc: idx === sel ? salaryInitial : data[idx].inc,
                          baseSalary: idx === sel ? salaryInitial : data[idx].baseSalary
                        }
                      }));
                      const varSnapshots = affectedMonths.map(idx => ({ idx, grocBudg: varExp.grocBudg[idx], entBudg: varExp.entBudg[idx] }));
                      const tempData = data.map(d => ({ ...d }));
                      const tempVar = {
                        ...varExp,
                        grocBudg: [...varExp.grocBudg],
                        entBudg: [...varExp.entBudg]
                      };

                      for (const idx of affectedMonths) {
                        if (salarySplitApplyFuture && idx !== sel) {
                          tempData[idx].inc = data[sel].inc;
                          tempData[idx].baseSalary = data[sel].baseSalary;
                        }
                        const grocExtras = (tempData[idx].grocBonus || 0) + (tempData[idx].grocExtra || 0);
                        const entExtras = (tempData[idx].entBonus || 0) + (tempData[idx].entExtra || 0);
                        const saveExtras = (tempData[idx].saveBonus || 0) + (tempData[idx].saveExtra || 0);
                        let newSaveVal = tempData[idx].save;
                        let newGrocBase = tempVar.grocBudg[idx];
                        let newEntBase = tempVar.entBudg[idx];

                        if (isIncrease) {
                          newSaveVal += salarySplitAdj.save;
                          newGrocBase += salarySplitAdj.groc;
                          newEntBase += salarySplitAdj.ent;
                        } else {
                          const previousSavings = calculateMonthly({
                            data: tempData,
                            fixed,
                            varExp: tempVar,
                            months
                          }).items[idx].prev;
                          const savingsReduction = applySalarySavingsReduction({
                            data: tempData[idx],
                            amount: salarySplitAdj.save,
                            previousSavings,
                            currentSavingsIncludesPrevious: idx >= savingsStartIndex
                          });
                          if (!savingsReduction) {
                            const available = Math.max(0, newSaveVal + saveExtras) + Math.max(0, previousSavings);
                            setSalarySplitError(
                              `Savings reduction for ${months[idx].name} exceeds available current and previous savings (${available.toFixed(0)} SEK). Reduce the savings adjustment or allocate more of the salary decrease to another category.`
                            );
                            return;
                          }
                          tempData[idx] = savingsReduction.data;
                          newSaveVal = savingsReduction.data.save;
                          newGrocBase = Math.max(0, newGrocBase + grocExtras - salarySplitAdj.groc) - grocExtras;
                          newEntBase = Math.max(0, newEntBase + entExtras - salarySplitAdj.ent) - entExtras;
                        }

                        const newGrocTotal = newGrocBase + grocExtras;
                        const newEntTotal = newEntBase + entExtras;
                        let newSaveTotal = newSaveVal + saveExtras;
                        if (!isIncrease) {
                          // Savings is the balancing bucket for a salary decrease. Recompute it
                          // from the same available-balance formula used by validation so carried
                          // savings cannot leave the old total in place.
                          const availableAfterSalaryChange = computeAvailableBudget(
                            idx, tempData, fixed, savingsStartIndex, tempVar
                          );
                          newSaveTotal = availableAfterSalaryChange - newGrocTotal - newEntTotal;
                          newSaveVal = newSaveTotal - saveExtras;
                        }
                        const balanceCheck = validateBudgetBalance(idx, newSaveTotal, newGrocTotal, newEntTotal, {
                          dataOverride: tempData, varOverride: tempVar, fixedOverride: fixed
                        });
                        if (!balanceCheck.valid) {
                          setSalarySplitError(balanceCheck.message);
                          return;
                        }

                        tempData[idx].save = newSaveVal;
                        tempData[idx].defSave = newSaveVal;
                        tempVar.grocBudg[idx] = newGrocBase;
                        tempVar.entBudg[idx] = newEntBase;

                      }

                      const projected = calculateMonthly({ data: tempData, fixed, varExp: tempVar, months }).items;
                      const insufficientIdx = projected.findIndex((month, idx) =>
                        idx >= sel && (tempData[idx].salarySavingsDraw ?? 0) > 0 && month.prev < -0.01
                      );
                      if (insufficientIdx !== -1) {
                        setSalarySplitError(`Previous savings are insufficient for the planned draw in ${months[insufficientIdx].name}. Adjust the salary split or future plans.`);
                        return;
                      }

                      setData(tempData);
                      setVarExp(tempVar);
                      setLastAdjustments(prev => ({
                        ...prev,
                        salary: {
                          oldVal: salaryInitial,
                          newVal: data[sel].inc,
                          months: affectedMonths,
                          dataSnapshots,
                          varSnapshots
                        }
                      }));
                      setSalarySplitAdj({ groc: 0, ent: 0, save: 0 });
                      setSalarySplitActive(false);
                      setSalarySplitError('');
                      setSalarySplitApplyFuture(false);
                      setHasChanges(true);
                    }}
                    className="w-full bg-primary text-white p-3 rounded-xl hover:bg-primary/90 active:bg-primary/80 shadow-md transition-all"
                  >
                    Apply Salary Change Split
                  </button>
                  <button
                    onClick={() => {
                      // Reset to initial salary
                      const n = [...data];
                      n[sel].inc = salaryInitial;
                      n[sel].baseSalary = salaryInitial;
                      setData(n);
                      setSalarySplitActive(false);
                      setSalarySplitAdj({ groc: 0, ent: 0, save: 0 });
                      setSalarySplitError('');
                      setSalarySplitApplyFuture(false);
                    }}
                    className="mt-2 w-full bg-muted text-foreground p-2 rounded-xl hover:bg-muted"
                  >
                    Cancel & Revert Salary
                  </button>
                </div>
              </div>
              </div>
            </div>
          )}

          {forceRebalanceOpen && budgetBalanceIssues.length > 0 && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
              <div className="bg-card rounded-xl p-6 w-full max-w-2xl shadow-2xl max-h-[90vh] overflow-y-auto">
                <div className="flex items-center gap-2 mb-3">
                  <AlertTriangle className="w-6 h-6 text-red-600 dark:text-red-400" />
                  <h3 className="text-xl font-bold text-foreground">Budget Rebalance Required</h3>
                </div>
                <div className="mb-4 p-3 bg-red-50 dark:bg-red-500/10 border border-red-300 dark:border-red-500/30 rounded-lg">
                  <p className="text-sm text-red-800 dark:text-red-300 font-medium mb-1">Month: {months[forceRebalanceTotals?.idx ?? sel].name}</p>
                  <p className="text-sm text-red-800 dark:text-red-300">
                    Your budget allocations must equal the available balance. Current difference: <span className="font-bold">{(forceRebalanceTotals?.deficit ?? 0).toFixed(0)} SEK</span>
                  </p>
                  <div className="mt-2 text-xs text-red-700 dark:text-red-400">
                    <div>Available balance: <span className="font-bold">{(forceRebalanceTotals?.available ?? 0).toFixed(0)} SEK</span></div>
                    <div>Current total budgets: {((forceRebalanceTotals?.saveTotal ?? 0) + (forceRebalanceTotals?.grocTotal ?? 0) + (forceRebalanceTotals?.entTotal ?? 0)).toFixed(0)} SEK</div>
                    <div className="font-medium mt-1">⚠️ Sum of budgets must exactly equal available balance</div>
                  </div>
                </div>

                {forceRebalanceError && (
                  <div className="mb-3 p-3 bg-red-50 dark:bg-red-500/15 border border-red-300 dark:border-red-400 rounded-lg text-red-800 dark:text-red-300 text-sm flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4" />
                    {forceRebalanceError}
                  </div>
                )}

                <div className="mb-4">
                  <h4 className="font-semibold text-foreground mb-3">Quick Fix Options (allocate exactly {(forceRebalanceTotals?.available ?? 0).toFixed(0)} SEK)</h4>
                  <div className="space-y-2">
                    <button
                      onClick={() => {
                        const newSave = (forceRebalanceTotals?.available ?? 0) - (forceRebalanceTotals?.grocTotal ?? 0) - (forceRebalanceTotals?.entTotal ?? 0);
                        setForceRebalanceValues({ save: Math.max(0, newSave), groc: forceRebalanceTotals?.grocTotal ?? 0, ent: forceRebalanceTotals?.entTotal ?? 0 });
                        setSelectedOption('adjust-save');
                        setForceRebalanceError('');
                      }}
                      className={`w-full p-3 border rounded-lg text-left transition-all ${selectedOption === 'adjust-save' ? 'bg-primary/15 border-primary ring-2 ring-primary/30' : 'bg-muted/50 hover:bg-primary/10 border-border'}`}>
                      <div className="font-medium text-foreground">Option 1: Adjust Savings</div>
                      <div className="text-sm text-primary mt-1">Savings: {(forceRebalanceTotals?.saveTotal ?? 0).toFixed(0)} → <span className="font-bold">{Math.max(0, (forceRebalanceTotals?.available ?? 0) - (forceRebalanceTotals?.grocTotal ?? 0) - (forceRebalanceTotals?.entTotal ?? 0)).toFixed(0)} SEK</span></div>
                      <div className="text-xs text-muted-foreground mt-1">Keep groceries and entertainment unchanged</div>
                    </button>
                    <button
                      onClick={() => {
                        const newGroc = (forceRebalanceTotals?.available ?? 0) - (forceRebalanceTotals?.saveTotal ?? 0) - (forceRebalanceTotals?.entTotal ?? 0);
                        setForceRebalanceValues({ save: forceRebalanceTotals?.saveTotal ?? 0, groc: Math.max(0, newGroc), ent: forceRebalanceTotals?.entTotal ?? 0 });
                        setSelectedOption('adjust-groc');
                        setForceRebalanceError('');
                      }}
                      className={`w-full p-3 border rounded-lg text-left transition-all ${selectedOption === 'adjust-groc' ? 'bg-primary/15 border-primary ring-2 ring-primary/30' : 'bg-muted/50 hover:bg-primary/10 border-border'}`}>
                      <div className="font-medium text-foreground">Option 2: Adjust Groceries</div>
                      <div className="text-sm text-primary mt-1">Groceries: {(forceRebalanceTotals?.grocTotal ?? 0).toFixed(0)} → <span className="font-bold">{Math.max(0, (forceRebalanceTotals?.available ?? 0) - (forceRebalanceTotals?.saveTotal ?? 0) - (forceRebalanceTotals?.entTotal ?? 0)).toFixed(0)} SEK</span></div>
                      <div className="text-xs text-muted-foreground mt-1">Keep savings and entertainment unchanged</div>
                    </button>
                    <button
                      onClick={() => {
                        const newEnt = (forceRebalanceTotals?.available ?? 0) - (forceRebalanceTotals?.saveTotal ?? 0) - (forceRebalanceTotals?.grocTotal ?? 0);
                        setForceRebalanceValues({ save: forceRebalanceTotals?.saveTotal ?? 0, groc: forceRebalanceTotals?.grocTotal ?? 0, ent: Math.max(0, newEnt) });
                        setSelectedOption('adjust-ent');
                        setForceRebalanceError('');
                      }}
                      className={`w-full p-3 border rounded-lg text-left transition-all ${selectedOption === 'adjust-ent' ? 'bg-primary/15 border-primary ring-2 ring-primary/30' : 'bg-muted/50 hover:bg-primary/10 border-border'}`}>
                      <div className="font-medium text-foreground">Option 3: Adjust Entertainment</div>
                      <div className="text-sm text-primary mt-1">Entertainment: {(forceRebalanceTotals?.entTotal ?? 0).toFixed(0)} → <span className="font-bold">{Math.max(0, (forceRebalanceTotals?.available ?? 0) - (forceRebalanceTotals?.saveTotal ?? 0) - (forceRebalanceTotals?.grocTotal ?? 0)).toFixed(0)} SEK</span></div>
                      <div className="text-xs text-muted-foreground mt-1">Keep savings and groceries unchanged</div>
                    </button>
                    <button
                      onClick={() => {
                        const equalSplit = (forceRebalanceTotals?.available ?? 0) / 3;
                        setForceRebalanceValues({ save: equalSplit, groc: equalSplit, ent: equalSplit });
                        setSelectedOption('equal-split');
                        setForceRebalanceError('');
                      }}
                      className={`w-full p-3 border rounded-lg text-left transition-all ${selectedOption === 'equal-split' ? 'bg-primary/15 border-primary ring-2 ring-primary/30' : 'bg-muted/50 hover:bg-primary/10 border-border'}`}>
                      <div className="font-medium text-foreground">Option 4: Equal Split</div>
                      <div className="text-sm text-primary mt-1">
                        Each category: <span className="font-bold">{(((forceRebalanceTotals?.available ?? 0) / 3)).toFixed(0)} SEK</span>
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">Distribute available balance equally across all categories</div>
                    </button>
                  </div>
                </div>

                <div className="mb-4">
                  <h4 className="font-semibold text-foreground mb-2">Or Adjust Manually (this month only)</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs mb-1 font-medium text-foreground/90">Savings</label>
                      <input
                        type="number"
                        min="0"
                        value={forceRebalanceValues.save || ''}
                        onChange={(e) => {
                          setForceRebalanceValues(prev => ({ ...prev, save: sanitizeNumberInput(e.target.value) }));
                          setSelectedOption('manual');
                          setForceRebalanceError('');
                        }}
                        className="w-full p-2 border-2 border-border rounded-lg focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                      />
                    </div>
                    <div>
                      <label className="block text-xs mb-1 font-medium text-foreground/90">Groceries</label>
                      <input
                        type="number"
                        min="0"
                        value={forceRebalanceValues.groc || ''}
                        onChange={(e) => {
                          setForceRebalanceValues(prev => ({ ...prev, groc: sanitizeNumberInput(e.target.value) }));
                          setSelectedOption('manual');
                          setForceRebalanceError('');
                        }}
                        className="w-full p-2 border-2 border-border rounded-lg focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                      />
                    </div>
                    <div>
                      <label className="block text-xs mb-1 font-medium text-foreground/90">Entertainment</label>
                      <input
                        type="number"
                        min="0"
                        value={forceRebalanceValues.ent || ''}
                        onChange={(e) => {
                          setForceRebalanceValues(prev => ({ ...prev, ent: sanitizeNumberInput(e.target.value) }));
                          setSelectedOption('manual');
                          setForceRebalanceError('');
                        }}
                        className="w-full p-2 border-2 border-border rounded-lg focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                      />
                    </div>
                  </div>
                  <div className="mt-2 text-xs text-muted-foreground flex justify-between">
                    <span>New total: <span className={Math.abs(forceRebalanceTotal - (forceRebalanceTotals?.available ?? 0)) > 0.01 ? 'text-red-600 font-bold' : 'text-green-600 font-bold'}>{forceRebalanceTotal.toFixed(0)} SEK</span></span>
                    <span>Must equal: <span className="font-bold">{(forceRebalanceTotals?.available ?? 0).toFixed(0)} SEK</span></span>
                  </div>
                  {selectedOption === 'manual' && budgetBalanceIssues.length > 1 && (
                    <p className="mt-2 text-xs text-amber-700 bg-amber-500/10 border border-amber-500/30 rounded-lg p-2">
                      Manual values only apply to this month (each problematic month has a different available balance, so the same numbers can&apos;t be copied to all of them). Use a Quick Fix option above to fix all {budgetBalanceIssues.length} months at once.
                    </p>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2">
                  <button
                    onClick={applyForceRebalance}
                    className="flex-1 bg-primary text-white px-4 py-3 rounded-lg hover:bg-primary/90 active:bg-primary/80 shadow-md transition-all font-semibold"
                  >
                    Apply This Month
                  </button>
                  {budgetBalanceIssues && budgetBalanceIssues.length > 1 && selectedOption !== 'manual' && (
                    <button
                      onClick={applyForceRebalanceToAll}
                      className="flex-1 bg-primary/80 text-white px-4 py-3 rounded-lg hover:bg-primary/90 active:bg-primary shadow-md transition-all font-semibold"
                      title={`Apply selected option to all ${budgetBalanceIssues.length} problematic months at once`}
                    >
                      Fix All ({budgetBalanceIssues.length})
                    </button>
                  )}
                  <button
                    onClick={cancelForceRebalance}
                    className="flex-1 bg-muted-foreground/40 text-white px-4 py-3 rounded-lg hover:bg-muted-foreground/50 active:bg-muted-foreground/60 shadow-md transition-all font-semibold"
                    title="Revert to the last valid budget state for this month and close"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            </div>
          )}

          {budgetRebalanceModal && (
            <div className="mt-4 p-4 bg-gradient-to-r from-yellow-50 to-orange-50 dark:from-yellow-500/10 dark:to-orange-500/10 border-2 border-yellow-300 dark:border-yellow-500/30 rounded-xl shadow-md">
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle className="w-5 h-5 text-yellow-700 dark:text-yellow-400" />
                <h3 className="font-bold text-yellow-900 dark:text-yellow-300">
                  Budget Changed: {budgetRebalanceModal.type === 'save' ? 'Savings' : budgetRebalanceModal.type === 'groc' ? 'Groceries' : 'Entertainment'} 
                  {' '}({budgetRebalanceModal.newVal > budgetRebalanceModal.oldVal ? '+' : ''}{(budgetRebalanceModal.newVal - budgetRebalanceModal.oldVal).toFixed(0)} SEK)
                </h3>
              </div>
              <p className="text-sm text-yellow-700 dark:text-yellow-400 mb-3">
                To maintain budget balance, redistribute {Math.abs(budgetRebalanceModal.newVal - budgetRebalanceModal.oldVal).toFixed(0)} SEK between the other budgets.
              </p>
              
              {budgetRebalanceError && (
                <div className="mb-3 p-3 bg-red-50 dark:bg-red-500/15 border border-red-300 dark:border-red-400 rounded-lg text-red-800 dark:text-red-300 text-sm flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  {budgetRebalanceError}
                </div>
              )}
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {budgetRebalanceModal.type !== 'save' && (
                  <div>
                    <label className="block text-sm mb-2 font-medium text-foreground/90">Savings</label>
                    <input 
                      type="number" 
                      placeholder="0" 
                      value={budgetRebalanceModal.split.a || ''} 
                      onChange={(e) => {
                        const v = sanitizeNumberInput(e.target.value);
                        setBudgetRebalanceModal(prev => prev ? {
                          ...prev,
                          split: {
                            a: v,
                            b: Math.max(0, Math.abs(prev.newVal - prev.oldVal) - v)
                          }
                        } : null);
                        setBudgetRebalanceError('');
                      }} 
                      className="w-full p-3 border-2 border-border rounded-xl focus:border-yellow-500 focus:ring-2 focus:ring-yellow-200 transition-all"
                    />
                  </div>
                )}
                {budgetRebalanceModal.type !== 'groc' && (
                  <div>
                    <label className="block text-sm mb-2 font-medium text-foreground/90">Groceries</label>
                    <input 
                      type="number" 
                      placeholder="0" 
                      value={(budgetRebalanceModal.type === 'save' ? budgetRebalanceModal.split.a : budgetRebalanceModal.split.b) || ''} 
                      onChange={(e) => {
                        const v = sanitizeNumberInput(e.target.value);
                        setBudgetRebalanceModal(prev => prev ? {
                          ...prev,
                          split: prev.type === 'save' ? {
                            a: v,
                            b: Math.max(0, Math.abs(prev.newVal - prev.oldVal) - v)
                          } : {
                            a: prev.split.a,
                            b: v
                          }
                        } : null);
                        setBudgetRebalanceError('');
                      }} 
                      className="w-full p-3 border-2 border-border rounded-xl focus:border-yellow-500 focus:ring-2 focus:ring-yellow-200 transition-all"
                    />
                  </div>
                )}
                {budgetRebalanceModal.type !== 'ent' && (
                  <div>
                    <label className="block text-sm mb-2 font-medium text-foreground/90">Entertainment</label>
                    <input 
                      type="number" 
                      placeholder="0" 
                      value={budgetRebalanceModal.split.b || ''} 
                      onChange={(e) => {
                        const v = sanitizeNumberInput(e.target.value);
                        setBudgetRebalanceModal(prev => prev ? {
                          ...prev,
                          split: {
                            a: Math.max(0, Math.abs(prev.newVal - prev.oldVal) - v),
                            b: v
                          }
                        } : null);
                        setBudgetRebalanceError('');
                      }} 
                      className="w-full p-3 border-2 border-border rounded-xl focus:border-yellow-500 focus:ring-2 focus:ring-yellow-200 transition-all"
                    />
                  </div>
                )}
                <div className="col-span-full">
                  <div className="text-sm text-muted-foreground mb-2">
                    Allocated: {(budgetRebalanceModal.split.a + budgetRebalanceModal.split.b).toFixed(0)} / {Math.abs(budgetRebalanceModal.newVal - budgetRebalanceModal.oldVal).toFixed(0)} SEK
                  </div>
                </div>
              </div>
              
              <div className="mt-3 p-3 bg-card rounded-lg text-xs text-muted-foreground">
                This only changes {months[sel]?.name ?? 'this month'}. To set exact amounts for
                several months at once, use <span className="font-semibold text-foreground/90">Set Budgets</span> in the Budgets card.
              </div>
              
              <div className="flex gap-2 mt-4">
                  <button
                    onClick={() => {
                      const total = budgetRebalanceModal.split.a + budgetRebalanceModal.split.b;
                      const diff = Math.abs(budgetRebalanceModal.newVal - budgetRebalanceModal.oldVal);
                      if(Math.abs(total - diff) > 0.01) {
                        setBudgetRebalanceError(`Total must equal ${diff.toFixed(0)} SEK. Current total: ${total.toFixed(0)} SEK`);
                        return;
                      }
                      
                      const multiplier = budgetRebalanceModal.newVal > budgetRebalanceModal.oldVal ? -1 : 1; // If budget increased, others decrease
                      // Single-month only. Multi-month editing lives in the Set Budgets modal, which
                      // SETS exact amounts per month; copying this edit's delta into future months
                      // was wrong (it shifted every later month by the delta instead of setting it).
                      const affectedMonths = [sel];
                      // NOTE: bonus/extra are historical/analytics-only values and are never
                      // adjusted by rebalancing; the base absorbs the full delta (can go negative)
                      // so the effective total (base+bonus+extra) matches the target exactly.
                      const baselineData = data.map((d, idx) => {
                        if (budgetRebalanceModal.type === 'save' && idx === sel) {
                          const saveExtras = (d.saveBonus || 0) + (d.saveExtra || 0);
                          const baseSave = budgetRebalanceModal.oldVal - saveExtras;
                          return { ...d, save: baseSave, defSave: baseSave };
                        }
                        return { ...d };
                      });
                      const dataSnapshots = affectedMonths.map(idx => ({ idx, data: { ...baselineData[idx] } }));
                      const varSnapshots = affectedMonths.map(idx => ({ idx, grocBudg: varExp.grocBudg[idx], entBudg: varExp.entBudg[idx] }));
                      const tempData = baselineData.map(d => ({ ...d }));
                      const tempVar = {
                        ...varExp,
                        grocBudg: [...varExp.grocBudg],
                        entBudg: [...varExp.entBudg]
                      };

                      for (const idx of affectedMonths) {
                        const grocExtras = (tempData[idx].grocBonus || 0) + (tempData[idx].grocExtra || 0);
                        const entExtras = (tempData[idx].entBonus || 0) + (tempData[idx].entExtra || 0);
                        const saveExtras = (tempData[idx].saveBonus || 0) + (tempData[idx].saveExtra || 0);
                        let newSaveVal = tempData[idx].save;
                        let newGrocBase = tempVar.grocBudg[idx];
                        let newEntBase = tempVar.entBudg[idx];

                        // Base absorbs the full delta (no clamping) so bonus/extra stay untouched
                        // historical values and the effective total matches the target exactly.
                        if (budgetRebalanceModal.type === 'save') {
                          const baseSaveTarget = budgetRebalanceModal.newVal - saveExtras;
                          newSaveVal = baseSaveTarget;
                          newGrocBase = newGrocBase + (multiplier * budgetRebalanceModal.split.a);
                          newEntBase = newEntBase + (multiplier * budgetRebalanceModal.split.b);
                        } else if (budgetRebalanceModal.type === 'groc') {
                          newGrocBase = budgetRebalanceModal.newVal - grocExtras;
                          newSaveVal = tempData[idx].save + (multiplier * budgetRebalanceModal.split.a);
                          newEntBase = newEntBase + (multiplier * budgetRebalanceModal.split.b);
                        } else {
                          newEntBase = budgetRebalanceModal.newVal - entExtras;
                          newSaveVal = tempData[idx].save + (multiplier * budgetRebalanceModal.split.a);
                          newGrocBase = newGrocBase + (multiplier * budgetRebalanceModal.split.b);
                        }

                        const newSaveTotal = newSaveVal + saveExtras;
                        const newGrocTotal = newGrocBase + grocExtras;
                        const newEntTotal = newEntBase + entExtras;
                        const balanceCheck = validateBudgetBalance(idx, newSaveTotal, newGrocTotal, newEntTotal, { dataOverride: tempData, fixedOverride: fixed });
                        if (!balanceCheck.valid) {
                          setBudgetRebalanceError(balanceCheck.message);
                          return;
                        }

                        tempData[idx].save = newSaveVal;
                        tempData[idx].defSave = newSaveVal;
                        tempVar.grocBudg[idx] = newGrocBase;
                        tempVar.entBudg[idx] = newEntBase;
                      }

                      setData(tempData);
                      setVarExp(tempVar);
                      setLastAdjustments(prev => ({
                        ...prev,
                        budget: {
                          type: budgetRebalanceModal.type,
                          oldVal: budgetRebalanceModal.oldVal,
                          newVal: budgetRebalanceModal.newVal,
                          months: affectedMonths,
                          dataSnapshots,
                          varSnapshots
                        }
                      }));
                      setBudgetRebalanceModal(null);
                      setBudgetRebalanceError('');
                      setBudgetRebalanceApplyFuture(false);
                      setHasChanges(true);
                    }}
                    className="w-full bg-yellow-600 text-white p-3 rounded-xl hover:bg-yellow-700 active:bg-yellow-800 shadow-md transition-all"
                  >
                    Apply Budget Rebalance
                  </button>
                  <button
                    onClick={() => {
                      // Cancel and revert to original value
                      const n = [...data];
                      const nv = {...varExp};
                      if (budgetRebalanceModal.type === 'save') {
                        n[sel].save = budgetRebalanceModal.oldVal;
                        n[sel].defSave = budgetRebalanceModal.oldVal;
                      } else if (budgetRebalanceModal.type === 'groc') {
                        // Revert to the exact pre-edit total; base absorbs bonus/extra without clamping.
                        nv.grocBudg[sel] = budgetRebalanceModal.oldVal - data[sel].grocBonus - (data[sel].grocExtra || 0);
                      } else if (budgetRebalanceModal.type === 'ent') {
                        nv.entBudg[sel] = budgetRebalanceModal.oldVal - data[sel].entBonus - (data[sel].entExtra || 0);
                      }
                      setData(n);
                      setVarExp(nv);
                      setBudgetRebalanceModal(null);
                      setBudgetRebalanceError('');
                      setBudgetRebalanceApplyFuture(false);
                    }}
                    className="mt-2 w-full bg-muted text-foreground p-2 rounded-xl hover:bg-muted"
                  >
                    Cancel & Revert
                  </button>
                </div>
            </div>
          )}

          {newExpenseSplit && (() => {
            const firstIdx = newExpenseSplit.expense.amts.findIndex(a => a > 0);
            const firstAmt = newExpenseSplit.expense.amts[firstIdx];
            const availableAfterAdd = computeAvailableBudget(firstIdx, data, fixed, savingsStartIndex, varExp) - firstAmt;
            const reduceBudget = (base: number, extras: number, amount: number) =>
              Math.max(0, base + extras - amount) - extras;
            const grocExtras = (data[firstIdx].grocBonus || 0) + (data[firstIdx].grocExtra || 0);
            const entExtras = (data[firstIdx].entBonus || 0) + (data[firstIdx].entExtra || 0);
            const saveExtras = (data[firstIdx].saveBonus || 0) + (data[firstIdx].saveExtra || 0);
            const postSave = reduceBudget(data[firstIdx].save, saveExtras, newExpenseSplit.split.save);
            const postGrocBase = reduceBudget(varExp.grocBudg[firstIdx], grocExtras, newExpenseSplit.split.groc);
            const postEntBase = reduceBudget(varExp.entBudg[firstIdx], entExtras, newExpenseSplit.split.ent);
            const postGrocTotal = postGrocBase + grocExtras;
            const postEntTotal = postEntBase + entExtras;
            const postSaveTotal = postSave + saveExtras;
            const postBudgets = postSaveTotal + postGrocTotal + postEntTotal;
            const balanceGap = postBudgets - availableAfterAdd;

            return (
              <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
              <div className="bg-card rounded-xl p-6 w-full max-w-lg shadow-2xl max-h-[90vh] overflow-y-auto">
                <div className="flex items-center gap-2 mb-3">
                  <AlertTriangle className="w-5 h-5 text-red-600 dark:text-red-400" />
                  <h3 className="font-bold text-red-900 dark:text-red-300">New Fixed Expense: {newExpenseSplit.expense.name}</h3>
                </div>
                <p className="text-sm text-red-800 dark:text-red-300 mb-3">
                  This expense affects {newExpenseSplit.expense.amts.filter(a => a > 0).length} month(s). 
                  For the first affected month ({months[firstIdx].name}), allocate {firstAmt.toFixed(0)} SEK budget reduction across categories.
                </p>
                <div className="mb-3 p-3 bg-card border border-red-500/30 rounded-lg text-xs text-foreground/90">
                  <div className="flex justify-between"><span>Available after adding</span><span>{availableAfterAdd.toFixed(0)} SEK</span></div>
                  <div className="flex justify-between"><span>Budgets after split</span><span>{postBudgets.toFixed(0)} SEK</span></div>
                  <div className={`flex justify-between font-semibold ${Math.abs(balanceGap) > 0.5 ? 'text-red-600 dark:text-red-400' : 'text-green-700 dark:text-green-400'}`}>
                    <span>Balance gap</span>
                    <span>{balanceGap.toFixed(0)} SEK</span>
                  </div>
                  <div className="mt-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="flex justify-between"><span>Save</span><span>{postSaveTotal.toFixed(0)} SEK</span></div>
                    <div className="flex justify-between"><span>Groceries</span><span>{postGrocTotal.toFixed(0)} SEK</span></div>
                    <div className="flex justify-between"><span>Entertainment</span><span>{postEntTotal.toFixed(0)} SEK</span></div>
                  </div>
                </div>
                
                {newExpenseSplitError && (
                  <div className="mb-3 p-3 bg-red-50 dark:bg-red-500/15 border border-red-300 dark:border-red-400 rounded-lg text-red-800 dark:text-red-300 text-sm flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4" />
                    {newExpenseSplitError}
                  </div>
                )}
                
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm mb-2 font-medium text-foreground/90">Reduce Savings</label>
                    <input 
                      type="number" 
                      min="0"
                      placeholder="0" 
                      value={newExpenseSplit.split.save || ''} 
                      onChange={(e) => {
                        const v = sanitizeNumberInput(e.target.value);
                        setNewExpenseSplit(prev => prev ? {
                          ...prev,
                          split: {
                            ...prev.split,
                            save: v
                          }
                        } : null);
                        setNewExpenseSplitError('');
                      }} 
                      className="w-full p-3 border-2 border-border rounded-xl focus:border-red-500 focus:ring-2 focus:ring-red-200 transition-all"
                    />
                  </div>
                  <div>
                    <label className="block text-sm mb-2 font-medium text-foreground/90">Reduce Groceries</label>
                    <input 
                      type="number" 
                      min="0"
                      placeholder="0" 
                      value={newExpenseSplit.split.groc || ''} 
                      onChange={(e) => {
                        const v = sanitizeNumberInput(e.target.value);
                        setNewExpenseSplit(prev => prev ? {
                          ...prev,
                          split: {
                            ...prev.split,
                            groc: v
                          }
                        } : null);
                        setNewExpenseSplitError('');
                      }} 
                      className="w-full p-3 border-2 border-border rounded-xl focus:border-red-500 focus:ring-2 focus:ring-red-200 transition-all"
                    />
                  </div>
                  <div>
                    <label className="block text-sm mb-2 font-medium text-foreground/90">Reduce Entertainment</label>
                    <input 
                      type="number" 
                      min="0"
                      placeholder="0" 
                      value={newExpenseSplit.split.ent || ''} 
                      onChange={(e) => {
                        const v = sanitizeNumberInput(e.target.value);
                        setNewExpenseSplit(prev => prev ? {
                          ...prev,
                          split: {
                            ...prev.split,
                            ent: v
                          }
                        } : null);
                        setNewExpenseSplitError('');
                      }} 
                      className="w-full p-3 border-2 border-border rounded-xl focus:border-red-500 focus:ring-2 focus:ring-red-200 transition-all"
                    />
                  </div>
                  <div className="col-span-full">
                    <div className="text-sm text-muted-foreground mb-2">
                      Allocated: {(newExpenseSplit.split.save + newExpenseSplit.split.groc + newExpenseSplit.split.ent).toFixed(0)} / {firstAmt.toFixed(0)} SEK
                    </div>
                    <label className="flex items-center gap-2 mb-3 text-sm text-foreground/90">
                      <input 
                        type="checkbox"
                        checked={newExpenseSplit.applyToAll}
                        onChange={(e) => setNewExpenseSplit(prev => prev ? {...prev, applyToAll: e.target.checked} : null)}
                        className="w-4 h-4 rounded"
                      />
                      <span>Apply same split to all affected months</span>
                    </label>
                    <button
                      onClick={() => {
                        const total = newExpenseSplit.split.save + newExpenseSplit.split.groc + newExpenseSplit.split.ent;
                        if(Math.abs(total - firstAmt) > 0.01) {
                          setNewExpenseSplitError(`Total must equal ${firstAmt.toFixed(0)} SEK. Current total: ${total.toFixed(0)} SEK`);
                          return;
                        }
                        const tempData = data.map(d => ({ ...d }));
                        const tempVar = {
                          ...varExp,
                          grocBudg: [...varExp.grocBudg],
                          entBudg: [...varExp.entBudg]
                        };
                        const tempFixed = fixed.map(f => ({ ...f, amts: [...f.amts], spent: [...f.spent] }));
                        const dataSnapshots: { idx: number; data: DataItem }[] = [];
                        const varSnapshots: { idx: number; grocBudg: number; entBudg: number }[] = [];

                        if (newExpenseSplit.applyToAll) {
                          for (let i = 0; i < data.length; i++) {
                            if (newExpenseSplit.expense.amts[i] > 0) {
                              dataSnapshots.push({ idx: i, data: { ...tempData[i] } });
                              varSnapshots.push({ idx: i, grocBudg: tempVar.grocBudg[i], entBudg: tempVar.entBudg[i] });
                              const saveExtras = (tempData[i].saveBonus || 0) + (tempData[i].saveExtra || 0);
                              const grocExtras = (tempData[i].grocBonus || 0) + (tempData[i].grocExtra || 0);
                              const entExtras = (tempData[i].entBonus || 0) + (tempData[i].entExtra || 0);
                              tempData[i].save = reduceBudget(tempData[i].save, saveExtras, newExpenseSplit.split.save);
                              tempData[i].defSave = tempData[i].save;
                              tempVar.grocBudg[i] = reduceBudget(tempVar.grocBudg[i], grocExtras, newExpenseSplit.split.groc);
                              tempVar.entBudg[i] = reduceBudget(tempVar.entBudg[i], entExtras, newExpenseSplit.split.ent);
                            }
                          }
                        } else {
                          dataSnapshots.push({ idx: firstIdx, data: { ...tempData[firstIdx] } });
                          varSnapshots.push({ idx: firstIdx, grocBudg: tempVar.grocBudg[firstIdx], entBudg: tempVar.entBudg[firstIdx] });
                          tempData[firstIdx].save = reduceBudget(tempData[firstIdx].save, saveExtras, newExpenseSplit.split.save);
                          tempData[firstIdx].defSave = tempData[firstIdx].save;
                          tempVar.grocBudg[firstIdx] = reduceBudget(tempVar.grocBudg[firstIdx], grocExtras, newExpenseSplit.split.groc);
                          tempVar.entBudg[firstIdx] = reduceBudget(tempVar.entBudg[firstIdx], entExtras, newExpenseSplit.split.ent);
                        }

                        const fixedWithNew = [...tempFixed, newExpenseSplit.expense];
                        console.debug('Added fixed expense', {
                          expense: newExpenseSplit.expense,
                          monthIdx: firstIdx,
                          availableAfterAdd,
                          postBudgets,
                          balanceGap,
                          fixedCountBefore: fixed.length,
                          fixedCountAfter: fixedWithNew.length
                        });
                        setData(tempData);
                        setVarExp(tempVar);
                        setFixed(fixedWithNew);
                        setLastAddedExpenseId(newExpenseSplit.expense.id);
                        recomputeBudgetIssues({ dataOverride: tempData, varOverride: tempVar, fixedOverride: fixedWithNew });
                        setLastAdjustments(prev => ({
                          ...prev,
                          newExpense: {
                            expenseId: newExpenseSplit.expense.id,
                            fixedBefore: tempFixed,
                            dataSnapshots,
                            varSnapshots
                          }
                        }));
                        setNewExpenseSplit(null);
                        setNewExpenseSplitError('');
                        setHasChanges(true);
                      }}
                      className="w-full bg-red-600 text-white p-3 rounded-xl hover:bg-red-700 active:bg-red-800 shadow-md transition-all"
                    >
                      Confirm & Add Expense
                    </button>
                    <button
                      onClick={() => {
                        setNewExpenseSplit(null);
                        setNewExpenseSplitError('');
                      }}
                      className="mt-2 w-full bg-muted text-foreground p-2 rounded-xl hover:bg-muted"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </div>
              </div>
            );
          })()}

          {extraSplitActive && data[sel].extraInc > 0 && (
            <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4" role="dialog" aria-modal="true">
            <div className="bg-card rounded-xl p-6 w-full max-w-lg shadow-2xl max-h-[90vh] overflow-y-auto">
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle className="w-5 h-5 text-purple-700 dark:text-purple-400" />
                <h3 className="font-bold text-purple-900 dark:text-purple-300">Split Extra Income: {data[sel].extraInc.toFixed(0)} SEK</h3>
              </div>
              <p className="text-sm text-purple-800 dark:text-purple-300 mb-3">Allocate your extra income across categories. Total must equal {data[sel].extraInc.toFixed(0)} SEK.</p>
              
              {extraSplitError && (
                <div className="mb-3 p-3 bg-red-50 dark:bg-red-500/15 border border-red-300 dark:border-red-400 rounded-lg text-red-800 dark:text-red-300 text-sm flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  {extraSplitError}
                </div>
              )}
              
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Groceries</label>
                  <input 
                    type="number" 
                    min="0" 
                    max={data[sel].extraInc}
                    placeholder="0" 
                    value={extraAdj.groc || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      if(v > data[sel].extraInc) return;
                      setExtraAdj({
                        groc: v,
                        ent: Math.max(0, data[sel].extraInc - v - extraAdj.save),
                        save: extraAdj.save
                      });
                      setExtraSplitError('');
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-purple-500 focus:ring-2 focus:ring-purple-200 transition-all"
                  />
                </div>
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Entertainment</label>
                  <input 
                    type="number" 
                    min="0" 
                    max={data[sel].extraInc}
                    placeholder="0" 
                    value={extraAdj.ent || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      if(v > data[sel].extraInc) return;
                      setExtraAdj({
                        ent: v,
                        groc: Math.max(0, data[sel].extraInc - v - extraAdj.save),
                        save: extraAdj.save
                      });
                      setExtraSplitError('');
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-purple-500 focus:ring-2 focus:ring-purple-200 transition-all"
                  />
                </div>
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Savings</label>
                  <input 
                    type="number" 
                    min="0" 
                    max={data[sel].extraInc}
                    placeholder="0" 
                    value={extraAdj.save || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      if(v > data[sel].extraInc) return;
                      setExtraAdj({
                        save: v,
                        groc: extraAdj.groc,
                        ent: Math.max(0, data[sel].extraInc - v - extraAdj.groc)
                      });
                      setExtraSplitError('');
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-purple-500 focus:ring-2 focus:ring-purple-200 transition-all"
                  />
                </div>
                <div className="col-span-full">
                  <div className="text-sm text-muted-foreground mb-2">
                    Allocated: {(extraAdj.groc + extraAdj.ent + extraAdj.save).toFixed(0)} / {data[sel].extraInc.toFixed(0)} SEK
                  </div>
                  <button
                    onClick={() => {
                      const total = extraAdj.groc + extraAdj.ent + extraAdj.save;
                      if(Math.abs(total - data[sel].extraInc) > 0.01) {
                        setExtraSplitError(`Total must equal ${data[sel].extraInc.toFixed(0)} SEK. Current total: ${total.toFixed(0)} SEK`);
                        return;
                      }
                      const dataClone = data.map(d => ({ ...d }));
                      const prevGrocExtra = dataClone[sel].grocExtra ?? 0;
                      const prevEntExtra = dataClone[sel].entExtra ?? 0;
                      const prevSaveExtra = dataClone[sel].saveExtra ?? 0;
                      const prevExtraInc = dataClone[sel].extraInc;
                      const prevInc = dataClone[sel].inc;

                      const newGrocExtra = prevGrocExtra + extraAdj.groc;
                      const newEntExtra = prevEntExtra + extraAdj.ent;
                      const newSaveExtra = prevSaveExtra + extraAdj.save;
                      const newInc = prevInc + (prevExtraInc || 0);
                      const grocTotal = varExp.grocBudg[sel] + (dataClone[sel].grocBonus || 0) + newGrocExtra;
                      const entTotal = varExp.entBudg[sel] + (dataClone[sel].entBonus || 0) + newEntExtra;
                      const saveTotal = (dataClone[sel].save || 0) + (dataClone[sel].saveBonus || 0) + newSaveExtra;
                      dataClone[sel] = {
                        ...dataClone[sel],
                        grocExtra: newGrocExtra,
                        entExtra: newEntExtra,
                        saveExtra: newSaveExtra,
                        inc: newInc,
                        extraInc: 0
                      };
                      const balanceCheck = validateBudgetBalance(sel, saveTotal, grocTotal, entTotal, { dataOverride: dataClone, fixedOverride: fixed });
                      if (!balanceCheck.valid) {
                        setExtraSplitError(balanceCheck.message);
                        return;
                      }

                      if (!dataClone[sel].baseSalary) {
                        dataClone[sel].baseSalary = prevInc;
                      }
                      // Always update baseSalary when inc changes to keep them in sync
                      dataClone[sel].baseSalary = newInc;
                      setData(dataClone);
                      // record the allocation in transactions.extra for history
                      const now = new Date().toISOString();
                      const tcopy = { groc: transactions.groc.map(a=>a.slice()), ent: transactions.ent.map(a=>a.slice()), extra: transactions.extra.map(a=>a.slice()) } as { groc: Tx[][]; ent: Tx[][]; extra: ExtraAlloc[][] };
                      tcopy.extra[sel].push({ groc: extraAdj.groc, ent: extraAdj.ent, save: extraAdj.save, ts: now });
                      setTransactions(tcopy);
                      // store undo info (index of pushed entry)
                      const txIdx = tcopy.extra[sel].length - 1;
                      const lastPrev = { grocExtra: prevGrocExtra, entExtra: prevEntExtra, saveExtra: prevSaveExtra, extraInc: prevExtraInc, inc: prevInc };
                      setLastExtraApply({ sel, prev: lastPrev, idx: txIdx });
                      setLastAdjustments(prev => ({ ...prev, extra: { sel, prev: lastPrev, txIdx } }));
                      setExtraAdj({ groc: 0, ent: 0, save: 0 });
                      setExtraSplitActive(false);
                      setExtraSplitError('');
                      setHasChanges(true);
                    }}
                    className="w-full bg-purple-600 text-white p-3 rounded-xl hover:bg-purple-700 active:bg-purple-800 shadow-md transition-all"
                  >
                    Apply Extra Income Split
                  </button>
                  {lastExtraApply && lastExtraApply.sel === sel && (
                    <button onClick={() => {
                      askConfirm('Undo the last extra income split? This will restore the extra income and remove the allocated amounts.', () => {
                        // undo: restore data and remove the last recorded extra allocation
                        const n = [...data];
                        const tcopy = { groc: transactions.groc.map(a=>a.slice()), ent: transactions.ent.map(a=>a.slice()), extra: transactions.extra.map(a=>a.slice()) } as { groc: Tx[][]; ent: Tx[][]; extra: ExtraAlloc[][] };
                        const la = lastExtraApply;
                        if (tcopy.extra[la.sel] && tcopy.extra[la.sel][la.idx]) {
                          tcopy.extra[la.sel].splice(la.idx, 1);
                        }
                        n[la.sel].grocExtra = la.prev.grocExtra;
                        n[la.sel].entExtra = la.prev.entExtra;
                        n[la.sel].saveExtra = la.prev.saveExtra;
                        n[la.sel].extraInc = la.prev.extraInc;
                        n[la.sel].inc = la.prev.inc;
                        setData(n);
                        setTransactions(tcopy);
                        setLastExtraApply(null);
                        setHasChanges(true);
                      }, { title: 'Undo extra income split?' });
                    }} className="mt-2 w-full bg-muted text-foreground p-2 rounded-xl hover:bg-muted">Undo Last Extra Split</button>
                  )}
                  <button
                    onClick={() => {
                      // Revert the "Extra Income" field itself (not just close the popup) -
                      // otherwise the box still shows the unresolved value the user typed.
                      const n = [...data];
                      n[sel].extraInc = extraIncBeforeEdit;
                      setData(n);
                      setExtraSplitActive(false);
                    }}
                    className="mt-2 w-full bg-muted-foreground/40 text-white p-2 rounded-xl hover:bg-muted-foreground/50 active:bg-muted-foreground/60 shadow-md transition-all"
                  >
                    Cancel
                  </button>
                </div>
              </div>
              </div>
            </div>
          )}

          {cur.extra > 0 && savingEdited && (
            <div className="mt-4 p-4 bg-primary/10 border-2 border-primary/40 rounded-xl shadow-md">
              <h3 className="font-bold mb-3 text-primary">Split Freed Amount: {cur.extra.toFixed(0)} SEK</h3>
              <p className="text-sm text-primary mb-3">You reduced savings. Allocate the freed amount across categories.</p>
              
              {Math.abs((adj.groc + adj.ent + adj.save) - cur.extra) > 0.01 && (
                <div className="mb-3 p-3 bg-red-50 dark:bg-red-500/15 border border-red-300 dark:border-red-400 rounded-lg text-red-800 dark:text-red-300 text-sm flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  Total allocation must equal {cur.extra.toFixed(0)} SEK. Current: {(adj.groc + adj.ent + adj.save).toFixed(0)} SEK
                </div>
              )}
              
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Groceries</label>
                  <input 
                    type="number" 
                    min="0"
                    max={cur.extra}
                    placeholder="0" 
                    value={adj.groc || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      if(v > cur.extra) return;
                      setAdj({ groc: v, ent: adj.ent, save: Math.max(0, cur.extra - v - adj.ent) });
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                  />
                </div>
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Entertainment</label>
                  <input 
                    type="number" 
                    min="0"
                    max={cur.extra}
                    placeholder="0" 
                    value={adj.ent || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      if(v > cur.extra) return;
                      setAdj({ groc: adj.groc, ent: v, save: Math.max(0, cur.extra - adj.groc - v) });
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                  />
                </div>
                <div>
                  <label className="block text-sm mb-2 font-medium text-foreground/90">Savings</label>
                  <input 
                    type="number" 
                    min="0"
                    max={cur.extra}
                    placeholder="0" 
                    value={adj.save || ''} 
                    onChange={(e) => {
                      const v = sanitizeNumberInput(e.target.value);
                      if(v > cur.extra) return;
                      setAdj({ groc: adj.groc, ent: Math.max(0, cur.extra - adj.groc - v), save: v });
                    }} 
                    className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                  />
                </div>
              </div>
              <div className="mt-3 text-sm flex justify-between">
                <span className="text-muted-foreground">Allocated: {(adj.groc + adj.ent + adj.save).toFixed(0)} / {cur.extra.toFixed(0)} SEK</span>
                <span className={Math.abs((adj.groc + adj.ent + adj.save) - cur.extra) > 0.01 ? 'text-red-600 font-semibold' : 'text-green-600 font-semibold'}>
                  {Math.abs((adj.groc + adj.ent + adj.save) - cur.extra) > 0.01 ? 'Unbalanced' : '✓ Balanced'}
                </span>
              </div>
              <button 
                onClick={() => {
                  const total = adj.groc + adj.ent + adj.save;
                  if(Math.abs(total - cur.extra) > 0.01) {
                    alert(`Total must equal ${cur.extra.toFixed(0)} SEK. Current total: ${total.toFixed(0)} SEK`);
                    return;
                  }
                  const n = [...data];
                  n[sel].grocBonus = adj.groc;
                  n[sel].entBonus = adj.ent;
                  n[sel].saveBonus = adj.save;
                  setData(n);
                  setAdj({ groc: 0, ent: 0, save: 0 });
                  setSavingEdited(false);
                  setApplyFuture(false);
                  setHasChanges(true);
                }} 
                disabled={Math.abs((adj.groc + adj.ent + adj.save) - cur.extra) > 0.01}
                className="w-full mt-3 bg-primary text-white p-3 rounded-xl hover:bg-primary/90 active:bg-primary/80 shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Apply Split
              </button>
            </div>
          )}

            {/* Budgets: Groceries, Entertainment and Savings consolidated in one place */}
            <BudgetSection
              fields={budgetFields}
              onFocus={handleBudgetFocus}
              onChange={handleBudgetChange}
              onBlur={handleBudgetBlur}
              onToggleEditSpent={handleToggleEditSpent}
              onSpentChange={handleSpentChange}
              onAddTransaction={handleAddTransaction}
              onTransactionInputChange={handleTransactionInputChange}
              onOpenHistory={handleOpenHistory}
              savingsField={savingsField}
              onSavingsFocus={() => handleMonthlyFocus('save')}
              onSavingsChange={(value) => handleMonthlyChange('save', value)}
              onSavingsBlur={(value) => handleMonthlyBlur('save', value)}
              onOpenSetBudgets={() => setSetBudgetsOpen(true)}
              onTogglePrevious={() => setEditPrev(!editPrev)}
              onPreviousFocus={() => handleMonthlyFocus('prev')}
              onPreviousChange={(value) => handleMonthlyChange('prev', value)}
              onPreviousBlur={(value) => handleMonthlyBlur('prev', value)}
              viewMode={budgetsViewMode}
              onViewModeChange={setBudgetsViewMode}
            />
            {(data[sel].salarySavingsDraw ?? 0) > 0 && (
              <p className="text-sm text-muted-foreground">
                {(data[sel].salarySavingsDraw ?? 0).toFixed(0)} SEK from previous savings funds this month&apos;s budget.
              </p>
            )}

            <SetBudgetsModal
              open={setBudgetsOpen}
              sel={sel}
              months={months}
              data={data}
              varExp={varExp}
              fixed={fixed}
              includePreviousSavingsFrom={savingsStartIndex}
              current={currentBudgetTotals}
              onApply={handleApplySetBudgets}
              onCancel={() => setSetBudgetsOpen(false)}
            />

            {/* Tools & Insights: moved into this (left) column, stacked below Budgets, so it
                fills the space that used to sit empty next to a long Fixed Expenses list -
                Fixed Expenses stays predictably in the right column always. */}
            <UtilityCardsRow
              totalSavings={cur.totSave}
              previousSavings={cur.prev}
              currentSavings={cur.actSave}
              withdrawAmount={withdrawAmount}
              onWithdrawAmountChange={setWithdrawAmount}
              onWithdraw={(amount, prevSavings, curSavings, onSuccess) => {
                const n = [...data];
                if (amount <= prevSavings) {
                  n[sel].prev = prevSavings - amount + (n[sel].salarySavingsDraw ?? 0);
                  n[sel].prevManual = true;
                } else {
                  const fromPrev = prevSavings;
                  const fromCurrent = amount - fromPrev;
                  n[sel].prev = n[sel].salarySavingsDraw ?? 0;
                  n[sel].prevManual = true;
                  n[sel].save = Math.max(0, curSavings - fromCurrent) - (n[sel].saveBonus ?? 0) - (n[sel].saveExtra ?? 0);
                }
                setData(n);
                setHasChanges(true);
                onSuccess(n[sel].prev, n[sel].save);
              }}
              emergencyBufferMonths={emergencyBufferMonths}
              monthlyExpenseBaseline={monthlyExpenseBaseline}
              entSavingsPercent={entSavingsPercent}
              onEntSavingsPercentChange={setEntSavingsPercent}
              whatIfSalaryDelta={whatIfSalaryDelta}
              onWhatIfSalaryDeltaChange={(value) => setWhatIfSalaryDelta(value)}
              whatIfGrocCut={whatIfGrocCut}
              onWhatIfGrocCutChange={(checked) => setWhatIfGrocCut(checked)}
              whatIfProjection={whatIfProjection ?? { adjSalary: 0, grocAdj: 0, projectedNet: 0, delta: 0 }}
            />
          </div>

          {/* Right column: Fixed Expenses only */}
          <div className="w-full lg:w-[480px]">

            <div className="bg-card rounded-2xl border border-border shadow-sm p-4 sm:p-5">
              <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-3 gap-3">
                <div className="flex items-center gap-2">
                  <span className="h-2 w-10 rounded-full bg-amber-500" aria-hidden />
                  <h3 className="text-sm sm:text-base font-semibold tracking-tight text-foreground">Fixed Expenses</h3>
                </div>
                <button onClick={()=>{
                  setShowAdd(!showAdd);
                  if (!showAdd) setNewExp(prev => ({ ...prev, start: currentIndex }));
                }} className="w-full sm:w-auto bg-amber-600 text-white px-3 py-2 rounded-lg hover:bg-amber-700 active:bg-amber-800 flex items-center justify-center gap-2 shadow-sm transition-all text-sm font-semibold">
                  <Plus size={16}/>Add Expense
                </button>
              </div>
              <p className="text-xs text-muted-foreground mb-3">Toggle payment status to reflect in your balance.</p>

          {showAdd&&(
            <div className="mb-4 p-3 sm:p-4 bg-muted/50 rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 sm:gap-4 border border-border">
              <input 
                type="text" 
                placeholder="Expense Name" 
                value={newExp.name} 
                onChange={(e)=>setNewExp({...newExp,name:e.target.value})} 
                className="h-9 px-3 text-sm placeholder:text-xs placeholder:text-muted-foreground border border-border rounded-lg focus:border-amber-600 focus:ring-2 focus:ring-amber-100 transition-all"
              />
              <input 
                type="number" 
                min="0"
                max="1000000"
                placeholder="Amount" 
                value={newExp.amt || ''} 
                onChange={(e)=>{
                  const val = sanitizeNumberInput(e.target.value);
                  setNewExp({...newExp,amt:val});
                }} 
                className="h-9 px-3 text-sm placeholder:text-xs placeholder:text-muted-foreground border border-border rounded-lg focus:border-amber-600 focus:ring-2 focus:ring-amber-100 transition-all"
              />
              <select value={newExp.type} onChange={(e)=>setNewExp({...newExp,type:e.target.value, duration: e.target.value==='once' ? '' : newExp.duration})} className="h-9 px-3 text-sm border border-border rounded-lg focus:border-amber-600 focus:ring-2 focus:ring-amber-100 transition-all text-foreground">
                <option value="once">Once</option>
                <option value="monthly">Monthly</option>
                <option value="2">Every 2 months</option>
                <option value="3">Every 3 months</option>
              </select>
              <select value={newExp.start} onChange={(e)=>setNewExp({...newExp,start:parseInt(e.target.value, 10)})} className="h-9 px-3 text-sm border border-border rounded-lg focus:border-amber-600 focus:ring-2 focus:ring-amber-100 transition-all text-foreground">
                {months.slice(currentIndex).map((m,i)=>{
                  const monthIndex = currentIndex + i;
                  return <option key={monthIndex} value={monthIndex}>{m.name}</option>;
                })}
              </select>
              {newExp.type!=='once' && (
                <input
                  type="number"
                  min="1"
                  max="60"
                  placeholder="Repeat for how many months? (blank = no end)"
                  value={newExp.duration}
                  onChange={(e)=>{
                    const val = sanitizeNumberInput(e.target.value);
                    setNewExp({...newExp, duration: val ? String(val) : ''});
                  }}
                  className="h-9 px-3 text-sm placeholder:text-xs placeholder:text-muted-foreground border border-border rounded-lg focus:border-amber-600 focus:ring-2 focus:ring-amber-100 transition-all text-foreground"
                />
              )}
              <button 
                onClick={()=>{
                  const trimmedName = newExp.name.trim();
                  if(!trimmedName) {
                    alert('Please enter an expense name');
                    return;
                  }
                  if(newExp.amt <= 0) {
                    alert('Please enter an amount greater than 0');
                    return;
                  }
                  const proceedAddExpense = () => {
                    const durationNum = parseInt(newExp.duration, 10);
                    const duration = Number.isNaN(durationNum) ? undefined : durationNum;
                    const amts = computeFixedExpenseAmts({
                      start: newExp.start,
                      type: newExp.type,
                      amt: newExp.amt,
                      duration,
                      totalMonths: data.length
                    });
                    const recurrence = createExpenseRecurrence({
                      startDate: months[newExp.start].date,
                      type: newExp.type,
                      amt: newExp.amt,
                      duration,
                    });
                    // Trigger split modal for affected months
                    setNewExpenseSplit({
                      expense: {id:Date.now(),name:trimmedName,amts,spent:Array(data.length).fill(false),recurrence},
                      split: { save: 0, groc: 0, ent: 0 },
                      applyToAll: false
                    });
                    setNewExpenseSplitError('');
                    setNewExp({name:'',amt:0,type:'monthly',start:currentIndex,duration:''});
                    setShowAdd(false);
                  };
                  // Check for duplicate names only for the same month start
                  const startIdx = newExp.start ?? sel;
                  const existsActive = fixed.some(f => f.name.toLowerCase() === trimmedName.toLowerCase() && ((f.amts[startIdx] || 0) > 0));
                  if (existsActive) {
                    askConfirm(`An expense named "${trimmedName}" already exists. Add anyway?`, proceedAddExpense, { title: 'Duplicate expense name' });
                    return;
                  }
                  proceedAddExpense();
                }} 
                className="h-9 px-4 bg-amber-600 text-white rounded-lg hover:bg-amber-700 active:bg-amber-800 shadow-sm transition-all text-sm font-semibold"
              >
                Add
              </button>
            </div>
          )}

          <div className="space-y-2.5 sm:space-y-3">
            {previewFixed.map((e) => {
              if (e.amts[sel] <= 0) return null;
              const originalIndex = fixed.findIndex(f => f.id === e.id);
              const draftKey = `${e.id}-${sel}`;
              const draftValue = editingExpenseDraft[draftKey];
              const isPaid = e.spent[sel];
              const monthLocked = isMonthLocked;
              return (
                <div key={e.id} className="flex flex-col lg:flex-row items-start lg:items-center gap-3 p-3 sm:p-4 bg-muted/50 rounded-xl border border-border shadow-sm hover:shadow-md transition-all">
                  <div className="w-full lg:w-40 lg:shrink-0 min-w-0">
                    {/* justify-between pins the paid/unpaid badge to the same fixed x-position
                        (right edge of this fixed-width name column) on every row, instead of it
                        sitting immediately after the name text (which varies with name length). */}
                    <div className="flex flex-nowrap items-center justify-between gap-2 mb-1">
                      <span className="font-semibold text-foreground text-sm truncate min-w-0" title={e.name}>{e.name}</span>
                      <button
                        type="button"
                        onClick={() => {
                          if (monthLocked) {
                            alert('Cannot mark future expenses as paid.');
                            return;
                          }
                          const n = [...fixed];
                          n[originalIndex].spent[sel] = !n[originalIndex].spent[sel];
                          setFixed(n);
                          setHasChanges(true);
                        }}
                        className={`p-1 rounded-lg transition-all shrink-0 ${isPaid ? 'text-emerald-700 bg-emerald-50' : 'text-amber-700 bg-amber-500/10'} ${monthLocked ? 'opacity-50 cursor-not-allowed' : 'hover:opacity-80'}`}
                        title={isPaid ? 'Mark unpaid' : 'Mark paid'}
                        aria-label={isPaid ? 'Mark unpaid' : 'Mark paid'}
                      >
                        {isPaid ? <Check className="w-4 h-4" /> : <Clock className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 w-full sm:w-auto mt-2 sm:mt-0">
                    <input 
                      type="number" 
                      min="0"
                      max="1000000"
                      placeholder="0" 
                      value={draftValue !== undefined ? draftValue : (e.amts[sel] === 0 ? '' : e.amts[sel])} 
                      onFocus={() => {
                        // Store original amount when user starts editing
                        setEditingExpenseOriginal({ idx: originalIndex, monthIdx: sel, originalAmt: e.amts[sel] });
                        // Clear any stale pending changes for this expense so typing isn't overwritten by pending overlay
                        setPendingChanges(prev => prev.filter(c => !(c.idx === originalIndex && (c.type === 'amount' || c.type === 'delete'))));
                        setEditingExpenseDraft(prev => ({ ...prev, [draftKey]: (e.amts[sel] === 0 ? '' : String(e.amts[sel])) }));
                      }}
                      onBlur={(ev) => {
                        const newAmt = sanitizeNumberInput(ev.target.value);
                        const oldAmt = editingExpenseOriginal?.originalAmt ?? e.amts[sel];
                        
                        if (newAmt !== oldAmt && editingExpenseOriginal) {
                          // Show split modal for both increases and decreases
                          setPendingChanges(prev => prev.filter(c => !(c.idx === originalIndex && c.type === 'amount')));
                          setChangeModal(prev => prev ? { ...prev, idx: originalIndex, newAmt, oldAmt, scope: 'month', split: { save: 0, groc: 0, ent: 0 } } : { idx: originalIndex, monthIdx: sel, newAmt, oldAmt, scope: 'month', split: { save: 0, groc: 0, ent: 0 } });
                        } else if (newAmt === oldAmt && editingExpenseOriginal) {
                          // Reverted to original amount: remove pending changes for this expense
                          setPendingChanges(prev => prev.filter(c => !(c.idx === originalIndex && c.type === 'amount')));
                        }
                        setEditingExpenseOriginal(null);
                        setEditingExpenseDraft(prev => {
                          const next = { ...prev };
                          delete next[draftKey];
                          return next;
                        });
                      }} 
                      onChange={(ev) => {
                        const raw = ev.target.value;
                        setEditingExpenseDraft(prev => ({ ...prev, [draftKey]: raw }));
                      }} 
                      disabled={isPaid} 
                      className="w-24 h-8 px-2 text-sm border border-border rounded-lg disabled:bg-muted focus:border-amber-600 focus:ring-2 focus:ring-amber-100 transition-all"
                    />
                    <span className="text-xs text-muted-foreground">SEK</span>
                    <button 
                      onClick={() => {
                        setPendingChanges(prev => prev.filter(c => !(c.idx === originalIndex && c.type === 'delete')));
                        setDeleteModal(prev => prev ? { ...prev, idx: originalIndex, amt: e.amts[sel], scope: 'month', split: { save: 0, groc: 0, ent: 0 } } : { idx: originalIndex, monthIdx: sel, amt: e.amts[sel], scope: 'month', split: { save: 0, groc: 0, ent: 0 } });
                      }}
                      className="text-red-600 p-1 rounded-lg hover:bg-red-500/10 active:bg-red-500/15 transition-all"
                    >
                      <Trash2 size={18} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
            </div>
          </div>
        </div>

        <AdditionalFeaturesSection
          overspendWarning={cur.overspendWarning ?? null}
          criticalOverspend={cur.criticalOverspend ?? false}
          hasRollover={cur.hasRollover ?? false}
          showRollover={showRollover}
          rolloverAmount={(cur.prevGrocRem ?? 0) + (cur.prevEntRem ?? 0)}
          rolloverDaysRemaining={cur.rolloverDaysRemaining ?? null}
          autoRollover={autoRollover}
          onShowRolloverClick={() => setShowRollover(true)}
          onConfirmRollover={() => {
            const n = [...data];
            n[sel].save += (cur.prevGrocRem ?? 0) + (cur.prevEntRem ?? 0);
            n[sel].rolloverProcessed = true;
            setData(n);
            setShowRollover(false);
            setHasChanges(true);
          }}
          onCancelRollover={() => setShowRollover(false)}
        />

        <CompensationModal
          isOpen={compModalState.open}
          overspendAmount={compModalState.overspend}
          category={compModalState.type}
          availableOptions={compModalState.options}
          onSelect={applyCompensationSelection}
          onCancel={handleCompensationCancel}
        />

        <TransactionModal
          isOpen={transModal.open}
          type={transModal.type as TransactionType}
          monthName={months[sel].name}
          transactions={transModal.type === 'extra' ? [] : transactions[transModal.type][sel] || []}
          extraAllocations={transactions.extra[sel] || []}
          editingIndex={transEdit.idx}
          editingValue={transEdit.value}
          onClose={() => setTransModal({ open: false, type: transModal.type })}
          onEdit={(index, value) => setTransEdit({ idx: index, value })}
          onSaveEdit={() => {
            if (transModal.type !== 'extra') {
              handleSaveTransactionEdit(transModal.type as 'groc' | 'ent', sel, transEdit.idx!);
            }
          }}
          onCancelEdit={() => setTransEdit({ idx: null, value: '' })}
          onDelete={(index) => {
            if (transModal.type !== 'extra') {
              handleDeleteTransaction(transModal.type as 'groc' | 'ent', sel, index);
            }
          }}
          onDeleteExtra={(index) => {
            const tcopy = { 
              groc: transactions.groc.map(a => a.slice()), 
              ent: transactions.ent.map(a => a.slice()), 
              extra: transactions.extra.map(a => a.slice()) 
            } as { groc: Tx[][]; ent: Tx[][]; extra: ExtraAlloc[][] };
            const removed = tcopy.extra[sel].splice(index, 1)[0];
            setTransactions(tcopy);
            const n = [...data];
            n[sel].grocExtra = Math.max(0, (n[sel].grocExtra || 0) - (removed?.groc || 0));
            n[sel].entExtra = Math.max(0, (n[sel].entExtra || 0) - (removed?.ent || 0));
            n[sel].saveExtra = Math.max(0, (n[sel].saveExtra || 0) - (removed?.save || 0));
            const totalRemoved = (removed?.groc || 0) + (removed?.ent || 0) + (removed?.save || 0);
            n[sel].inc = Math.max(0, n[sel].inc - totalRemoved);
            // Also revert baseSalary to keep it in sync with inc
            n[sel].baseSalary = Math.max(0, (n[sel].baseSalary || n[sel].inc) - totalRemoved);
            setData(n);
            setHasChanges(true);
          }}
          onEditValueChange={(value) => setTransEdit({ ...transEdit, value })}
        />

        {(deleteModal||changeModal)&&(
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
            <div className="bg-card rounded-xl p-6 w-full max-w-md shadow-2xl max-h-[90vh] overflow-y-auto">
              <h3 className="text-2xl font-bold mb-4 text-foreground">{deleteModal?'Delete Expense':'Change Amount'}</h3>
              <div className="mb-4">
                <label className="block text-sm font-medium mb-2 text-foreground/90">Scope</label>
                <select 
                  value={(deleteModal ?? changeModal)?.scope ?? 'month'} 
                  onChange={(e)=>{
                    const val = e.target.value as Change['scope'];
                    if(deleteModal) setDeleteModal(prev => prev ? { ...prev, scope: val } : prev);
                    else setChangeModal(prev => prev ? { ...prev, scope: val } : prev);
                  }} 
                  className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                >
                  <option value="month">This month only</option>
                  <option value="future">This and future months</option>
                  {deleteModal&&<option value="forever">Delete completely</option>}
                </select>
              </div>
              
              <h4 className="font-semibold mb-2 text-foreground">
                {deleteModal 
                  ? 'Split freed amount' 
                  : (changeModal && (changeModal.newAmt ?? 0) < (changeModal.oldAmt ?? 0)) 
                    ? 'Split freed amount' 
                    : 'Allocate additional cost from'}
              </h4>
              <p className="text-sm text-muted-foreground mb-3">
                Total to {deleteModal || (changeModal && (changeModal.newAmt ?? 0) < (changeModal.oldAmt ?? 0)) ? 'split' : 'allocate'}: {Math.abs(deleteModal ? (deleteModal.amt ?? 0) : (((changeModal?.oldAmt ?? 0) - (changeModal?.newAmt ?? 0)))).toFixed(0)} SEK
              </p>
              
              {splitError && (
                <div className="mb-3 p-3 bg-red-50 dark:bg-red-500/15 border border-red-300 dark:border-red-400 rounded-lg text-red-800 dark:text-red-300 text-sm flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4" />
                  {splitError}
                </div>
              )}
              
              <div className="space-y-3 mb-4">
                {(['save','groc','ent'] as (keyof Split)[]).map(k=>(
                  <div key={k}>
                    <label className="block text-sm mb-2 font-medium text-foreground/90">
                      {k==='save'?'Savings':k==='groc'?'Groceries':'Entertainment'}
                    </label>
                    <input 
                      type="number" 
                      min="0"
                      max={Math.abs(deleteModal ? (deleteModal.amt ?? 0) : (((changeModal?.oldAmt ?? 0) - (changeModal?.newAmt ?? 0))))}
                      placeholder="0" 
                      value={(deleteModal ?? changeModal)?.split[k] ?? ''} 
                      onChange={(e) => {
                        const v = sanitizeNumberInput(e.target.value);
                        const total = Math.abs(deleteModal ? (deleteModal.amt ?? 0) : (((changeModal?.oldAmt ?? 0) - (changeModal?.newAmt ?? 0))));
                        const s = (deleteModal ?? changeModal)?.split ?? { save:0, groc:0, ent:0 };

                        if (k === 'save') {
                          const remaining = (total ?? 0) - v;
                          if (deleteModal) {
                            setDeleteModal(prev => prev ? { ...prev, split: { save: v, groc: 0, ent: remaining } } : prev);
                          } else {
                            setChangeModal(prev => prev ? { ...prev, split: { save: v, groc: 0, ent: remaining } } : prev);
                          }
                        } else if (k === 'groc') {
                          const remaining = (total ?? 0) - s.save - v;
                          if (deleteModal) {
                            setDeleteModal(prev => prev ? { ...prev, split: { ...s, groc: v, ent: Math.max(0, remaining) } } : prev);
                          } else {
                            setChangeModal(prev => prev ? { ...prev, split: { ...s, groc: v, ent: Math.max(0, remaining) } } : prev);
                          }
                        } else if (k === 'ent') {
                          const remaining = (total ?? 0) - s.save - v;
                          if (deleteModal) {
                            setDeleteModal(prev => prev ? { ...prev, split: { ...s, groc: Math.max(0, remaining), ent: v } } : prev);
                          } else {
                            setChangeModal(prev => prev ? { ...prev, split: { ...s, groc: Math.max(0, remaining), ent: v } } : prev);
                          }
                        }
                        setSplitError('');
                      }} 
                      className="w-full p-3 border-2 border-border rounded-xl focus:border-primary focus:ring-2 focus:ring-primary/30 transition-all"
                    />
                  </div>
                ))}
              </div>
              
              <div className="text-sm text-muted-foreground mb-4">
                Allocated: {(((deleteModal ?? changeModal)?.split.save ?? 0) + ((deleteModal ?? changeModal)?.split.groc ?? 0) + ((deleteModal ?? changeModal)?.split.ent ?? 0)).toFixed(0)} / {Math.abs(deleteModal ? (deleteModal.amt ?? 0) : (((changeModal?.oldAmt ?? 0) - (changeModal?.newAmt ?? 0)))).toFixed(0)} SEK
              </div>
              
              <div className="flex flex-col sm:flex-row gap-2">
                <button 
                  onClick={()=>{
                    const modal = deleteModal ?? changeModal;
                    if (!modal) return;
                    const totalNum = Math.abs(deleteModal ? (deleteModal.amt ?? 0) : (((changeModal?.oldAmt ?? 0) - (changeModal?.newAmt ?? 0))));

                    if (deleteModal && lastAdjustments.newExpense && fixed[deleteModal.idx]?.id === lastAdjustments.newExpense.expenseId && deleteModal.scope === 'forever') {
                      if (!hasChanges) {
                        setUndoPrompt({ kind: 'newExpense', payload: lastAdjustments.newExpense });
                        setDeleteModal(null);
                        setChangeModal(null);
                        setSplitError('');
                      } else {
                        const revertedData = [...data].map(d => ({ ...d }));
                        const revertedVar = {
                          ...varExp,
                          grocBudg: [...varExp.grocBudg],
                          entBudg: [...varExp.entBudg]
                        };
                        lastAdjustments.newExpense.dataSnapshots.forEach(snap => {
                          revertedData[snap.idx] = { ...snap.data };
                        });
                        lastAdjustments.newExpense.varSnapshots.forEach(snap => {
                          revertedVar.grocBudg[snap.idx] = snap.grocBudg;
                          revertedVar.entBudg[snap.idx] = snap.entBudg;
                        });
                        const revertedFixed = lastAdjustments.newExpense.fixedBefore.map(f => ({ ...f, amts: [...f.amts], spent: [...f.spent] }));
                        setData(revertedData);
                        setVarExp(revertedVar);
                        setFixed(revertedFixed);
                        setLastAdjustments(prev => ({ ...prev, newExpense: undefined }));
                        setDeleteModal(null);
                        setChangeModal(null);
                        setSplitError('');
                        setHasChanges(true);
                      }
                      return;
                    }

                    if(!validateSplit(modal.split, totalNum)) {
                      setSplitError(`Total must equal ${Math.abs(totalNum).toFixed(0)} SEK. Current total: ${((modal.split.save + modal.split.groc + modal.split.ent)).toFixed(0)} SEK`);
                      return;
                    }

                    // If expense increased (changeModal && newAmt > oldAmt), negate the splits
                    const isIncrease = changeModal && (changeModal.newAmt ?? 0) > (changeModal.oldAmt ?? 0);
                    const finalSplit = isIncrease
                      ? { save: -modal.split.save, groc: -modal.split.groc, ent: -modal.split.ent }
                      : modal.split;

                    const newChange = { ...modal, split: finalSplit, type: deleteModal ? 'delete' : 'amount', monthIdx: sel } as Change;
                    const simulated = applySaveChanges({ fixed, data, pendingChanges: [...pendingChanges, newChange], applySavingsForward, planStartDate, windowStartOffset });
                    for (let i = 0; i < simulated.data.length; i++) {
                      const grocTotal = (varExp.grocBudg[i] || 0) + (simulated.data[i].grocBonus || 0) + (simulated.data[i].grocExtra || 0);
                      const entTotal = (varExp.entBudg[i] || 0) + (simulated.data[i].entBonus || 0) + (simulated.data[i].entExtra || 0);
                      const saveTotal = i >= savingsStartIndex
                        ? computePlannedSavings(i, simulated.data, varExp, simulated.fixed, savingsStartIndex)
                        : (simulated.data[i].save || 0) + (simulated.data[i].saveBonus || 0) + (simulated.data[i].saveExtra || 0);
                      const balanceCheck = validateBudgetBalance(i, saveTotal, grocTotal, entTotal, {
                        dataOverride: simulated.data, varOverride: varExp, fixedOverride: simulated.fixed
                      });
                      if (!balanceCheck.valid) {
                        setSplitError(balanceCheck.message);
                        return;
                      }
                    }

                    setPendingChanges(prev => [...prev, newChange]);
                    setDeleteModal(null);
                    setChangeModal(null);
                    setSplitError('');
                    setHasChanges(true);
                  }} 
                  className="flex-1 bg-primary text-white p-3 rounded-xl hover:bg-primary/90 active:bg-primary/80 shadow-md transition-all"
                >
                  Confirm
                </button>
                <button 
                  onClick={()=>{
                    setDeleteModal(null);
                    setChangeModal(null);
                    setSplitError('');
                  }} 
                  className="flex-1 bg-muted-foreground/40 text-white p-3 rounded-xl hover:bg-muted-foreground/50 active:bg-muted-foreground/60 shadow-md transition-all"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        <ConfirmDialog
          open={confirmAction !== null}
          title={confirmAction?.title}
          message={confirmAction?.message ?? ''}
          danger={confirmAction?.danger}
          onConfirm={handleConfirmAction}
          onCancel={handleCancelAction}
        />

        {rollingResetOpen && (
          <div role="dialog" aria-modal="true" aria-labelledby="rolling-reset-title" className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
            <form noValidate onSubmit={event => { event.preventDefault(); void confirmRollingReset(); }} className="w-full max-w-md rounded-xl bg-card p-6 shadow-xl">
              <h2 id="rolling-reset-title" className="text-xl font-semibold">Reset rolling plan</h2>
              <p className="mt-2 text-sm">All saved financial data will be permanently deleted. Choose the salary day for your new plan.</p>
              <label className="mt-4 block text-sm font-semibold">
                New salary day
                <input type="number" min="1" max="31" step="1" value={rollingResetDay}
                  disabled={rollingResetting}
                  onChange={event => { setRollingResetDay(event.target.value); setRollingResetError(''); }}
                  className="mt-1 block w-full rounded-md border border-border bg-background p-2" />
              </label>
              {rollingResetError && <p role="alert" className="mt-3 text-sm text-red-600">{rollingResetError}</p>}
              <div className="mt-4 flex gap-2">
                <button type="button" disabled={rollingResetting} onClick={() => setRollingResetOpen(false)} className="rounded-lg border border-border px-4 py-2">Cancel</button>
                <button type="submit" disabled={rollingResetting} className="rounded-lg bg-red-700 px-4 py-2 text-white disabled:opacity-50">
                  {rollingResetting ? 'Resetting...' : 'Delete and start fresh'}
                </button>
              </div>
            </form>
          </div>
        )}

        <SetupSection
          isOpen={showSetup === true}
          setupStep={setupStep}
          setupPrev={setupPrev}
          setupSalary={setupSalary}
          setupSalaryApplyAll={setupSalaryApplyAll}
          setupSalaryDay={setupSalaryDay}
          salaryDayLocked={planKind === 'rolling'}
          setupExtraInc={setupExtraInc}
          setupSave={setupSave}
          setupGroc={setupGroc}
          setupEnt={setupEnt}
          setupBudgetsApplyAll={setupBudgetsApplyAll}
          setupFixedExpenses={setupFixedExpenses}
          setupFixedName={setupFixedName}
          setupFixedAmt={setupFixedAmt}
          setupError={setupError}
          onSetupPrevChange={(value) => setSetupPrev(value)}
          onSetupSalaryChange={(value) => setSetupSalary(value)}
          onSetupSalaryApplyAllChange={(checked) => setSetupSalaryApplyAll(checked)}
          onSetupSalaryDayChange={(value) => setSetupSalaryDay(value)}
          onSetupExtraIncChange={(value) => setSetupExtraInc(value)}
          onSetupSaveChange={(value) => setSetupSave(value)}
          onSetupGrocChange={(value) => setSetupGroc(value)}
          onSetupEntChange={(value) => setSetupEnt(value)}
          onSetupBudgetsApplyAllChange={(checked) => setSetupBudgetsApplyAll(checked)}
          onSetupFixedNameChange={(value) => setSetupFixedName(value)}
          onSetupFixedAmtChange={(value) => setSetupFixedAmt(value)}
          onNext={handleSetupNext}
          onAddFixedExpense={handleAddFixedExpense}
          onRemoveFixedExpense={handleRemoveFixedExpense}
          onLogout={handleSetupLogout}
        />

        {rolloverConfirmOpen && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 p-4 overflow-y-auto">
            <div className="bg-card rounded-xl p-5 sm:p-6 shadow-2xl w-full max-w-xl my-auto space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-primary" />
                <h3 className="text-lg font-semibold text-foreground">Start new salary month</h3>
              </div>
              <p className="text-sm text-foreground/90">
                Lock {months[sel].name} and move to {months[sel + 1]?.name ?? 'the next month'}.{' '}
                {noRolloverLeftovers
                  ? 'No unspent grocery or entertainment budget remains.'
                  : 'Choose how to handle any unspent budget money (groceries + entertainment).'}
              </p>
              {autoRollover && (
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-primary/10 text-primary border border-primary/30 text-xs font-semibold">
                  <Clock className="w-4 h-4" /> Auto-rollover is ON — manual advance still available
                </div>
              )}
              {rolloverError && (
                <div className="flex items-center gap-2 bg-red-500/10 text-red-700 dark:text-red-400 border border-red-500/30 px-3 py-2 rounded-lg text-sm">
                  <AlertTriangle className="w-4 h-4" /> {rolloverError}
                </div>
              )}
              {!noRolloverLeftovers && <div className="space-y-2">
                <label className="flex items-start gap-3 p-3 border rounded-lg hover:border-primary/40 cursor-pointer">
                  <input
                    type="radio"
                    name="rollover-choice"
                    value="carryToBudgets"
                    checked={rolloverChoice === 'carryToBudgets'}
                    onChange={() => setRolloverChoice('carryToBudgets')}
                    className="mt-1"
                  />
                  <div>
                    <div className="text-sm font-semibold text-foreground">Keep leftovers in their categories</div>
                    <div className="text-xs text-muted-foreground">Unspent groceries → next month groceries. Unspent entertainment → next month entertainment.</div>
                  </div>
                </label>
                <label className="flex items-start gap-3 p-3 border rounded-lg hover:border-primary/40 cursor-pointer">
                  <input
                    type="radio"
                    name="rollover-choice"
                    value="carryToSavings"
                    checked={rolloverChoice === 'carryToSavings'}
                    onChange={() => setRolloverChoice('carryToSavings')}
                    className="mt-1"
                  />
                  <div>
                    <div className="text-sm font-semibold text-foreground">Move all leftovers to savings</div>
                    <div className="text-xs text-muted-foreground">Send total unspent budget (groceries + entertainment) to savings for the next month.</div>
                  </div>
                </label>
              </div>}
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <button
                  onClick={() => setRolloverConfirmOpen(false)}
                  className="flex-1 px-4 py-2 rounded-lg border border-border text-foreground/90 hover:bg-muted/50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfirmManualRollover}
                  className="flex-1 px-4 py-2 rounded-lg bg-primary text-white hover:bg-primary/90 active:bg-primary/80 shadow-sm"
                >
                  Confirm & start
                </button>
              </div>
              <p className="text-xs text-muted-foreground">This will lock {months[sel].name}. You can still view it, but edits and new transactions are disabled.</p>
            </div>
          </div>
        )}


        <div className="fixed bottom-4 right-4 z-40">
          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
            className="px-4 py-3 rounded-2xl bg-primary text-white shadow-xl hover:bg-primary/90 active:bg-primary/80 transition-all border border-primary/50"
            aria-label="Back to top"
          >
            Back to top
          </button>
        </div>

      </div>
    </div>
  );
}
