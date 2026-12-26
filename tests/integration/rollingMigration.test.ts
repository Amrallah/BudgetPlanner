import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { connectFirestoreEmulator, deleteDoc, doc, getDoc, getFirestore, setDoc, Timestamp, type Firestore } from 'firebase/firestore';
import {
  prepareRollingMigration, commitRollingMigration, buildRollingMigrationCandidate,
  buildExpiredMigrationCandidate, commitExpiredRollingMigration, buildReviewedRollingMigrationCandidate,
  commitReviewedRollingMigration, buildReviewedExpiredMigrationCandidate, commitReviewedExpiredRollingMigration,
} from '@/lib/rollingMigration';
import { advanceReviewedRollingPlan, advanceRollingPlan, createRollingPlan, findRollingPlan, readRollingPlan, recoverRollingPlan, resetRollingPlan, saveRollingPlan } from '@/lib/rollingPersistence';
import {
  buildReviewedExpiredRollingRecoveryCandidate, buildReviewedRollingAdvancementCandidate,
  buildRollingAdvancementCandidate, buildRollingRecoveryCandidate,
} from '@/lib/rollingAdvancement';
import { extendRollingFuture, recoverExpiredRollingPlan, trimRollingHistory, type RollingWindowPlan } from '@/lib/rollingWindow';
import { generateMonths } from '@/lib/hooks/useMonthSelection';

const mocks = vi.hoisted(() => ({ backup: vi.fn() }));
vi.mock('@/lib/finance', () => ({ getFinancialBackupJson: mocks.backup }));

const describeEmulator = process.env.FIRESTORE_EMULATOR_HOST ? describe : describe.skip;

const today = new Date();
const currentAnchor = new Date(today.getFullYear(), today.getMonth(), 1);
const dateOnly = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const makeDocument = (months: number) => ({
  data: Array.from({ length: months }, () => ({
    inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
    extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
  })),
  fixed: [],
  varExp: {
    grocBudg: Array(months).fill(100), grocSpent: Array(months).fill(0),
    entBudg: Array(months).fill(100), entSpent: Array(months).fill(0),
  },
  transactions: { groc: {}, ent: {}, extra: {} },
  autoRollover: false,
  startDate: dateOnly(currentAnchor),
  salaryDay: 1,
  savingsStartIndex: 0,
});

function makeCandidate() {
  const original = makeDocument(60);
  const emptyMonths = () => Array.from({ length: 60 }, () => []);
  const plan: RollingWindowPlan = {
    ...original,
    windowStartOffset: 0,
    transactions: { groc: emptyMonths(), ent: emptyMonths(), extra: emptyMonths() },
  };
  const result = extendRollingFuture(plan, 0, currentAnchor);
  if (result.status !== 'extended') throw new Error('Expected extended plan');
  return {
    ...original, ...result.plan, schemaVersion: 1 as const,
    transactions: { groc: {}, ent: {}, extra: {} },
  };
}

