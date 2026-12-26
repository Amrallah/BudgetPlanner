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
import { assertSupportedRollingData, sameValue, type RollingMigrationCandidate, type RollingMigrationDocument } from './rollingMigration';
import {
  buildReviewedExpiredRollingRecoveryCandidate, buildReviewedRollingAdvancementCandidate,
  buildRollingAdvancementCandidate, buildRollingRecoveryCandidate,
} from './rollingAdvancement';
import type { HistoricalRolloverDecision } from './historicalRollover';
import { generateMonths, resolveSalaryAnchorDate } from './hooks/useMonthSelection';
import type { ProjectionAdjustment } from './rollingWindow';

export async function findRollingPlan(
  db: Firestore,
  uid: string,
): Promise<QueryDocumentSnapshot<DocumentData> | null> {
  const ref = doc(db, 'users', uid, 'financial', 'rolling');
  await getDocFromServer(ref);
  const snapshot = await getDocFromServer(ref);
  if (snapshot.metadata.hasPendingWrites) throw new Error('Pending writes must finish before loading the rolling plan');
  if (!snapshot.exists()) return null;
  assertSupportedRollingData(snapshot.data());
  return snapshot;
}

export async function readRollingPlan(
  db: Firestore,
  uid: string,
): Promise<QueryDocumentSnapshot<DocumentData>> {
  const snapshot = await findRollingPlan(db, uid);
  if (!snapshot) throw new Error('No rolling plan found');
  return snapshot;
}

async function confirmWrittenPlan(
  db: Firestore,
  uid: string,
  payload: DocumentData,
): Promise<QueryDocumentSnapshot<DocumentData>> {
  let saved: QueryDocumentSnapshot<DocumentData>;
  try {
    saved = await readRollingPlan(db, uid);
  } catch (error) {
    throw new Error('Save committed, but the latest plan could not be confirmed; reload before editing', { cause: error });
  }
  if (!sameValue(saved.data(), payload)) {
    throw new Error('Save committed, but the plan changed afterwards; reload before editing');
  }
  return saved;
}

function validateBaseline(db: Firestore, uid: string, baseline: QueryDocumentSnapshot<DocumentData>) {
  const ref = doc(db, 'users', uid, 'financial', 'rolling');
  if (baseline.ref.firestore !== db || baseline.ref.path !== ref.path || baseline.metadata.hasPendingWrites ||
      baseline.metadata.fromCache) {
    throw new Error('The rolling plan baseline belongs to a different or unsynchronized document');
  }
  return ref;
}

async function writeAgainstBaseline(
  db: Firestore,
  uid: string,
  baseline: QueryDocumentSnapshot<DocumentData>,
  payload: DocumentData,
): Promise<QueryDocumentSnapshot<DocumentData>> {
  const ref = validateBaseline(db, uid, baseline);
  await runTransaction(db, async transaction => {
    const current = await transaction.get(ref);
    if (!current.exists() || !snapshotEqual(baseline, current)) {
      throw new Error('Rolling financial data changed; reload before saving');
    }
    transaction.set(ref, payload);
  });
  return confirmWrittenPlan(db, uid, payload);
}

export async function createRollingPlan(
  db: Firestore,
  uid: string,
  plan: RollingMigrationDocument | RollingMigrationCandidate,
): Promise<QueryDocumentSnapshot<DocumentData>> {
  if (plan.windowStartOffset !== 0 || plan.data.length !== 61 || plan.savingsStartIndex !== 0 ||
      plan.data.some(month => month.untracked)) {
    throw new Error('Invalid new rolling plan or untracked history');
  }
  assertSupportedRollingData(plan);
  if (!plan.startDate || !plan.salaryDay) throw new Error('Invalid new rolling plan anchor');
  const anchor = new Date(`${plan.startDate}T00:00:00`);
  const months = generateMonths(2, anchor, 0, plan.salaryDay);
  const now = new Date();
  if (months[0].date.getTime() !== anchor.getTime() || months[0].date > now || months[1].date <= now) {
    throw new Error('New rolling plan must start in the current salary month');
  }
  const legacy = doc(db, 'users', uid, 'financial', 'data');
  const rolling = doc(db, 'users', uid, 'financial', 'rolling');
  const payload = { ...plan, updatedAt: Timestamp.now() };
  await runTransaction(db, async transaction => {
    const existingLegacy = await transaction.get(legacy);
    const existingRolling = await transaction.get(rolling);
    if (existingLegacy.exists() || existingRolling.exists()) throw new Error('A financial plan already exists; reload before saving');
    transaction.set(rolling, payload);
  });
  return confirmWrittenPlan(db, uid, payload);
}

