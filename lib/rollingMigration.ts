import {
  doc,
  getDocFromServer,
  runTransaction,
  snapshotEqual,
  Timestamp,
  type DocumentData,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import { getFinancialBackupJson } from './finance';
import { computeOpeningSavings } from './budgetBalance';
import { previewHistoricalRollover, previewUntrackedDestinationRollover, type HistoricalRolloverDecision } from './historicalRollover';
import { DEFAULT_START_DATE, generateMonths, getCurrentMonthIndex } from './hooks/useMonthSelection';
import {
  assertKnownBalancesAfterGaps,
  extendRollingFuture,
  findExpiredRolloversRequiringReview,
  findRolloversRequiringReview,
  getRollingWindowBounds,
  recoverExpiredRollingPlan,
  resolveRollingActiveMonth,
  trimRollingHistory,
  type ProjectionAdjustment,
  type RollingWindowPlan,
} from './rollingWindow';
import type { ExpenseRecurrence, FinancialDoc } from './types';
import { isExpenseRecurrence, validateDataItem, validateFinancialDoc } from './validators';

export type PreparedRollingMigration = {
  source: QueryDocumentSnapshot<DocumentData>;
  backupJson: string;
};

export type RollingMigrationDocument = FinancialDoc & {
  schemaVersion: 1;
  windowStartOffset: number;
};

export type RollingMigrationCandidate = Omit<RollingMigrationDocument, 'data' | 'transactions'> & {
  data: Record<string, unknown>[];
  transactions: {
    groc: Record<string, unknown[]>;
    ent: Record<string, unknown[]>;
    extra: Record<string, unknown[]>;
  };
};

function supportedRecord(value: unknown, fields: readonly string[], label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Unsupported ${label} format`);
  }
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !fields.includes(key))) {
    throw new Error(`Unsupported fields in ${label}; migration stopped`);
  }
  return record;
}

function assertSupportedTransactions(raw: unknown, monthCount: number): void {
  if (raw == null) return;
  const transactions = supportedRecord(raw, ['groc', 'ent', 'extra'], 'transactions');
  for (const category of ['groc', 'ent', 'extra'] as const) {
    const groups = transactions[category];
    if (groups == null) continue;
    if (typeof groups !== 'object') throw new Error('Unsupported transaction format');
    for (const [key, entries] of Object.entries(groups)) {
      const index = Number(key);
      if (!Number.isSafeInteger(index) || index < 0 || index >= monthCount ||
          String(index) !== key || !Array.isArray(entries)) throw new Error('Unsupported transaction month');
      for (const entry of entries) {
        if (Array.isArray(groups) && category !== 'extra' && typeof entry === 'number' && Number.isFinite(entry)) continue;
        const transaction = supportedRecord(entry, category === 'extra' ? ['groc', 'ent', 'save', 'ts'] : ['amt', 'ts', 'compensation'], 'transaction');
        const amountKeys = category === 'extra' ? ['groc', 'ent', 'save'] : ['amt'];
        if (typeof transaction.ts !== 'string' || amountKeys.some(name =>
          typeof transaction[name] !== 'number' || !Number.isFinite(transaction[name]))) {
          throw new Error('Unsupported transaction value');
        }
        if (transaction.compensation != null) {
          const compensation = supportedRecord(transaction.compensation, ['source', 'amount'], 'transaction compensation');
          if (!['groc', 'ent', 'save', 'prev'].includes(String(compensation.source)) ||
              typeof compensation.amount !== 'number' || !Number.isFinite(compensation.amount)) {
            throw new Error('Unsupported transaction compensation');
          }
        }
      }
    }
  }
}

function assertSupportedFinancialData(raw: DocumentData, monthCount: number, extraFields: string[] = [], allowUntracked = false): void {
  const doc = supportedRecord(raw, [
    'data', 'fixed', 'varExp', 'transactions', 'autoRollover', 'startDate',
    'salaryDay', 'savingsStartIndex', 'updatedAt', ...extraFields,
  ], 'financial document');
  if (!validateFinancialDoc(doc, monthCount).valid || !Array.isArray(doc.data) || !Array.isArray(doc.fixed)) {
    throw new Error('Unsupported or invalid financial data');
  }
  const optionalNumbers = [
    'baseSalary', 'prev', 'saveBonus', 'grocExtra', 'entExtra', 'saveExtra', 'rolloverIncome', 'salarySavingsDraw',
  ];
  const optionalBooleans = ['monthLocked', 'entBudgLocked', ...(allowUntracked ? ['untracked'] : [])];
  doc.data.forEach((value, index) => {
    const month = supportedRecord(value, [
      'inc', 'baseSalary', 'prev', 'prevManual', 'save', 'defSave', 'extraInc',
      'grocBonus', 'entBonus', 'saveBonus', 'grocExtra', 'entExtra', 'saveExtra',
      'rolloverIncome', 'salarySavingsDraw', 'rolloverProcessed', 'monthLocked', 'entBudgLocked',
      ...(allowUntracked ? ['untracked'] : []),
    ], `month ${index + 1}`);
    for (const key of optionalNumbers) {
      if (month[key] != null && (typeof month[key] !== 'number' || !Number.isFinite(month[key]))) {
        throw new Error(`Unsupported value in month ${index + 1}`);
      }
    }
    for (const key of optionalBooleans) {
      if (month[key] != null && typeof month[key] !== 'boolean') throw new Error(`Unsupported value in month ${index + 1}`);
    }
  });
  doc.fixed.forEach((value, index) => {
    const expense = supportedRecord(value, ['id', 'name', 'amts', 'spent', 'recurrence'], `expense ${index + 1}`);
    if (expense.recurrence !== undefined) {
      supportedRecord(expense.recurrence, ['startMonth', 'interval', 'endMonth', 'amount'], `expense ${index + 1} recurrence`);
    }
  });
  supportedRecord(doc.varExp, ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'], 'variable expenses');
  assertSupportedTransactions(doc.transactions, doc.data.length);
}

export function assertSupportedRollingData(raw: DocumentData): void {
  const count = Array.isArray(raw.data) ? raw.data.length : 0;
  if (count < 61 || count > 66 || raw.schemaVersion !== 1 ||
      !Number.isSafeInteger(raw.windowStartOffset) || raw.windowStartOffset < 0 ||
      !Number.isSafeInteger(raw.savingsStartIndex) || raw.savingsStartIndex < 0 ||
      raw.savingsStartIndex >= count || !Number.isInteger(raw.salaryDay) ||
      raw.salaryDay < 1 || raw.salaryDay > 31 || typeof raw.autoRollover !== 'boolean' ||
      typeof raw.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.startDate)) {
    throw new Error('Unsupported or invalid rolling plan');
  }
  const anchor = new Date(`${raw.startDate}T00:00:00`);
  const formatted = `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-${String(anchor.getDate()).padStart(2, '0')}`;
  if (!Number.isFinite(anchor.getTime()) || formatted !== raw.startDate) {
    throw new Error('Unsupported or invalid rolling plan anchor');
  }
  assertSupportedFinancialData(raw, count, ['schemaVersion', 'windowStartOffset'], true);
  assertKnownBalancesAfterGaps(validateFinancialDoc(raw, count).value.data);
  if (raw.fixed.some((expense: { recurrence?: unknown }) => !expense.recurrence)) {
    throw new Error('Unsupported or invalid rolling expense recurrence');
  }
  if (raw.transactions && ['groc', 'ent', 'extra'].some(key => Array.isArray(raw.transactions[key]))) {
    throw new Error('Unsupported rolling transaction format');
  }
  raw.data.forEach((month: DocumentData, index: number) => {
    if (month.untracked !== true) return;
    const requiredZero = ['inc', 'save', 'defSave', 'extraInc', 'grocBonus', 'entBonus'];
    const optionalZero = ['baseSalary', 'saveBonus', 'grocExtra', 'entExtra', 'saveExtra', 'rolloverIncome', 'salarySavingsDraw'];
    const invalidMonth = requiredZero.some(key => month[key] !== 0) ||
      optionalZero.some(key => month[key] != null && month[key] !== 0) ||
      month.prev !== null || month.prevManual !== false || month.rolloverProcessed !== true ||
      month.monthLocked !== true || month.entBudgLocked !== true;
    const invalidExpenses = raw.fixed.some((expense: { amts: number[]; spent: boolean[] }) =>
      expense.amts[index] !== 0 || expense.spent[index] !== false);
    const invalidBudgets = ['grocBudg', 'grocSpent', 'entBudg', 'entSpent']
      .some(key => raw.varExp[key][index] !== 0);
    const invalidTransactions = ['groc', 'ent', 'extra']
      .some(key => (raw.transactions?.[key]?.[String(index)]?.length ?? 0) !== 0);
    if (invalidMonth || invalidExpenses || invalidBudgets || invalidTransactions) {
      throw new Error('Untracked months cannot contain financial data');
    }
  });
}

export function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
      left.every((value, index) => sameValue(value, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);
  return keys.length === Object.keys(rightRecord).length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(rightRecord, key) && sameValue(leftRecord[key], rightRecord[key]));
}

function prepareLegacyCandidateSource(
  raw: DocumentData,
  now: Date,
  reviewedRecurrences: Record<number, ExpenseRecurrence>,
) {
  assertSupportedFinancialData(raw, 60);
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid migration date');
  const source = validateFinancialDoc(raw).value;
  const start = source.startDate ? new Date(`${source.startDate}T00:00:00`) : DEFAULT_START_DATE;
  if (!Number.isFinite(start.getTime())) throw new Error('Invalid plan anchor');
  const fixed = source.fixed.map((expense, index) => {
    const reviewed = reviewedRecurrences[index];
    if (reviewed && (!isExpenseRecurrence(reviewed) ||
        (expense.recurrence && !sameValue(expense.recurrence, reviewed)))) {
      throw new Error('Invalid reviewed expense recurrence');
    }
    return reviewed ? { ...expense, recurrence: { ...reviewed } } : expense;
  });
  if (Object.keys(reviewedRecurrences).some(key => {
    const index = Number(key);
    return !Number.isSafeInteger(index) || String(index) !== key || index < 0 || index >= fixed.length;
  })) throw new Error('Invalid reviewed expense index');

  const saved = raw.transactions == null ? {} : supportedRecord(raw.transactions, ['groc', 'ent', 'extra'], 'transactions');
  const savedMonths: Record<'groc' | 'ent' | 'extra', Record<string, unknown[]>> = { groc: {}, ent: {}, extra: {} };
  for (const key of ['groc', 'ent', 'extra'] as const) {
    const groups = saved[key];
    if (groups == null) continue;
    if (Array.isArray(groups)) throw new Error('Unsupported legacy transaction format');
    const record = supportedRecord(groups, Object.keys(groups as object), 'transaction months');
    for (const [index, entries] of Object.entries(record)) {
      if (!Array.isArray(entries)) throw new Error('Unsupported transaction month');
      savedMonths[key][index] = structuredClone(entries);
    }
  }
  const emptyMonths = () => Array.from({ length: 60 }, () => []);
  const cutover = source.savingsStartIndex ?? getCurrentMonthIndex(generateMonths(60, start, 0, source.salaryDay ?? 25), now);
  const sourcePlan: RollingWindowPlan = {
    data: source.data, fixed, varExp: source.varExp,
    transactions: { groc: emptyMonths(), ent: emptyMonths(), extra: emptyMonths() },
    savingsStartIndex: cutover, windowStartOffset: 0,
  };
  const startDate = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
  if ((raw.startDate !== undefined && raw.startDate !== startDate) ||
      (raw.salaryDay !== undefined && raw.salaryDay !== (source.salaryDay ?? 25)) ||
      (raw.autoRollover !== undefined && raw.autoRollover !== (source.autoRollover ?? false))) {
    throw new Error('The rolling plan does not preserve the saved financial data');
  }
  return { source, start, startDate, sourcePlan, savedMonths };
}

export function buildRollingMigrationCandidate(
  raw: DocumentData,
  now: Date,
  reviewedRecurrences: Record<number, ExpenseRecurrence> = {},
  adjustments: ProjectionAdjustment[] = [],
) {
  const { source, start, startDate, sourcePlan, savedMonths } = prepareLegacyCandidateSource(raw, now, reviewedRecurrences);
  const active = resolveRollingActiveMonth(start, 0, source.data, now, source.salaryDay ?? 25);
  if (active.status !== 'active') return active;
  const trimmed = trimRollingHistory(sourcePlan, active.activeIndex);
  if (trimmed.status !== 'trimmed') return trimmed;
  const extended = extendRollingFuture(trimmed.plan, trimmed.activeIndex, start, adjustments);
  if (extended.status !== 'extended') return extended;
  const drop = trimmed.droppedCount;
  const retained = 60 - drop;
  const data = extended.plan.data.map((month, index) => {
    if (index >= retained) {
      return Object.fromEntries(Object.entries(month).filter(([, value]) => value !== undefined));
    }
    const savedMonth = raw.data[index + drop];
    if (!savedMonth || typeof savedMonth !== 'object' || Array.isArray(savedMonth)) {
      throw new Error('Unsupported saved month');
    }
    return { ...savedMonth, ...(drop > 0 && index === 0 ? { prev: month.prev } : {}) };
  });
  const transactions: RollingMigrationCandidate['transactions'] = { groc: {}, ent: {}, extra: {} };
  for (const key of ['groc', 'ent', 'extra'] as const) {
    for (const [index, entries] of Object.entries(savedMonths[key])) {
      const next = Number(index) - drop;
      if (next >= 0) transactions[key][String(next)] = entries;
    }
  }
  const plan: RollingMigrationCandidate = {
    ...extended.plan,
    data, transactions,
    startDate,
    salaryDay: source.salaryDay ?? 25,
    autoRollover: source.autoRollover ?? false,
    schemaVersion: 1,
  };
  assertSupportedRollingData(plan);
  assertSourcePreserved(raw, plan, now, adjustments);
  return { status: 'ready' as const, plan };
}

export function buildReviewedRollingMigrationCandidate(
  raw: DocumentData,
  now: Date,
  decisions: HistoricalRolloverDecision[],
  reviewedRecurrences: Record<number, ExpenseRecurrence> = {},
  adjustments: ProjectionAdjustment[] = [],
) {
  const { source, start, sourcePlan } = prepareLegacyCandidateSource(raw, now, reviewedRecurrences);
  const active = resolveRollingActiveMonth(start, 0, source.data, now, source.salaryDay ?? 25);
  if (active.status !== 'active') {
    if (decisions.length) throw new Error('Historical rollovers require an active saved plan');
    return active;
  }
  const dropCount = getRollingWindowBounds(active.activeIndex, source.data.length).dropCount;
  const revised = applyReviewedRollovers(raw, sourcePlan, decisions,
    plan => findRolloversRequiringReview(plan.data, plan.varExp, dropCount), false);
  return buildRollingMigrationCandidate(revised, now, reviewedRecurrences, adjustments);
}

export function applyReviewedRollovers(
  raw: DocumentData,
  sourcePlan: RollingWindowPlan,
  decisions: HistoricalRolloverDecision[],
  findPending: (plan: RollingWindowPlan) => ReturnType<typeof findRolloversRequiringReview>,
  allowOpeningBalance: boolean,
): DocumentData {
  const revised = raw.data.map((month: Record<string, unknown>) => ({ ...month }));
  let data = sourcePlan.data;
  let varExp = sourcePlan.varExp;
  for (const decision of decisions) {
    const pending = findPending({ ...sourcePlan, data, varExp })[0];
    if (!pending || pending.sourceIndex !== decision.currentIdx) {
      throw new Error('The review must address the next pending rollover');
    }
    let next: { data: typeof data; varExp: typeof varExp };
    if (pending.destinationIndex === data.length) {
      if (!allowOpeningBalance || decision.choice !== 'openingBalance') {
        throw new Error('Confirm the opening balance for the untracked destination');
      }
      next = previewUntrackedDestinationRollover(data, varExp, decision.currentIdx);
    } else {
      if (decision.choice === 'openingBalance') throw new Error('A tracked destination requires a rollover allocation');
      next = previewHistoricalRollover({
        data, varExp, currentIdx: decision.currentIdx, choice: decision.choice,
        savingsStartIndex: sourcePlan.savingsStartIndex,
      });
    }
    for (const index of [decision.currentIdx, decision.currentIdx + 1].filter(index => index < data.length)) {
      for (const key of ['rolloverProcessed', 'monthLocked', 'entBudgLocked', 'rolloverIncome', 'grocExtra', 'entExtra', 'saveExtra'] as const) {
        if (!sameValue(data[index][key], next.data[index][key])) revised[index][key] = next.data[index][key];
      }
    }
    data = next.data;
    varExp = next.varExp;
  }
  return { ...raw, data: revised };
}

export function buildExpiredMigrationCandidate(
  raw: DocumentData,
  now: Date,
  openingSavings: number,
  reviewedRecurrences: Record<number, ExpenseRecurrence> = {},
  adjustments: ProjectionAdjustment[] = [],
) {
  const { source, start, startDate, sourcePlan, savedMonths } = prepareLegacyCandidateSource(raw, now, reviewedRecurrences);
  const recovered = recoverExpiredRollingPlan(sourcePlan, start, now, openingSavings, source.salaryDay ?? 25, adjustments);
  if (recovered.status !== 'recovered') return recovered;
  const firstSaved = recovered.history.findIndex(slot => slot.status === 'saved');
  const data = recovered.plan.data.map((month, index) => {
    const slot = recovered.history[index];
    if (slot?.status === 'saved') {
      const savedMonth = raw.data[slot.savedIndex];
      if (!savedMonth || typeof savedMonth !== 'object' || Array.isArray(savedMonth)) {
        throw new Error('Unsupported saved month');
      }
      return {
        ...savedMonth,
        ...(index === firstSaved && slot.savedIndex > 0 ? { prev: month.prev } : {}),
      };
    }
    return Object.fromEntries(Object.entries(month).filter(([, value]) => value !== undefined));
  });
  const transactions: RollingMigrationCandidate['transactions'] = { groc: {}, ent: {}, extra: {} };
  for (const [index, slot] of recovered.history.entries()) {
    if (slot.status !== 'saved') continue;
    for (const key of ['groc', 'ent', 'extra'] as const) {
      const entries = savedMonths[key][String(slot.savedIndex)];
      if (entries) transactions[key][String(index)] = entries;
    }
  }
  const plan: RollingMigrationCandidate = {
    ...recovered.plan,
    data, transactions, startDate,
    salaryDay: source.salaryDay ?? 25,
    autoRollover: source.autoRollover ?? false,
    schemaVersion: 1,
  };
  assertSupportedRollingData(plan);
  return { status: 'ready' as const, plan, history: recovered.history };
}

export function buildReviewedExpiredMigrationCandidate(
  raw: DocumentData,
  now: Date,
  openingSavings: number,
  decisions: HistoricalRolloverDecision[],
  reviewedRecurrences: Record<number, ExpenseRecurrence> = {},
  adjustments: ProjectionAdjustment[] = [],
) {
  const { source, start, sourcePlan } = prepareLegacyCandidateSource(raw, now, reviewedRecurrences);
  const active = resolveRollingActiveMonth(start, 0, source.data, now, source.salaryDay ?? 25);
  if (active.status !== 'expired') throw new Error('The saved plan has not expired');
  const revised = applyReviewedRollovers(raw, sourcePlan, decisions,
    plan => findExpiredRolloversRequiringReview(plan, active.currentMonthOffset), true);
  return buildExpiredMigrationCandidate(revised, now, openingSavings, reviewedRecurrences, adjustments);
}

function decodeBackupFields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Unsupported financial backup fields');
  }
  return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, decodeBackupValue(field)]));
}

function decodeBackupValue(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unsupported financial backup value');
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1) throw new Error('Unsupported financial backup value');
  const key = keys[0];
  const contents = record[key];
  if (key === 'nullValue' && (contents === null || contents === 'NULL_VALUE')) return null;
  if (key === 'booleanValue' && typeof contents === 'boolean') return contents;
  if (key === 'stringValue' && typeof contents === 'string') return contents;
  if (key === 'integerValue' && typeof contents === 'string' && /^-?(0|[1-9]\d*)$/.test(contents)) {
    const number = Number(contents);
    if (Number.isSafeInteger(number)) return number;
  }
  if (key === 'doubleValue' && typeof contents === 'number' && Number.isFinite(contents)) return contents;
  if (key === 'timestampValue' && typeof contents === 'string') {
    const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(contents);
    if (match) {
      const milliseconds = Date.parse(`${match[1]}Z`);
      if (Number.isFinite(milliseconds)) {
        return new Timestamp(milliseconds / 1000, Number((match[2] ?? '').padEnd(9, '0')));
      }
    }
  }
  if (key === 'arrayValue' && contents && typeof contents === 'object' && !Array.isArray(contents)) {
    const array = contents as Record<string, unknown>;
    if (Object.keys(array).every(name => name === 'values') &&
        (array.values === undefined || Array.isArray(array.values))) {
      return (array.values ?? []).map(decodeBackupValue);
    }
  }
  if (key === 'mapValue' && contents && typeof contents === 'object' && !Array.isArray(contents)) {
    const map = contents as Record<string, unknown>;
    if (Object.keys(map).every(name => name === 'fields')) return decodeBackupFields(map.fields ?? {});
  }
  throw new Error('Unsupported financial backup value');
}

function assertPreparedBackup(db: Firestore, uid: string, prepared: PreparedRollingMigration): void {
  const legacy = doc(db, 'users', uid, 'financial', 'data');
  if (prepared.source.ref.firestore !== db || prepared.source.ref.path !== legacy.path ||
      prepared.source.metadata.fromCache || prepared.source.metadata.hasPendingWrites) {
    throw new Error('Backup belongs to a different or unsynchronized plan');
  }
  let backup: unknown;
  try {
    backup = JSON.parse(prepared.backupJson);
  } catch (error) {
    throw new Error('Invalid financial backup', { cause: error });
  }
  const expectedName = `projects/${db.app.options.projectId}/databases/(default)/documents/${legacy.path}`;
  if (!backup || typeof backup !== 'object' || !('name' in backup) || backup.name !== expectedName ||
      !('fields' in backup) || !backup.fields || typeof backup.fields !== 'object') {
    throw new Error('Financial backup returned an unexpected document');
  }
  if (!sameValue(decodeBackupFields(backup.fields), prepared.source.data())) {
    throw new Error('Financial backup does not match the saved plan; export again');
  }
}

function assertSourcePreserved(
  raw: DocumentData,
  plan: RollingMigrationDocument | RollingMigrationCandidate,
  now = new Date(),
  adjustments: ProjectionAdjustment[] = [],
): void {
  const source = validateFinancialDoc(raw).value;
  const failure = () => { throw new Error('The rolling plan does not preserve the saved financial data'); };
  const start = source.startDate ? new Date(`${source.startDate}T00:00:00`) : DEFAULT_START_DATE;
  const active = resolveRollingActiveMonth(start, 0, source.data, now, source.salaryDay ?? 25);
  if (active.status !== 'active') throw new Error('The legacy plan requires recovery before migration');
  const bounds = getRollingWindowBounds(active.activeIndex, source.data.length);
  const drop = bounds.dropCount;
  if (plan.windowStartOffset !== drop || plan.data.length !== bounds.totalMonths) failure();
  if (findRolloversRequiringReview(source.data, source.varExp, drop).length > 0) {
    throw new Error('Unresolved rollovers require review before migration');
  }
  const cutover = source.savingsStartIndex ?? getCurrentMonthIndex(generateMonths(source.data.length, start, 0, source.salaryDay ?? 25), now);
  if (plan.savingsStartIndex !== Math.max(0, cutover - drop)) failure();
  const expectedStart = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
  if (plan.startDate !== expectedStart || plan.salaryDay !== (source.salaryDay ?? 25) ||
      plan.autoRollover !== (source.autoRollover ?? false)) failure();
  for (const key of ['autoRollover', 'startDate', 'salaryDay'] as const) {
    if (raw[key] !== undefined && !sameValue(raw[key], plan[key])) failure();
  }
  if (drop > 0) {
    const opening = computeOpeningSavings(drop, source.data, cutover, source.varExp, source.fixed);
    if (!Number.isFinite(opening) || plan.data[0].prev !== opening) failure();
  }
  for (let i = 0; i < source.data.length - drop; i++) {
    const savedMonth = raw.data[i + drop] as Record<string, unknown>;
    const nextMonth = plan.data[i];
    if (!nextMonth) failure();
    const nextValues = new Map(Object.entries(nextMonth));
    if (Object.entries(savedMonth).some(([key, value]) =>
      !(drop > 0 && i === 0 && key === 'prev') && !sameValue(value, nextValues.get(key)))) failure();
    const expectedMonth = { ...source.data[i + drop] };
    const validatedMonth = validateDataItem(nextMonth, i).value;
    if (drop > 0 && i === 0) expectedMonth.prev = validatedMonth.prev;
    if (!sameValue(expectedMonth, validatedMonth)) failure();
  }
  if (source.fixed.length !== plan.fixed.length) failure();
  source.fixed.forEach((expense, index) => {
    const next = plan.fixed[index];
    if (!next || expense.id !== next.id || expense.name !== next.name ||
        !sameValue(expense.amts.slice(drop), next.amts.slice(0, source.data.length - drop)) ||
        !sameValue(expense.spent.slice(drop), next.spent.slice(0, source.data.length - drop)) ||
        (expense.recurrence && !sameValue(expense.recurrence, next.recurrence))) failure();
  });
  for (const key of ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'] as const) {
    if (!sameValue(source.varExp[key].slice(drop), plan.varExp[key].slice(0, source.data.length - drop))) failure();
  }
  const emptyMonths = () => Array.from({ length: source.data.length }, () => []);
  const sourcePlan: RollingWindowPlan = {
    data: source.data,
    fixed: source.fixed.map((expense, index) => ({ ...expense, recurrence: plan.fixed[index].recurrence })),
    varExp: source.varExp,
    transactions: { groc: emptyMonths(), ent: emptyMonths(), extra: emptyMonths() },
    savingsStartIndex: cutover,
    windowStartOffset: 0,
  };
  const trimmed = trimRollingHistory(sourcePlan, active.activeIndex);
  if (trimmed.status !== 'trimmed') throw new Error('Unresolved rollovers require review before migration');
  const extended = extendRollingFuture(trimmed.plan, trimmed.activeIndex, start, adjustments);
  if (extended.status !== 'extended') throw new Error('The rolling plan requires review before migration');
  const retained = source.data.length - drop;
  for (let i = retained; i < plan.data.length; i++) {
    if (!sameValue(validateDataItem(plan.data[i], i).value, validateDataItem(extended.plan.data[i], i).value)) failure();
    for (const key of ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'] as const) {
      if (plan.varExp[key][i] !== extended.plan.varExp[key][i]) failure();
    }
    for (let index = 0; index < plan.fixed.length; index++) {
      if (plan.fixed[index].amts[i] !== extended.plan.fixed[index].amts[i] ||
          plan.fixed[index].spent[i] !== extended.plan.fixed[index].spent[i]) failure();
    }
  }
  const saved = raw.transactions == null ? {} : supportedRecord(raw.transactions, ['groc', 'ent', 'extra'], 'transactions');
  const next = plan.transactions == null ? {} : supportedRecord(plan.transactions, ['groc', 'ent', 'extra'], 'rolling transactions');
  for (const key of ['groc', 'ent', 'extra'] as const) {
    if (Array.isArray(saved[key]) || Array.isArray(next[key])) throw new Error('Unsupported legacy transaction format');
    const savedMonths = saved[key] == null ? {} : supportedRecord(saved[key], Object.keys(saved[key] as object), 'transaction months');
    const nextMonths = next[key] == null ? {} : supportedRecord(next[key], Object.keys(next[key] as object), 'rolling transaction months');
    for (let i = 0; i < source.data.length - drop; i++) {
      if (!sameValue(savedMonths[String(i + drop)] ?? [], nextMonths[String(i)] ?? [])) failure();
    }
    for (let i = retained; i < plan.data.length; i++) {
      if (!sameValue(nextMonths[String(i)] ?? [], [])) failure();
    }
  }
}

export async function prepareRollingMigration(db: Firestore, uid: string): Promise<PreparedRollingMigration> {
  const legacy = doc(db, 'users', uid, 'financial', 'data');
  const rolling = doc(db, 'users', uid, 'financial', 'rolling');
  const existing = await getDocFromServer(rolling);
  if (existing.metadata.hasPendingWrites) throw new Error('Pending writes must finish before migration');
  if (existing.exists()) throw new Error('A rolling plan already exists');

  // A just-committed local write can briefly leave a committed-mutation marker on a server read.
  await getDocFromServer(legacy);
  const before = await getDocFromServer(legacy);
  if (before.metadata.hasPendingWrites) throw new Error('Pending writes must finish before migration');
  if (!before.exists()) throw new Error('No saved financial data to migrate');
  const backupJson = await getFinancialBackupJson(uid);
  const after = await getDocFromServer(legacy);
  if (after.metadata.hasPendingWrites || !snapshotEqual(before, after)) {
    throw new Error('Financial data changed during backup; export again');
  }
  const prepared = { source: before, backupJson };
  assertPreparedBackup(db, uid, prepared);
  return prepared;
}

async function writeMigration(
  db: Firestore,
  uid: string,
  prepared: PreparedRollingMigration,
  plan: RollingMigrationDocument | RollingMigrationCandidate,
): Promise<void> {
  const legacy = doc(db, 'users', uid, 'financial', 'data');
  const rolling = doc(db, 'users', uid, 'financial', 'rolling');
  await runTransaction(db, async transaction => {
    const source = await transaction.get(legacy);
    const destination = await transaction.get(rolling);
    if (!source.exists() || !snapshotEqual(prepared.source, source)) {
      throw new Error('Financial data changed after backup; export and review it again');
    }
    if (destination.exists()) throw new Error('A rolling plan already exists');
    transaction.set(rolling, { ...plan, updatedAt: Timestamp.now() });
    transaction.delete(legacy);
  });
}

export async function commitRollingMigration(
  db: Firestore,
  uid: string,
  prepared: PreparedRollingMigration,
  plan: RollingMigrationDocument | RollingMigrationCandidate,
  confirmed: boolean,
  adjustments: ProjectionAdjustment[] = [],
): Promise<void> {
  if (!confirmed) throw new Error('Confirm the backup and history deletion before migrating');
  assertPreparedBackup(db, uid, prepared);
  assertSupportedFinancialData(prepared.source.data(), 60);
  if (plan.schemaVersion !== 1 || !Number.isSafeInteger(plan.windowStartOffset) || plan.windowStartOffset < 0 ||
      !Array.isArray(plan.data) || plan.data.length < 61 || plan.data.length > 66 ||
      !validateFinancialDoc(plan, plan.data.length).valid ||
      plan.fixed.some(expense => !expense.recurrence) || plan.data.some(month => month.untracked)) {
    throw new Error('Invalid rolling plan');
  }
  assertSupportedTransactions(plan.transactions, plan.data.length);
  assertSupportedRollingData(plan);
  assertSourcePreserved(prepared.source.data(), plan, new Date(), adjustments);
  await writeMigration(db, uid, prepared, plan);
}

export async function commitReviewedRollingMigration(
  db: Firestore,
  uid: string,
  prepared: PreparedRollingMigration,
  plan: RollingMigrationCandidate,
  decisions: HistoricalRolloverDecision[],
  confirmed: boolean,
  adjustments: ProjectionAdjustment[] = [],
): Promise<void> {
  if (!confirmed) throw new Error('Confirm the backup and history deletion before migrating');
  if (!decisions.length) throw new Error('Reviewed rollovers are required');
  assertPreparedBackup(db, uid, prepared);
  const recurrences = Object.fromEntries(plan.fixed.flatMap((expense, index) =>
    expense.recurrence ? [[index, expense.recurrence]] : []));
  const expected = buildReviewedRollingMigrationCandidate(prepared.source.data(), new Date(), decisions, recurrences, adjustments);
  if (expected.status !== 'ready') throw new Error('The saved plan requires review before migration');
  if (!sameValue(expected.plan, plan)) throw new Error('The rolling plan does not preserve the reviewed financial data');
  await writeMigration(db, uid, prepared, plan);
}

export async function commitExpiredRollingMigration(
  db: Firestore,
  uid: string,
  prepared: PreparedRollingMigration,
  plan: RollingMigrationCandidate,
  openingSavings: number,
  confirmed: boolean,
  adjustments: ProjectionAdjustment[] = [],
): Promise<void> {
  if (!confirmed) throw new Error('Confirm the backup and history deletion before migrating');
  assertPreparedBackup(db, uid, prepared);
  const reviewedRecurrences = Object.fromEntries(plan.fixed.flatMap((expense, index) =>
    expense.recurrence ? [[index, expense.recurrence]] : []));
  const expected = buildExpiredMigrationCandidate(prepared.source.data(), new Date(), openingSavings, reviewedRecurrences, adjustments);
  if (expected.status !== 'ready') throw new Error('The expired plan requires review before migration');
  if (!sameValue(expected.plan, plan)) throw new Error('The rolling plan does not preserve the saved financial data');
  await writeMigration(db, uid, prepared, plan);
}

export async function commitReviewedExpiredRollingMigration(
  db: Firestore,
  uid: string,
  prepared: PreparedRollingMigration,
  plan: RollingMigrationCandidate,
  openingSavings: number,
  decisions: HistoricalRolloverDecision[],
  confirmed: boolean,
  adjustments: ProjectionAdjustment[] = [],
): Promise<void> {
  if (!confirmed) throw new Error('Confirm the backup and history deletion before migrating');
  if (!decisions.length) throw new Error('Reviewed rollovers are required');
  assertPreparedBackup(db, uid, prepared);
  const recurrences = Object.fromEntries(plan.fixed.flatMap((expense, index) =>
    expense.recurrence ? [[index, expense.recurrence]] : []));
  const expected = buildReviewedExpiredMigrationCandidate(prepared.source.data(), new Date(), openingSavings, decisions, recurrences, adjustments);
  if (expected.status !== 'ready') throw new Error('The expired plan requires review before migration');
  if (!sameValue(expected.plan, plan)) throw new Error('The rolling plan does not preserve the reviewed financial data');
  await writeMigration(db, uid, prepared, plan);
}
