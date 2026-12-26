import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, setDoc, Timestamp } from 'firebase/firestore';

const enabled = process.env.ROLLING_EMULATOR_E2E === '1';
const projectId = 'demo-budgetplanner';
const password = 'emulator-only-password';

async function createAccount(request: APIRequestContext) {
  const email = `rolling-${randomUUID()}@example.invalid`;
  const response = await request.post('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo', {
    data: { email, password, returnSecureToken: true },
  });
  if (!response.ok()) throw new Error(`Could not create emulator account: ${response.status()}`);
  const body: { localId: string } = await response.json();
  return { email, uid: body.localId };
}

async function login(page: Page, email: string) {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') return route.continue();
    return route.abort();
  });
  await page.goto('/');
  await page.getByPlaceholder('you@example.com').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
}

function emulatorDb(uid: string) {
  const app = initializeApp({ projectId }, `e2e-${randomUUID()}`);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', 8089, { mockUserToken: { sub: uid } });
  return { app, db };
}

function rollingPlan(months: number, monthsAgo: number) {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - monthsAgo, 1);
  return {
    data: Array.from({ length: months }, () => ({
      inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
      extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
    })),
    fixed: [],
    varExp: {
      grocBudg: Array(months).fill(100), grocSpent: Array(months).fill(100),
      entBudg: Array(months).fill(100), entSpent: Array(months).fill(100),
    },
    transactions: { groc: { '2': [{ amt: 35, ts: 'preserve-me' }] }, ent: {}, extra: {} },
    autoRollover: false,
    startDate: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`,
    salaryDay: 1, savingsStartIndex: 0, windowStartOffset: 0, schemaVersion: 1, updatedAt: Timestamp.now(),
  };
}

test.describe('rolling plans with Firebase emulators', () => {
  test.skip(!enabled, 'Set ROLLING_EMULATOR_E2E=1 for the isolated emulator browser suite.');
  test.use({ actionTimeout: 10000, navigationTimeout: 20000 });

  test.beforeAll(() => {
    if (process.env.E2E_BASE_URL !== 'http://localhost:3011') {
      throw new Error('Emulator browser tests require the isolated local server on port 3011.');
    }
  });

  test('creates a new plan, then resets it with a new salary day', async ({ page, request }) => {
    const account = await createAccount(request);
    const { app, db } = emulatorDb(account.uid);
    try {
      await login(page, account.email);
      const setup = page.locator('.fixed.inset-0').filter({ has: page.getByRole('heading', { name: 'Financial Setup' }) });
      await expect(setup).toBeVisible();
      await setup.locator('input[type="number"]').fill('0');
      await setup.getByRole('button', { name: 'Next' }).click();
      await setup.locator('input[type="number"]').nth(0).fill('1000');
      await setup.locator('input[type="number"]').nth(1).fill('31');
      await setup.getByLabel('Apply to all months').check();
      await setup.getByRole('button', { name: 'Next' }).click();
      await setup.getByRole('button', { name: 'Next' }).click();
      await setup.getByRole('button', { name: 'Skip (No Fixed Expenses)' }).click();
      await setup.locator('input[type="number"]').nth(0).fill('800');
      await setup.locator('input[type="number"]').nth(1).fill('100');
      await setup.locator('input[type="number"]').nth(2).fill('100');
      await setup.getByLabel('Apply to all months').check();
      await setup.getByRole('button', { name: 'Complete Setup' }).click();
      await expect(setup).toBeHidden();
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const ref = doc(db, 'users', account.uid, 'financial', 'rolling');
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.salaryDay).toBe(31);
      await expect(page.getByLabel('Quick month select').locator('option')).toHaveCount(61);

      await page.getByRole('button', { name: 'Delete all' }).click();
      await page.getByRole('dialog', { name: 'Delete all data?' }).getByRole('button', { name: 'Confirm' }).click();
      const reset = page.getByRole('dialog', { name: 'Reset rolling plan' });
      await reset.getByLabel('New salary day').fill('12');
      await reset.getByRole('button', { name: 'Delete and start fresh' }).click();
      await expect(setup).toBeVisible();
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.salaryDay).toBe(12);
      const saved = (await getDocFromServer(ref)).data();
      expect(saved?.data).toHaveLength(61);
      expect(saved?.data.every((month: { inc: number }) => month.inc === 0)).toBe(true);
    } finally {
      await deleteApp(app);
    }
  });

  test('downloads a backup and migrates a legacy plan without losing retained data', async ({ page, request }) => {
    const account = await createAccount(request);
    const { app, db } = emulatorDb(account.uid);
    try {
      const now = new Date();
      const start = new Date(now.getFullYear(), now.getMonth() - 6, 1);
      const startDate = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`;
      const legacy = doc(db, 'users', account.uid, 'financial', 'data');
      await setDoc(legacy, {
        data: Array.from({ length: 60 }, () => ({
          inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
          extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
        })),
        fixed: [],
        varExp: {
          grocBudg: Array(60).fill(100), grocSpent: Array(60).fill(100),
          entBudg: Array(60).fill(100), entSpent: Array(60).fill(100),
        },
        transactions: { groc: { '1': [{ amt: 35, ts: 'preserve-me' }] }, ent: {}, extra: {} },
        autoRollover: false, startDate, salaryDay: 1, savingsStartIndex: 0,
      });
      await login(page, account.email);
      await page.getByRole('button', { name: 'Prepare migration' }).click();
      const confirmation = page.getByRole('dialog', { name: 'Back up before migration' });
      await expect(confirmation).toBeVisible();
      const download = page.waitForEvent('download');
      await confirmation.getByRole('button', { name: 'Download backup' }).click();
      expect((await download).suggestedFilename()).toMatch(/\.json$/);
      await confirmation.getByRole('checkbox').check();
      await confirmation.getByRole('button', { name: 'Confirm migration' }).click();
      await expect(page.getByRole('button', { name: 'Add Expense' })).toBeVisible();
      const rolling = (await getDocFromServer(doc(db, 'users', account.uid, 'financial', 'rolling'))).data();
      expect((await getDocFromServer(legacy)).exists()).toBe(false);
      expect(rolling?.windowStartOffset).toBe(1);
      expect(rolling?.data).toHaveLength(66);
      expect(rolling?.transactions.groc['0']).toEqual([{ amt: 35, ts: 'preserve-me' }]);
    } finally {
      await deleteApp(app);
    }
  });

  test('trims old history on login and after manual salary advancement', async ({ page, request }) => {
    const account = await createAccount(request);
    const { app, db } = emulatorDb(account.uid);
    try {
      const ref = doc(db, 'users', account.uid, 'financial', 'rolling');
      await setDoc(ref, rollingPlan(66, 6));
      await login(page, account.email);
      await expect(page.getByRole('button', { name: 'Start new salary month' })).toBeVisible();
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.windowStartOffset).toBe(1);
      await page.getByRole('button', { name: 'Start new salary month' }).click();
      await expect(page.getByText('No unspent grocery or entertainment budget remains.')).toBeVisible();
      await page.getByRole('button', { name: 'Confirm & start' }).click();
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.windowStartOffset).toBe(2);
      await expect(page.getByLabel('Quick month select').locator('option')).toHaveCount(66);
      const saved = (await getDocFromServer(ref)).data();
      expect(saved?.transactions.groc['0']).toEqual([{ amt: 35, ts: 'preserve-me' }]);
    } finally {
      await deleteApp(app);
    }
  });

  test('recovers an expired plan with an explicit opening balance and untracked history', async ({ page, request }) => {
    const account = await createAccount(request);
    const { app, db } = emulatorDb(account.uid);
    try {
      const ref = doc(db, 'users', account.uid, 'financial', 'rolling');
      await setDoc(ref, rollingPlan(61, 68));
      await login(page, account.email);
      const recovery = page.getByRole('dialog', { name: 'Recover your financial plan' });
      await expect(recovery.getByText('Untracked', { exact: true })).toHaveCount(5);
      await recovery.getByLabel(/Savings balance before/).fill('5000');
      await recovery.getByRole('button', { name: 'Continue' }).click();
      await page.getByRole('dialog', { name: 'Confirm plan recovery' })
        .getByRole('button', { name: 'Confirm recovery' }).click();
      await expect(page.getByRole('button', { name: 'Add Expense' })).toBeVisible();
      const saved = (await getDocFromServer(ref)).data();
      expect(saved?.data).toHaveLength(66);
      expect(saved?.data.slice(0, 5).every((month: { untracked?: boolean }) => month.untracked)).toBe(true);
      expect(saved?.data[5].prev).toBe(5000);
      await page.getByLabel('Quick month select').selectOption('0');
      await expect(page.getByRole('heading', { name: 'Untracked month' })).toBeVisible();
    } finally {
      await deleteApp(app);
    }
  });
});