export async function resetRollingPlan(
  db: Firestore,
  uid: string,
  baseline: QueryDocumentSnapshot<DocumentData>,
  salaryDay: number,
  confirmed: boolean,
): Promise<QueryDocumentSnapshot<DocumentData>> {
  if (!confirmed) throw new Error('Confirm deletion before resetting the rolling plan');
  if (!Number.isInteger(salaryDay) || salaryDay < 1 || salaryDay > 31) throw new Error('Invalid salary day');
  validateBaseline(db, uid, baseline);
  assertSupportedRollingData(baseline.data());
  const anchor = resolveSalaryAnchorDate(new Date(), salaryDay);
  const startDate = `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-${String(anchor.getDate()).padStart(2, '0')}`;
  const plan: RollingMigrationCandidate = {
    data: Array.from({ length: 61 }, () => ({
      inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, rolloverProcessed: false,
    })),
    fixed: [],
    varExp: {
      grocBudg: Array(61).fill(0), grocSpent: Array(61).fill(0),
      entBudg: Array(61).fill(0), entSpent: Array(61).fill(0),
    },
    transactions: { groc: {}, ent: {}, extra: {} },
    startDate,
    salaryDay,
    autoRollover: false,
    savingsStartIndex: 0,
    windowStartOffset: 0,
    schemaVersion: 1,
  };
  assertSupportedRollingData(plan);
  return writeAgainstBaseline(db, uid, baseline, { ...plan, updatedAt: Timestamp.now() });
}

export async function saveRollingPlan(
  db: Firestore,
  uid: string,
  baseline: QueryDocumentSnapshot<DocumentData>,
  plan: RollingMigrationDocument | RollingMigrationCandidate,
): Promise<QueryDocumentSnapshot<DocumentData>> {
  validateBaseline(db, uid, baseline);
  const original = baseline.data();
  assertSupportedRollingData(original);
  if (plan.windowStartOffset !== original.windowStartOffset || plan.data.length !== original.data.length) {
    throw new Error('The rolling window cannot change during an ordinary save');
  }
  if (plan.startDate !== original.startDate || plan.salaryDay !== original.salaryDay) {
    throw new Error('The rolling plan anchor cannot change during an ordinary save');
  }
  if (plan.savingsStartIndex !== original.savingsStartIndex) {
    throw new Error('The savings cutover cannot change during an ordinary save');
  }
  if (plan.data.some((month, index) => Boolean(month.untracked) !== Boolean(original.data[index].untracked))) {
    throw new Error('Untracked months cannot be changed during an ordinary save');
  }
  assertSupportedRollingData(plan);
  const payload = { ...plan, updatedAt: Timestamp.now() };
  return writeAgainstBaseline(db, uid, baseline, payload);
}

export async function advanceRollingPlan(
  db: Firestore,
  uid: string,
  baseline: QueryDocumentSnapshot<DocumentData>,
) {
  validateBaseline(db, uid, baseline);
  const candidate = buildRollingAdvancementCandidate(baseline.data(), new Date());
  if (candidate.status !== 'ready') return candidate;
  const payload = { ...candidate.plan, updatedAt: Timestamp.now() };
  const snapshot = await writeAgainstBaseline(db, uid, baseline, payload);
  return { status: 'advanced' as const, snapshot, droppedCount: candidate.droppedCount };
}

export async function advanceReviewedRollingPlan(
  db: Firestore,
  uid: string,
  baseline: QueryDocumentSnapshot<DocumentData>,
  plan: RollingMigrationCandidate,
  decisions: HistoricalRolloverDecision[],
  confirmed: boolean,
  adjustments: ProjectionAdjustment[] = [],
): Promise<QueryDocumentSnapshot<DocumentData>> {
  if (!confirmed) throw new Error('Confirm the reviewed rollovers before advancing');
  if (!decisions.length && !adjustments.length) throw new Error('A reviewed rollover or budget adjustment is required');
  validateBaseline(db, uid, baseline);
  const expected = decisions.length
    ? buildReviewedRollingAdvancementCandidate(baseline.data(), new Date(), decisions, adjustments)
    : buildRollingAdvancementCandidate(baseline.data(), new Date(), adjustments);
  if (expected.status !== 'ready') throw new Error('The rolling plan requires review before advancing');
  if (!sameValue(expected.plan, plan)) throw new Error('The rolling plan does not preserve the reviewed financial data');
  return writeAgainstBaseline(db, uid, baseline, { ...plan, updatedAt: Timestamp.now() });
}

export async function recoverRollingPlan(
  db: Firestore,
  uid: string,
  baseline: QueryDocumentSnapshot<DocumentData>,
  plan: RollingMigrationCandidate,
  openingSavings: number,
  decisions: HistoricalRolloverDecision[],
  confirmed: boolean,
  adjustments: ProjectionAdjustment[] = [],
): Promise<QueryDocumentSnapshot<DocumentData>> {
  if (!confirmed) throw new Error('Confirm the opening balance and recovery before saving');
  validateBaseline(db, uid, baseline);
  const expected = decisions.length
    ? buildReviewedExpiredRollingRecoveryCandidate(baseline.data(), new Date(), openingSavings, decisions, adjustments)
    : buildRollingRecoveryCandidate(baseline.data(), new Date(), openingSavings, adjustments);
  if (expected.status !== 'ready') throw new Error('The rolling plan requires review before recovery');
  if (!sameValue(expected.plan, plan)) throw new Error('The rolling plan does not preserve the reviewed financial data');
  return writeAgainstBaseline(db, uid, baseline, { ...plan, updatedAt: Timestamp.now() });
}