describeEmulator('atomic rolling migration', () => {
  let environment: RulesTestEnvironment;
  let app: FirebaseApp;
  let db: Firestore;
  let appIndex = 0;

  beforeAll(async () => {
    environment = await initializeTestEnvironment({
      projectId: 'demo-budgetplanner',
      firestore: { rules: readFileSync(resolve('firestore.rules'), 'utf8') },
    });
  });
  beforeEach(async () => {
    await environment.clearFirestore();
    const endpoint = process.env.FIRESTORE_EMULATOR_HOST;
    if (!endpoint) throw new Error('Firestore emulator is required');
    const url = new URL(`http://${endpoint}`);
    app = initializeApp({ projectId: 'demo-budgetplanner' }, `rolling-migration-${appIndex++}`);
    db = getFirestore(app);
    connectFirestoreEmulator(db, url.hostname, Number(url.port), { mockUserToken: { sub: 'owner' } });
    vi.resetAllMocks();
    mocks.backup.mockImplementation(async () => {
      const response = await fetch(`http://${endpoint}/v1/projects/demo-budgetplanner/databases/(default)/documents/users/owner/financial/data`, {
        headers: { Authorization: 'Bearer owner' },
      });
      if (!response.ok) throw new Error(`Emulator backup failed (${response.status})`);
      return response.text();
    });
  });
  afterEach(async () => { await deleteApp(app); });
  afterAll(async () => { await environment?.cleanup(); });

  it('requires confirmation, then migrates atomically and blocks legacy writes', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(legacy, makeDocument(60));
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = makeCandidate();
    await expect(commitRollingMigration(db, 'owner', prepared, candidate, false)).rejects.toThrow(/confirm/i);
    expect((await getDoc(legacy)).exists()).toBe(true);
    expect((await getDoc(rolling)).exists()).toBe(false);
    await commitRollingMigration(db, 'owner', prepared, candidate, true);
    expect((await getDoc(legacy)).exists()).toBe(false);
    expect((await getDoc(rolling)).data()).toMatchObject(candidate);
    await expect(setDoc(legacy, makeDocument(60))).rejects.toThrow();
  });

  it('atomically saves a candidate constructed from the backed-up raw document', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = {
      ...makeDocument(60),
      transactions: { groc: { '1': [{ amt: 25, ts: '2026-01-01', compensation: null }] }, ent: {}, extra: {} },
    };
    Object.assign(original.data[1], { saveBonus: null, baseSalary: null, monthLocked: null });
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const result = buildRollingMigrationCandidate(prepared.source.data(), today);
    if (result.status !== 'ready') throw new Error(`Unexpected migration status: ${result.status}`);
    await commitRollingMigration(db, 'owner', prepared, result.plan, true);
    const saved = (await getDoc(rolling)).data();
    expect(saved?.data[1]).toEqual(original.data[1]);
    expect(saved?.transactions).toEqual(original.transactions);
    expect((await getDoc(legacy)).exists()).toBe(false);
  });

  it('commits only the confirmed projection adjustments and preserves saved months', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = {
      ...makeDocument(60),
      fixed: [{ id: 1, name: 'Rent', amts: Array(60).fill(0), spent: Array(60).fill(false) }],
    };
    original.data.forEach(month => Object.assign(month, { inc: 200, save: 0, defSave: 0 }));
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const recurrence = { startMonth: currentAnchor.getFullYear() * 12 + currentAnchor.getMonth() + 60, interval: 1 as const, endMonth: null, amount: 100 };
    const adjustments = [{ monthOffset: 60, income: 500, groceries: 100, entertainment: 100 }];
    const result = buildRollingMigrationCandidate(prepared.source.data(), today, { 0: recurrence }, adjustments);
    if (result.status !== 'ready') throw new Error(`Unexpected migration status: ${result.status}`);
    const changed = structuredClone(result.plan);
    changed.data[59].inc = 999;
    await expect(commitRollingMigration(db, 'owner', prepared, changed, true, adjustments)).rejects.toThrow(/preserv/i);
    await expect(commitRollingMigration(db, 'owner', prepared, result.plan, true)).rejects.toThrow(/review/i);
    expect((await getDoc(legacy)).data()).toEqual(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
    await commitRollingMigration(db, 'owner', prepared, result.plan, true, adjustments);
    const saved = (await getDoc(rolling)).data();
    expect(saved?.data[59]).toEqual(original.data[59]);
    expect(saved?.data[60].inc).toBe(500);
  });

  it('atomically saves a constructed candidate after trimming history', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = {
      ...makeDocument(60),
      transactions: { groc: { '0': [{ amt: 10, ts: 'old' }], '1': [{ amt: 25, ts: 'keep' }] }, ent: {}, extra: {} },
    };
    original.startDate = dateOnly(new Date(today.getFullYear(), today.getMonth() - 6, 1));
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    Object.assign(original.data[1], { saveBonus: null });
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const result = buildRollingMigrationCandidate(prepared.source.data(), today);
    if (result.status !== 'ready') throw new Error(`Unexpected migration status: ${result.status}`);
    await commitRollingMigration(db, 'owner', prepared, result.plan, true);
    const saved = (await getDoc(rolling)).data();
    expect(saved?.windowStartOffset).toBe(1);
    expect(saved?.data[0]).toMatchObject({ ...original.data[1], prev: 800, saveBonus: null });
    expect(saved?.transactions.groc).toEqual({ '0': original.transactions.groc['1'] });
    expect((await getDoc(legacy)).exists()).toBe(false);
  });

  it('commits only the confirmed reviewed rollover candidate and preserves recorded spending', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = {
      ...makeDocument(60),
      transactions: { groc: { '1': [{ amt: 75, ts: 'preserved' }] }, ent: {}, extra: {} },
    };
    original.startDate = dateOnly(new Date(today.getFullYear(), today.getMonth() - 6, 1));
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    original.varExp.grocSpent[0] = 50;
    original.varExp.grocSpent[1] = 75;
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const choices = [{ currentIdx: 0, choice: 'carryToSavings' as const }];
    const result = buildReviewedRollingMigrationCandidate(prepared.source.data(), today, choices);
    if (result.status !== 'ready') throw new Error(`Unexpected migration status: ${result.status}`);
    const changed = structuredClone(result.plan);
    changed.data[0].rolloverIncome = 999;
    await expect(commitReviewedRollingMigration(db, 'owner', prepared, result.plan, choices, false)).rejects.toThrow(/confirm/i);
    await expect(commitReviewedRollingMigration(db, 'owner', prepared, changed, choices, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(legacy)).data()).toEqual(original);
    expect((await getDoc(rolling)).exists()).toBe(false);

    await commitReviewedRollingMigration(db, 'owner', prepared, result.plan, choices, true);
    const saved = (await getDoc(rolling)).data();
    expect(saved?.data[0].rolloverIncome).toBe(50);
    expect(saved?.varExp.grocSpent[0]).toBe(75);
    expect(saved?.transactions.groc).toEqual({ '0': original.transactions.groc['1'] });
    expect((await getDoc(legacy)).exists()).toBe(false);
  });

  it('rejects reviewed rollover migration when the backed-up plan changes', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = makeDocument(60);
    original.startDate = dateOnly(new Date(today.getFullYear(), today.getMonth() - 6, 1));
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    original.varExp.grocSpent[0] = 50;
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const choices = [{ currentIdx: 0, choice: 'carryToSavings' as const }];
    const result = buildReviewedRollingMigrationCandidate(prepared.source.data(), today, choices);
    if (result.status !== 'ready') throw new Error(`Unexpected migration status: ${result.status}`);
    const changed = structuredClone(original);
    changed.varExp.grocSpent[1] = 25;
    await setDoc(legacy, changed);
    await expect(commitReviewedRollingMigration(db, 'owner', prepared, result.plan, choices, true))
      .rejects.toThrow(/changed/i);
    expect((await getDoc(legacy)).data()).toEqual(changed);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('refuses to migrate when the prepared backup is replaced', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = makeDocument(60);
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const tampered = { ...prepared, backupJson: '{}' };
    await expect(commitRollingMigration(db, 'owner', tampered, makeCandidate(), true)).rejects.toThrow(/backup/i);
    expect((await getDoc(legacy)).data()).toEqual(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('migrates an expired plan only when recovery matches its backup and confirmed balance', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = {
      ...makeDocument(60),
      transactions: { groc: { '59': [{ amt: 25, ts: 'saved', compensation: null }] }, ent: {}, extra: {} },
    };
    original.startDate = dateOnly(new Date(today.getFullYear(), today.getMonth() - 62, 1));
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    original.data.forEach(month => Object.assign(month, { monthLocked: true }));
    Object.assign(original.data[59], { saveBonus: null });
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const result = buildExpiredMigrationCandidate(prepared.source.data(), today, 500);
    if (result.status !== 'ready') throw new Error(`Unexpected recovery status: ${result.status}`);
    const tampered = structuredClone(result.plan);
    tampered.data[2].inc = 1200;

    await expect(commitExpiredRollingMigration(db, 'owner', prepared, result.plan, 500, false)).rejects.toThrow(/confirm/i);
    await expect(commitExpiredRollingMigration(db, 'owner', prepared, result.plan, 600, true)).rejects.toThrow(/preserv/i);
    await expect(commitExpiredRollingMigration(db, 'owner', prepared, tampered, 500, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(legacy)).data()).toEqual(original);
    expect((await getDoc(rolling)).exists()).toBe(false);

    await commitExpiredRollingMigration(db, 'owner', prepared, result.plan, 500, true);
    const saved = (await getDoc(rolling)).data();
    expect(saved?.data[2]).toEqual(original.data[59]);
    expect(saved?.data[3].untracked).toBe(true);
    expect(saved?.data[5]).toMatchObject({ prev: 500, prevManual: true });
    expect(saved?.transactions.groc['2']).toEqual(original.transactions.groc['59']);
    expect((await getDoc(legacy)).exists()).toBe(false);
  });

  it('commits an expired rollover review without adding it to the confirmed opening balance', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = {
      ...makeDocument(60),
      transactions: { groc: { '59': [{ amt: 50, ts: 'preserved' }] }, ent: {}, extra: {} },
    };
    original.startDate = dateOnly(new Date(today.getFullYear(), today.getMonth() - 62, 1));
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    original.varExp.grocSpent[59] = 50;
    original.data.forEach(month => Object.assign(month, { monthLocked: true }));
    Object.assign(original.data[59], { monthLocked: false });
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const choices = [{ currentIdx: 59, choice: 'openingBalance' as const }];
    const result = buildReviewedExpiredMigrationCandidate(prepared.source.data(), today, 500, choices);
    if (result.status !== 'ready') throw new Error(`Unexpected recovery status: ${result.status}`);
    await expect(commitReviewedExpiredRollingMigration(db, 'owner', prepared, result.plan, 600, choices, true))
      .rejects.toThrow(/preserv/i);
    expect((await getDoc(legacy)).data()).toEqual(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
    await commitReviewedExpiredRollingMigration(db, 'owner', prepared, result.plan, 500, choices, true);
    const saved = (await getDoc(rolling)).data();
    expect(saved?.data[5]).toMatchObject({ prev: 500, prevManual: true });
    expect(saved?.transactions.groc).toEqual({ '2': [{ amt: 50, ts: 'preserved' }] });
    expect((await getDoc(legacy)).exists()).toBe(false);
  });

  it('does not migrate if the source changed after backup, even without updatedAt', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(legacy, makeDocument(60));
    const prepared = await prepareRollingMigration(db, 'owner');
    const changed = makeDocument(60);
    changed.data[0].inc = 1200;
    await setDoc(legacy, changed);
    await expect(commitRollingMigration(db, 'owner', prepared, makeCandidate(), true))
      .rejects.toThrow(/changed/i);
    expect((await getDoc(legacy)).data()).toMatchObject(changed);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('refuses backup if the source changes while it is being exported', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    await setDoc(legacy, makeDocument(60));
    mocks.backup.mockImplementation(async () => {
      const changed = makeDocument(60);
      changed.data[0].inc = 1200;
      await setDoc(legacy, changed);
      return JSON.stringify({
        name: 'projects/demo-budgetplanner/databases/(default)/documents/users/owner/financial/data',
        fields: {},
      });
    });
    await expect(prepareRollingMigration(db, 'owner')).rejects.toThrow(/changed/i);
    expect((await getDoc(legacy)).data()?.data[0].inc).toBe(1200);
  });

  it('refuses a backup whose contents differ from the unchanged source document', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = makeDocument(60);
    await setDoc(legacy, original);
    const backup = mocks.backup.getMockImplementation();
    if (!backup) throw new Error('Expected emulator backup implementation');
    mocks.backup.mockImplementation(async () => {
      const document = JSON.parse(await backup());
      document.fields.autoRollover.booleanValue = true;
      return JSON.stringify(document);
    });

    await expect(prepareRollingMigration(db, 'owner')).rejects.toThrow(/backup/i);
    expect((await getDoc(legacy)).data()).toEqual(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('accepts a matching backup with nested transactions and a precise timestamp', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const original = {
      ...makeDocument(60),
      transactions: {
        groc: { '0': [{ amt: 25.75, ts: '2026-01-01', compensation: { source: 'save', amount: 0.75 } }] },
        ent: {}, extra: {},
      },
      updatedAt: new Timestamp(1798224000, 123456000),
    };
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    expect(prepared.source.data()).toEqual(original);
    expect(JSON.parse(prepared.backupJson).fields.updatedAt.timestampValue).toContain('.123456');
  });

  it('does not overwrite a pre-existing document at the rolling path', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(legacy, makeDocument(60));
    await setDoc(rolling, { existing: 'do not overwrite' });
    await expect(prepareRollingMigration(db, 'owner')).rejects.toThrow(/already exists/i);
    expect((await getDoc(rolling)).data()).toEqual({ existing: 'do not overwrite' });
    expect((await getDoc(legacy)).exists()).toBe(true);
  });

  it('does not overwrite a rolling document created after backup', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(legacy, makeDocument(60));
    const prepared = await prepareRollingMigration(db, 'owner');
    await setDoc(rolling, { existing: 'newer data' });
    const candidate = makeCandidate();
    await expect(commitRollingMigration(db, 'owner', prepared, candidate, true)).rejects.toThrow(/already exists/i);
    expect((await getDoc(rolling)).data()).toEqual({ existing: 'newer data' });
    expect((await getDoc(legacy)).exists()).toBe(true);
  });

  it.each(['document', 'month'])('refuses to delete a source containing unknown %s fields', async location => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = makeDocument(60);
    if (location === 'document') Object.assign(original, { unknownField: [1, 2, 3] });
    else Object.assign(original.data[0], { unknownField: 42 });
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = makeCandidate();
    await expect(commitRollingMigration(db, 'owner', prepared, candidate, true)).rejects.toThrow(/unsupported/i);
    expect((await getDoc(legacy)).data()).toMatchObject(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('refuses to migrate when the candidate changes a saved historical value', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = makeDocument(60);
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = makeCandidate();
    candidate.data[15].inc = 5000;
    await expect(commitRollingMigration(db, 'owner', prepared, candidate, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(legacy)).data()).toMatchObject(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it.each([
    ['baseSalary', 1200],
    ['saveBonus', 25],
    ['grocExtra', 25],
    ['entExtra', 25],
    ['saveExtra', 25],
    ['rolloverIncome', 25],
    ['salarySavingsDraw', 25],
    ['monthLocked', true],
    ['entBudgLocked', true],
  ])('refuses to introduce an absent %s value into a retained month', async (field, value) => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = makeDocument(60);
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = makeCandidate();
    Object.assign(candidate.data[15], { [field]: value });

    await expect(commitRollingMigration(db, 'owner', prepared, candidate, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(legacy)).data()).toEqual(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('accepts equivalent default values for missing optional amounts', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(legacy, makeDocument(60));
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = makeCandidate();
    Object.assign(candidate.data[15], {
      saveBonus: 0, grocExtra: 0, entExtra: 0, saveExtra: 0, salarySavingsDraw: 0,
    });

    await commitRollingMigration(db, 'owner', prepared, candidate, true);
    expect((await getDoc(rolling)).data()?.data[15]).toEqual(candidate.data[15]);
    expect((await getDoc(legacy)).exists()).toBe(false);
  });

  it('preserves explicit null values in saved optional fields', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = makeDocument(60);
    const fields = { baseSalary: null, saveBonus: null, rolloverIncome: null, monthLocked: null };
    Object.assign(original.data[15], fields);
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = makeCandidate();
    Object.assign(candidate.data[15], fields);

    await commitRollingMigration(db, 'owner', prepared, candidate, true);
    expect((await getDoc(rolling)).data()?.data[15]).toEqual(original.data[15]);
    expect((await getDoc(legacy)).exists()).toBe(false);
  });

  it('refuses to migrate when the candidate omits a saved transaction', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const original = {
      ...makeDocument(60),
      transactions: { groc: { '59': [{ amt: 25, ts: '2026-01-01' }] }, ent: {}, extra: {} },
    };
    await setDoc(legacy, original);
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = makeCandidate();
    await expect(commitRollingMigration(db, 'owner', prepared, candidate, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(legacy)).data()).toMatchObject(original);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('refuses a candidate containing transactions beyond the new plan range', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(legacy, makeDocument(60));
    const prepared = await prepareRollingMigration(db, 'owner');
    const candidate = {
      ...makeCandidate(),
      transactions: { groc: { '99': [{ amt: 25, ts: '2026-01-01' }] }, ent: {}, extra: {} },
    };
    await expect(commitRollingMigration(db, 'owner', prepared, candidate, true)).rejects.toThrow(/transaction/i);
    expect((await getDoc(legacy)).exists()).toBe(true);
    expect((await getDoc(rolling)).exists()).toBe(false);
  });

  it('saves an edited rolling plan only against its loaded server snapshot', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const initial = makeCandidate();
    await setDoc(ref, initial);
    const snapshot = await readRollingPlan(db, 'owner');
    const changed = structuredClone(initial);
    changed.data[0].inc = 1200;

    const updatedSnapshot = await saveRollingPlan(db, 'owner', snapshot, changed);
    expect((await getDoc(ref)).data()?.data[0].inc).toBe(1200);
    await expect(saveRollingPlan(db, 'owner', snapshot, initial)).rejects.toThrow(/changed/i);
    expect((await getDoc(ref)).data()?.data[0].inc).toBe(1200);
    const changedAgain = structuredClone(changed);
    changedAgain.data[0].inc = 1300;
    await saveRollingPlan(db, 'owner', updatedSnapshot, changedAgain);
    expect((await getDoc(ref)).data()?.data[0].inc).toBe(1300);
  });

  it('resets to a fresh rolling plan only with confirmation and an unchanged snapshot', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const initial = makeCandidate();
    await setDoc(ref, initial);
    const snapshot = await readRollingPlan(db, 'owner');
    await expect(resetRollingPlan(db, 'owner', snapshot, 31, false)).rejects.toThrow(/confirm/i);
    await expect(resetRollingPlan(db, 'owner', snapshot, 32, true)).rejects.toThrow(/salary day/i);
    expect((await getDoc(ref)).data()).toEqual(initial);
    const reset = await resetRollingPlan(db, 'owner', snapshot, 31, true);
    expect(reset.data()).toMatchObject({
      schemaVersion: 1, salaryDay: 31, windowStartOffset: 0, savingsStartIndex: 0,
      fixed: [], autoRollover: false, transactions: { groc: {}, ent: {}, extra: {} },
    });
    expect(reset.data().data).toHaveLength(61);
    expect(reset.data().data.every((month: { inc: number; save: number }) => month.inc === 0 && month.save === 0)).toBe(true);
    const dates = generateMonths(2, new Date(`${reset.data().startDate}T00:00:00`), 0, 31);
    expect(dates[0].date.getTime()).toBeLessThanOrEqual(Date.now());
    expect(dates[1].date.getTime()).toBeGreaterThan(Date.now());
    await expect(resetRollingPlan(db, 'owner', snapshot, 25, true)).rejects.toThrow(/changed/i);
    await expect(setDoc(legacy, makeDocument(60))).rejects.toThrow();
  });

  it('atomically advances the saved window without overwriting a concurrent change', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const anchor = new Date(today.getFullYear(), today.getMonth() - 7, 1);
    const legacy = makeDocument(60);
    legacy.startDate = dateOnly(anchor);
    legacy.varExp.grocSpent.fill(100);
    legacy.varExp.entSpent.fill(100);
    const built = buildRollingMigrationCandidate(legacy, anchor);
    if (built.status !== 'ready') throw new Error('Expected initial rolling plan');
    await setDoc(ref, built.plan);
    const snapshot = await readRollingPlan(db, 'owner');
    const changed = structuredClone(built.plan);
    changed.data[10].inc = 1200;
    await setDoc(ref, changed);
    await expect(advanceRollingPlan(db, 'owner', snapshot)).rejects.toThrow(/changed/i);
    expect((await getDoc(ref)).data()).toEqual(changed);

    const fresh = await readRollingPlan(db, 'owner');
    const advanced = await advanceRollingPlan(db, 'owner', fresh);
    expect(advanced.status).toBe('advanced');
    expect((await getDoc(ref)).data()?.windowStartOffset).toBe(2);
    expect((await getDoc(ref)).data()?.data[8].inc).toBe(1200);
    expect((await getDoc(ref)).data()?.data).toHaveLength(66);
  });

  it('does not write an advancement that requires rollover review', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const anchor = new Date(today.getFullYear(), today.getMonth() - 7, 1);
    const legacy = makeDocument(60);
    legacy.startDate = dateOnly(anchor);
    legacy.varExp.grocSpent.fill(100);
    legacy.varExp.entSpent.fill(100);
    legacy.varExp.grocSpent[0] = 50;
    const built = buildRollingMigrationCandidate(legacy, anchor);
    if (built.status !== 'ready') throw new Error('Expected initial rolling plan');
    await setDoc(ref, built.plan);
    const snapshot = await readRollingPlan(db, 'owner');
    expect((await advanceRollingPlan(db, 'owner', snapshot)).status).toBe('rollover-review');
    expect((await getDoc(ref)).data()).toEqual(built.plan);
  });

  it('only advances a reviewed shortfall against the same snapshot and exact adjustments', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const anchor = new Date(today.getFullYear(), today.getMonth() - 7, 1);
    const legacy = makeDocument(60);
    legacy.startDate = dateOnly(anchor);
    legacy.varExp.grocSpent.fill(100);
    legacy.varExp.entSpent.fill(100);
    legacy.data.forEach(month => Object.assign(month, { inc: 200, save: 0, defSave: 0 }));
    const built = buildRollingMigrationCandidate(legacy, anchor);
    if (built.status !== 'ready') throw new Error('Expected initial rolling plan');
    built.plan.fixed.push({
      id: 1, name: 'Rent', amts: Array(61).fill(0), spent: Array(61).fill(false),
      recurrence: { startMonth: anchor.getFullYear() * 12 + anchor.getMonth() + 61, interval: 1, endMonth: null, amount: 100 },
    });
    await setDoc(ref, built.plan);
    const snapshot = await readRollingPlan(db, 'owner');
    const pending = buildRollingAdvancementCandidate(snapshot.data(), today);
    if (pending.status !== 'budget-review') throw new Error('Expected shortfall');
    const adjustments = [{ monthOffset: pending.monthOffset, income: 500, groceries: 100, entertainment: 100 }];
    const reviewed = buildRollingAdvancementCandidate(snapshot.data(), today, adjustments);
    if (reviewed.status !== 'ready') throw new Error('Expected reviewed advancement');
    const tampered = structuredClone(reviewed.plan);
    tampered.data[0].inc = 999;
    await expect(advanceReviewedRollingPlan(db, 'owner', snapshot, reviewed.plan, [], false, adjustments)).rejects.toThrow(/confirm/i);
    await expect(advanceReviewedRollingPlan(db, 'owner', snapshot, tampered, [], true, adjustments)).rejects.toThrow(/preserv/i);
    await expect(advanceReviewedRollingPlan(db, 'owner', snapshot, reviewed.plan, [], true, [])).rejects.toThrow(/review/i);
    expect((await getDoc(ref)).data()).toEqual(built.plan);
    const result = await advanceReviewedRollingPlan(db, 'owner', snapshot, reviewed.plan, [], true, adjustments);
    expect(result.data().data[pending.monthOffset - result.data().windowStartOffset].inc).toBe(500);
  });

  it('commits recovery adjustments only with the confirmed opening balance', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const anchor = new Date(today.getFullYear(), today.getMonth() - 63, 1);
    const legacy = makeDocument(60);
    legacy.startDate = dateOnly(anchor);
    legacy.varExp.grocSpent.fill(100);
    legacy.varExp.entSpent.fill(100);
    const built = buildRollingMigrationCandidate(legacy, anchor);
    if (built.status !== 'ready') throw new Error('Expected initial rolling plan');
    built.plan.data.forEach(month => { month.monthLocked = true; });
    built.plan.fixed.push({
      id: 1, name: 'Rent', amts: Array(61).fill(0), spent: Array(61).fill(false),
      recurrence: { startMonth: anchor.getFullYear() * 12 + anchor.getMonth() + 63, interval: 1, endMonth: null, amount: 2000 },
    });
    await setDoc(ref, built.plan);
    const snapshot = await readRollingPlan(db, 'owner');
    const pending = buildRollingRecoveryCandidate(snapshot.data(), today, 500);
    if (pending.status !== 'budget-review') throw new Error('Expected shortfall');
    const adjustments = [{ monthOffset: pending.monthOffset, income: 2500, groceries: 100, entertainment: 100 }];
    const reviewed = buildRollingRecoveryCandidate(snapshot.data(), today, 500, adjustments);
    if (reviewed.status !== 'ready') throw new Error('Expected reviewed recovery');
    await expect(recoverRollingPlan(db, 'owner', snapshot, reviewed.plan, 600, [], true, adjustments)).rejects.toThrow(/preserv/i);
    const result = await recoverRollingPlan(db, 'owner', snapshot, reviewed.plan, 500, [], true, adjustments);
    expect(result.data().data[5]).toMatchObject({ inc: 2500, prev: 500, prevManual: true });
  });

  it('only advances a reviewed rollover when the confirmed candidate and snapshot still match', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const anchor = new Date(today.getFullYear(), today.getMonth() - 7, 1);
    const legacy = makeDocument(60);
    legacy.startDate = dateOnly(anchor);
    legacy.varExp.grocSpent.fill(100);
    legacy.varExp.entSpent.fill(100);
    legacy.varExp.grocSpent[0] = 50;
    const built = buildRollingMigrationCandidate(legacy, anchor);
    if (built.status !== 'ready') throw new Error('Expected initial rolling plan');
    await setDoc(ref, built.plan);
    const snapshot = await readRollingPlan(db, 'owner');
    const choices = [{ currentIdx: 0, choice: 'carryToSavings' as const }];
    const reviewed = buildReviewedRollingAdvancementCandidate(snapshot.data(), today, choices);
    if (reviewed.status !== 'ready') throw new Error('Expected reviewed advancement');
    const tampered = structuredClone(reviewed.plan);
    tampered.data[0].inc = 1200;
    await expect(advanceReviewedRollingPlan(db, 'owner', snapshot, reviewed.plan, choices, false)).rejects.toThrow(/confirm/i);
    await expect(advanceReviewedRollingPlan(db, 'owner', snapshot, tampered, choices, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(ref)).data()).toEqual(built.plan);

    const result = await advanceReviewedRollingPlan(db, 'owner', snapshot, reviewed.plan, choices, true);
    expect(result.data().windowStartOffset).toBe(2);
    expect(result.data().data[0].prev).toBe(reviewed.plan.data[0].prev);
  });

  it('recovers an expired rolling plan only with the confirmed opening balance and current snapshot', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const anchor = new Date(today.getFullYear(), today.getMonth() - 63, 1);
    const legacy = makeDocument(60);
    legacy.startDate = dateOnly(anchor);
    legacy.varExp.grocSpent.fill(100);
    legacy.varExp.entSpent.fill(100);
    const built = buildRollingMigrationCandidate(legacy, anchor);
    if (built.status !== 'ready') throw new Error('Expected initial rolling plan');
    built.plan.data.forEach(month => { month.monthLocked = true; });
    built.plan.data[60].monthLocked = false;
    built.plan.varExp.grocSpent[60] = 50;
    built.plan.varExp.entSpent[60] = 100;
    built.plan.transactions.groc = { '60': [{ amt: 50, ts: 'preserved' }] };
    await setDoc(ref, built.plan);
    const snapshot = await readRollingPlan(db, 'owner');
    const choices = [{ currentIdx: 60, choice: 'openingBalance' as const }];
    const reviewed = buildReviewedExpiredRollingRecoveryCandidate(snapshot.data(), today, 500, choices);
    if (reviewed.status !== 'ready') throw new Error(`Unexpected recovery status: ${reviewed.status}`);
    await expect(recoverRollingPlan(db, 'owner', snapshot, reviewed.plan, 500, choices, false)).rejects.toThrow(/confirm/i);
    await expect(recoverRollingPlan(db, 'owner', snapshot, reviewed.plan, 600, choices, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(ref)).data()).toEqual(built.plan);
    const result = await recoverRollingPlan(db, 'owner', snapshot, reviewed.plan, 500, choices, true);
    expect(result.data().data[5]).toMatchObject({ prev: 500, prevManual: true });
    expect(result.data().transactions.groc).toEqual({ '2': [{ amt: 50, ts: 'preserved' }] });
  });

  it('distinguishes an absent rolling plan from an unsupported saved plan', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    expect(await findRollingPlan(db, 'owner')).toBeNull();
    await setDoc(ref, { unsupported: true });
    await expect(findRollingPlan(db, 'owner')).rejects.toThrow(/unsupported|invalid/i);
    await setDoc(ref, makeCandidate());
    expect((await findRollingPlan(db, 'owner'))?.data()).toEqual(makeCandidate());
  });

  it('creates a new rolling plan only when neither financial document exists', async () => {
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    const initial = makeCandidate();
    await setDoc(legacy, makeDocument(60));
    await expect(createRollingPlan(db, 'owner', initial)).rejects.toThrow(/already|existing/i);
    expect((await getDoc(rolling)).exists()).toBe(false);
    await deleteDoc(legacy);
    const snapshot = await createRollingPlan(db, 'owner', initial);
    expect(snapshot.data()).toMatchObject(initial);
    await expect(createRollingPlan(db, 'owner', initial)).rejects.toThrow(/already|existing/i);
    expect((await getDoc(rolling)).data()).toMatchObject(initial);
  });

  it('does not create a new plan containing fabricated untracked history', async () => {
    const initial = makeCandidate();
    Object.assign(initial.data[0], { untracked: true });
    await expect(createRollingPlan(db, 'owner', initial)).rejects.toThrow(/new|untracked/i);
    expect((await getDoc(doc(db, 'users', 'owner', 'financial', 'rolling'))).exists()).toBe(false);
  });

  it('does not overwrite unsupported rolling data or shift the saved window during an ordinary save', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const initial = makeCandidate();
    await setDoc(ref, { ...initial, unknownField: { keep: true } });
    await expect(readRollingPlan(db, 'owner')).rejects.toThrow(/unsupported/i);
    expect((await getDoc(ref)).data()?.unknownField).toEqual({ keep: true });

    await setDoc(ref, initial);
    const snapshot = await readRollingPlan(db, 'owner');
    await expect(saveRollingPlan(db, 'owner', snapshot, { ...initial, windowStartOffset: 1 }))
      .rejects.toThrow(/window/i);
    await expect(saveRollingPlan(db, 'owner', snapshot, { ...initial, startDate: '2026-01-01' }))
      .rejects.toThrow(/anchor/i);
    await expect(saveRollingPlan(db, 'owner', snapshot, { ...initial, savingsStartIndex: 2 }))
      .rejects.toThrow(/savings/i);
    expect((await getDoc(ref)).data()).toEqual(initial);
  });

  it('rejects a stale snapshot even if another writer restores the original values', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const initial = makeCandidate();
    await setDoc(ref, initial);
    const snapshot = await readRollingPlan(db, 'owner');
    const intermediate = structuredClone(initial);
    intermediate.data[0].inc = 1200;
    await setDoc(ref, intermediate);
    await setDoc(ref, initial);

    await expect(saveRollingPlan(db, 'owner', snapshot, intermediate)).rejects.toThrow(/changed/i);
    expect((await getDoc(ref)).data()).toEqual(initial);
  });

  it('does not recreate a rolling plan deleted after it was loaded', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const initial = makeCandidate();
    await setDoc(ref, initial);
    const snapshot = await readRollingPlan(db, 'owner');
    await environment.withSecurityRulesDisabled(async context => {
      await deleteDoc(doc(context.firestore(), 'users', 'owner', 'financial', 'rolling'));
    });
    await expect(saveRollingPlan(db, 'owner', snapshot, initial)).rejects.toThrow(/changed/i);
    expect((await getDoc(ref)).exists()).toBe(false);
  });

  it('keeps untracked periods read-only when saving a rolling plan', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const initial = makeCandidate();
    const untracked = {
      inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, rolloverProcessed: true, monthLocked: true,
      entBudgLocked: true, untracked: true,
    };
    initial.data[0] = untracked;
    initial.data[1].prevManual = true;
    initial.data[1].prev = 500;
    for (const key of ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'] as const) {
      initial.varExp[key][0] = 0;
    }
    await setDoc(ref, initial);
    const snapshot = await readRollingPlan(db, 'owner');

    const fabricatedIncome = structuredClone(initial);
    fabricatedIncome.data[0].inc = 100;
    await expect(saveRollingPlan(db, 'owner', snapshot, fabricatedIncome)).rejects.toThrow(/untracked/i);
    const removedMarker = structuredClone(initial);
    Object.assign(removedMarker.data[0], { untracked: false });
    await expect(saveRollingPlan(db, 'owner', snapshot, removedMarker)).rejects.toThrow(/untracked/i);
    const fabricatedTransaction = {
      ...initial,
      transactions: { ...initial.transactions, groc: { '0': [{ amt: 1, ts: '2026-01-01' }] } },
    };
    await expect(saveRollingPlan(db, 'owner', snapshot, fabricatedTransaction)).rejects.toThrow(/untracked/i);
    const fabricatedBudget = structuredClone(initial);
    fabricatedBudget.varExp.grocBudg[0] = 100;
    await expect(saveRollingPlan(db, 'owner', snapshot, fabricatedBudget)).rejects.toThrow(/untracked/i);
    const fabricatedExpense = {
      ...initial,
      fixed: [{
        id: 1, name: 'Bill', amts: [1, ...Array(60).fill(0)], spent: Array(61).fill(false),
        recurrence: { startMonth: 2026 * 12, interval: 1 as const, endMonth: null, amount: 1 },
      }],
    };
    await expect(saveRollingPlan(db, 'owner', snapshot, fabricatedExpense)).rejects.toThrow(/untracked/i);

    const changedTrackedMonth = structuredClone(initial);
    changedTrackedMonth.data[1].inc = 1200;
    await saveRollingPlan(db, 'owner', snapshot, changedTrackedMonth);
    expect((await getDoc(ref)).data()?.data[0]).toEqual(untracked);
    const missingOpeningBalance = structuredClone(initial);
    missingOpeningBalance.data[1].prevManual = false;
    missingOpeningBalance.data[1].prev = null;
    await setDoc(ref, missingOpeningBalance);
    await expect(readRollingPlan(db, 'owner')).rejects.toThrow(/untracked.*balance|balance.*untracked/i);
  });

  it('round-trips an expired recovery with saved history and read-only gaps', async () => {
    const anchor = new Date(today.getFullYear(), today.getMonth() - 62, 1);
    const original = makeDocument(60);
    original.startDate = dateOnly(anchor);
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    original.data.forEach(month => Object.assign(month, { monthLocked: true }));
    const source: RollingWindowPlan = {
      ...original,
      windowStartOffset: 0,
      transactions: {
        groc: Array.from({ length: 60 }, () => []),
        ent: Array.from({ length: 60 }, () => []),
        extra: Array.from({ length: 60 }, () => []),
      },
    };
    const result = recoverExpiredRollingPlan(source, anchor, today, 500);
    if (result.status !== 'recovered') throw new Error('Expected recovery');
    const serialize = <T>(months: T[][]) => Object.fromEntries(
      months.flatMap((entries, index) => entries.length ? [[String(index), entries]] : []),
    );
    const candidate = {
      ...original, ...result.plan, schemaVersion: 1 as const,
      transactions: {
        groc: serialize(result.plan.transactions.groc),
        ent: serialize(result.plan.transactions.ent),
        extra: serialize(result.plan.transactions.extra),
      },
    };
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(ref, candidate);
    const snapshot = await readRollingPlan(db, 'owner');
    expect(snapshot.data().data.slice(0, 5).map((month: { untracked?: boolean }) => Boolean(month.untracked)))
      .toEqual([false, false, false, true, true]);
    const edited = structuredClone(candidate);
    edited.data[5].inc = 1200;
    await saveRollingPlan(db, 'owner', snapshot, edited);
    expect((await getDoc(ref)).data()?.data[3].untracked).toBe(true);
  });

  it('rejects malformed rolling plans without overwriting the saved plan', async () => {
    const ref = doc(db, 'users', 'owner', 'financial', 'rolling');
    const initial = makeCandidate();
    await setDoc(ref, initial);
    const snapshot = await readRollingPlan(db, 'owner');
    const malformed = structuredClone(initial);
    malformed.varExp.grocBudg.pop();
    await expect(saveRollingPlan(db, 'owner', snapshot, malformed)).rejects.toThrow(/invalid/i);
    const unsupported = { ...initial, unsupported: true };
    await expect(saveRollingPlan(db, 'owner', snapshot, unsupported))
      .rejects.toThrow(/unsupported/i);
    const outOfRange = {
      ...initial,
      transactions: { ...initial.transactions, groc: { '99': [{ amt: 10, ts: '2026-01-01' }] } },
    };
    await expect(saveRollingPlan(db, 'owner', snapshot, outOfRange)).rejects.toThrow(/transaction/i);
    expect((await getDoc(ref)).data()).toEqual(initial);
  });

  it('preserves rebased savings and retained history when the window trims old months', async () => {
    const anchor = new Date(today.getFullYear(), today.getMonth() - 6, 1);
    const original = makeDocument(60);
    original.startDate = dateOnly(anchor);
    original.varExp.grocSpent.fill(100);
    original.varExp.entSpent.fill(100);
    Object.assign(original.data[1], { monthLocked: true });
    const tx = { amt: 25, ts: '2026-01-01' };
    const legacy = doc(db, 'users', 'owner', 'financial', 'data');
    const rolling = doc(db, 'users', 'owner', 'financial', 'rolling');
    await setDoc(legacy, { ...original, transactions: { groc: { '1': [tx] }, ent: {}, extra: {} } });
    const prepared = await prepareRollingMigration(db, 'owner');
    const source: RollingWindowPlan = {
      ...original,
      windowStartOffset: 0,
      transactions: {
        groc: Array.from({ length: 60 }, (_, i) => i === 1 ? [tx] : []),
        ent: Array.from({ length: 60 }, () => []),
        extra: Array.from({ length: 60 }, () => []),
      },
    };
    const trimmed = trimRollingHistory(source, 6);
    if (trimmed.status !== 'trimmed') throw new Error('Expected trimmed plan');
    const extended = extendRollingFuture(trimmed.plan, trimmed.activeIndex, anchor);
    if (extended.status !== 'extended') throw new Error('Expected extended plan');
    const candidate = {
      ...original,
      ...extended.plan,
      schemaVersion: 1 as const,
      transactions: { groc: { '0': [tx] }, ent: {}, extra: {} },
    };
    const wrongOpening = structuredClone(candidate);
    wrongOpening.data[0].prev = 0;
    await expect(commitRollingMigration(db, 'owner', prepared, wrongOpening, true)).rejects.toThrow(/preserv/i);
    const missingLock = structuredClone(candidate);
    missingLock.data[0].monthLocked = false;
    await expect(commitRollingMigration(db, 'owner', prepared, missingLock, true)).rejects.toThrow(/preserv/i);
    const addedIncome = structuredClone(candidate);
    addedIncome.data[0].rolloverIncome = 25;
    await expect(commitRollingMigration(db, 'owner', prepared, addedIncome, true)).rejects.toThrow(/preserv/i);
    const missingTransaction = { ...candidate, transactions: { ...candidate.transactions, groc: {} } };
    await expect(commitRollingMigration(db, 'owner', prepared, missingTransaction, true)).rejects.toThrow(/preserv/i);
    const changedFutureBudget = structuredClone(candidate);
    changedFutureBudget.varExp.grocBudg[59] += 1;
    await expect(commitRollingMigration(db, 'owner', prepared, changedFutureBudget, true)).rejects.toThrow(/preserv/i);
    const changedFutureSavings = structuredClone(candidate);
    changedFutureSavings.data[59].save += 1;
    await expect(commitRollingMigration(db, 'owner', prepared, changedFutureSavings, true)).rejects.toThrow(/preserv/i);
    const addedFutureTransaction = {
      ...candidate,
      transactions: { ...candidate.transactions, ent: { '59': [tx] } },
    };
    await expect(commitRollingMigration(db, 'owner', prepared, addedFutureTransaction, true)).rejects.toThrow(/preserv/i);
    expect((await getDoc(legacy)).exists()).toBe(true);
    expect((await getDoc(rolling)).exists()).toBe(false);
    await commitRollingMigration(db, 'owner', prepared, candidate, true);
    expect((await getDoc(legacy)).exists()).toBe(false);
    const saved = (await getDoc(rolling)).data();
    expect(saved?.windowStartOffset).toBe(1);
    expect(saved?.data[0].prev).toBe(800);
    expect(saved?.transactions.groc['0']).toEqual([tx]);
  });
});
