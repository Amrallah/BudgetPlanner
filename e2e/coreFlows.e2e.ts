import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc, getDocFromServer, runTransaction, terminate } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';

const enabled = process.env.FIREBASE_E2E_ALLOW_WRITE === '1';
const email = process.env.FIREBASE_TEST_EMAIL;
const password = process.env.FIREBASE_TEST_PASSWORD;
const expenseName = `UI test ${randomUUID()}`;
let uid: string | undefined;
let emptyAccountConfirmed = false;

test.describe('live account core workflows', () => {
  test.skip(!enabled, 'Set FIREBASE_E2E_ALLOW_WRITE=1 to run the live, write-enabled UI test.');

  test.beforeAll(async () => {
    if (!email || !password) {
      throw new Error('Set FIREBASE_TEST_EMAIL and FIREBASE_TEST_PASSWORD for the UI test.');
    }
    const credential = await signInWithEmailAndPassword(auth, email, password);
    uid = credential.user.uid;
    const snapshot = await getDocFromServer(doc(db, 'users', uid, 'financial', 'data'));
    if (snapshot.exists()) {
      throw new Error('The test account already has a financial plan; refusing to overwrite it.');
    }
    emptyAccountConfirmed = true;
  });

  test.afterAll(async () => {
    try {
      if (emptyAccountConfirmed && uid) {
        const ref = doc(db, 'users', uid, 'financial', 'data');
        await runTransaction(db, async transaction => {
          const snapshot = await transaction.get(ref);
          if (!snapshot.exists()) return;
          const fixed: unknown = snapshot.data().fixed;
          const owned = Array.isArray(fixed) && fixed.some((item: unknown) =>
            typeof item === 'object' && item !== null &&
            'name' in item && item.name === expenseName
          );
          if (!owned) {
            throw new Error('The saved plan does not contain this test run’s marker; refusing cleanup.');
          }
          transaction.delete(ref);
        });
      }
    } finally {
      await signOut(auth);
      await terminate(db);
    }
  });

  test('setup, budgets, transactions, savings and budget rollover survive reloads', async ({ page }) => {
    if (!email || !password || !uid) throw new Error('Test account is not ready.');
    const ref = doc(db, 'users', uid, 'financial', 'data');

    await test.step('Log in and complete setup', async () => {
      await page.goto('/');
      await page.getByPlaceholder('you@example.com').fill(email);
      await page.locator('input[type="password"]').fill(password);
      await page.getByRole('button', { name: 'Log in', exact: true }).click();
      const setup = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: 'Financial Setup' })
      });
      await expect(setup).toBeVisible();
      await setup.locator('input[type="number"]').fill('0');
      await setup.getByRole('button', { name: 'Next' }).click();
      await setup.locator('input[type="number"]').first().fill('10000');
      await setup.getByLabel('Apply to all months').check();
      await setup.getByRole('button', { name: 'Next' }).click();
      await setup.getByRole('button', { name: 'Next' }).click();
      await setup.getByPlaceholder('e.g., Rent').fill(expenseName);
      await setup.locator('input[type="number"]').fill('3000');
      await setup.getByRole('button', { name: 'Add Expense' }).click();
      await setup.getByRole('button', { name: 'Next' }).click();
      await setup.locator('input[type="number"]').nth(0).fill('2000');
      await setup.locator('input[type="number"]').nth(1).fill('3000');
      await setup.locator('input[type="number"]').nth(2).fill('2000');
      await setup.getByLabel('Apply to all months').check();
      await setup.getByRole('button', { name: 'Complete Setup' }).click();
      await expect(setup).toBeHidden();
      await expect(page.getByLabel('Total Savings')).toHaveValue('2000');
      await expect(page.getByLabel('Quick month select').locator('option')).toHaveCount(60);
    });

    const grocery = page.locator('div[aria-disabled]').filter({ hasText: '🛒 Groceries' });
    const entertainment = page.locator('div[aria-disabled]').filter({ hasText: '🎭 Entertainment' });

    await test.step('Offer only confirmation when both budgets are fully spent', async () => {
      await grocery.getByRole('button', { name: 'Spent' }).click();
      await grocery.locator('input[type="number"]').nth(1).fill('3000');
      await entertainment.getByRole('button', { name: 'Spent' }).click();
      await entertainment.locator('input[type="number"]').nth(1).fill('2000');
      await page.getByRole('button', { name: 'Start new salary month' }).click();
      const confirmation = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: 'Start new salary month' })
      });
      await expect(confirmation).toContainText('No unspent grocery or entertainment budget remains.');
      await expect(confirmation.getByRole('radio')).toHaveCount(0);
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      await entertainment.locator('input[type="number"]').nth(1).fill('1900');
      await page.getByRole('button', { name: 'Start new salary month' }).click();
      await expect(confirmation.getByRole('radio')).toHaveCount(2);
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      await entertainment.locator('input[type="number"]').nth(1).fill('2000');
      await grocery.locator('input[type="number"]').nth(1).fill('3100');
      await page.getByRole('button', { name: 'Start new salary month' }).click();
      await expect(confirmation.getByRole('radio')).toHaveCount(2);
      await confirmation.getByRole('button', { name: 'Cancel' }).click();
      await grocery.locator('input[type="number"]').nth(1).fill('0');
      await entertainment.locator('input[type="number"]').nth(1).fill('0');
    });

    await test.step('Show manual advance only for the active salary month', async () => {
      await expect(page.getByRole('button', { name: 'Start new salary month' })).toBeVisible();
      await page.getByLabel('Quick month select').selectOption('1');
      await expect(page.getByRole('button', { name: 'Start new salary month' })).toHaveCount(0);
      await page.getByLabel('Quick month select').selectOption('0');
    });

    await test.step('Reject an invalid multi-month budget distribution', async () => {
      await page.getByRole('button', { name: 'Set Budgets' }).click();
      const modal = page.getByRole('dialog', { name: 'Set Budgets' });
      await modal.getByLabel('This month and all upcoming months').check();
      await modal.getByLabel('Savings %').fill('90');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal.getByText('Distribution must total 100% (currently 90%).').first()).toBeVisible();
      await expect(modal).toBeVisible();
      await modal.getByRole('button', { name: 'Cancel' }).click();
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('3000');
    });

    await test.step('Rebalance and edit a grocery transaction', async () => {
      await page.getByRole('button', { name: 'Set Budgets' }).click();
      const modal = page.getByRole('dialog', { name: 'Set Budgets' });
      await modal.getByLabel('🛒 Groceries').fill('2500');
      await modal.getByLabel('💰 Savings').fill('2500');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(page.getByLabel('Total Savings')).toHaveValue('2500');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await grocery.getByPlaceholder('Add transaction amount').fill('400');
      await grocery.getByRole('button', { name: '+', exact: true }).click();
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('400');
      await grocery.getByRole('button', { name: 'Transactions History' }).click();
      const history = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: /Transactions — Groceries/ })
      });
      await history.getByRole('button', { name: 'Edit' }).click();
      await history.locator('input').fill('450');
      await history.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(history.getByText('450 SEK', { exact: true })).toBeVisible();
      await history.getByRole('button', { name: 'Close' }).click();
      await expect(grocery.locator('input[type="number"]').nth(2)).toHaveValue('2050');
    });

    await test.step('Save and reload the plan', async () => {
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.varExp?.grocSpent?.[0])
        .toBe(450);
      await page.reload();
      await expect(page.getByLabel('Total Savings')).toHaveValue('2500');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('450');
      await expect(grocery.getByText('450 SEK', { exact: true })).toBeVisible();
      await expect(page.getByTitle(expenseName)).toBeVisible();
    });

    await test.step('Persist, edit and delete a compensated overspend', async () => {
      await grocery.getByPlaceholder('Add transaction amount').fill('2600');
      await grocery.getByRole('button', { name: '+', exact: true }).click();
      const compensation = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: 'Budget Exceeded' })
      });
      await expect(compensation).toContainText('550 SEK');
      await compensation.getByRole('button', { name: /Entertainment Budget/ }).click();
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('3050');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('1450');
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('3050');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () =>
        (await getDocFromServer(ref)).data()?.transactions?.groc?.['0']?.[1]?.compensation?.amount
      ).toBe(550);

      await page.reload();
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('3050');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('1450');
      await grocery.getByRole('button', { name: 'Transactions History' }).click();
      const history = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: /Transactions — Groceries/ })
      });
      await expect(history.getByText('Compensated from ent (550 SEK)')).toBeVisible();
      const compensated = history.locator('div.border-b').filter({ hasText: '2600 SEK' });
      await compensated.getByRole('button', { name: 'Edit' }).click();
      await history.locator('input').fill('1800');
      await history.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(history.getByText('Compensated from ent (550 SEK)')).toHaveCount(0);
      await history.getByRole('button', { name: 'Close' }).click();
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('2000');
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('2250');

      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.varExp?.grocSpent?.[0])
        .toBe(2250);
      await page.reload();
      await grocery.getByRole('button', { name: 'Transactions History' }).click();
      const edited = history.locator('div.border-b').filter({ hasText: '1800 SEK' });
      await edited.getByRole('button', { name: 'Delete' }).click();
      await page.getByRole('dialog', { name: 'Delete transaction?' })
        .getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(history.getByText('1800 SEK', { exact: true })).toHaveCount(0);
      await history.getByRole('button', { name: 'Close' }).click();
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('450');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('2000');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.varExp?.grocSpent?.[0])
        .toBe(450);
    });

    await test.step('Reject an overspend that no source can cover', async () => {
      await grocery.getByPlaceholder('Add transaction amount').fill('9000');
      const dialogPromise = page.waitForEvent('dialog');
      const clickPromise = grocery.getByRole('button', { name: '+', exact: true }).click();
      const dialog = await dialogPromise;
      const message = dialog.message();
      await dialog.accept();
      await clickPromise;
      expect(message).toContain('no sources can cover it');
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('450');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('2000');
    });

    await test.step('Restore savings when deleting a reloaded compensated transaction', async () => {
      await grocery.getByPlaceholder('Add transaction amount').fill('2600');
      await grocery.getByRole('button', { name: '+', exact: true }).click();
      const compensation = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: 'Budget Exceeded' })
      });
      await compensation.getByRole('button', { name: /Planned Savings/ }).click();
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('3050');
      await expect(page.getByLabel('Total Savings')).toHaveValue('1950');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () =>
        (await getDocFromServer(ref)).data()?.transactions?.groc?.['0']?.[1]?.compensation?.source
      ).toBe('save');

      await page.reload();
      await grocery.getByRole('button', { name: 'Transactions History' }).click();
      const history = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: /Transactions — Groceries/ })
      });
      await expect(history.getByText('Compensated from save (550 SEK)')).toBeVisible();
      await history.locator('div.border-b').filter({ hasText: '2600 SEK' })
        .getByRole('button', { name: 'Delete' }).click();
      await page.getByRole('dialog', { name: 'Delete transaction?' })
        .getByRole('button', { name: 'Delete', exact: true }).click();
      await history.getByRole('button', { name: 'Close' }).click();
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('450');
      await expect(page.getByLabel('Total Savings')).toHaveValue('2500');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.varExp?.grocSpent?.[0])
        .toBe(450);
    });

    await test.step('Roll leftovers into savings and reload', async () => {
      await page.getByRole('button', { name: 'Start new salary month' }).click();
      await page.getByLabel(/Move all leftovers to savings/).check();
      await page.getByRole('button', { name: 'Confirm & start' }).click();
      await expect(page.getByLabel('Quick month select')).toHaveValue('1');
      await expect(page.getByLabel('Total Savings')).toHaveValue('8550');
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.data?.[0]?.monthLocked)
        .toBe(true);
      await page.reload();
      await page.getByLabel('Quick month select').selectOption('0');
      await expect(page.getByText('Month locked', { exact: true })).toBeVisible();
      await expect(grocery.getByPlaceholder('Add transaction amount')).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Start new salary month' })).toHaveCount(0);
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('450');
      await page.getByLabel('Quick month select').selectOption('1');
      await expect(page.getByLabel('Total Savings')).toHaveValue('8550');
      await expect(page.getByRole('button', { name: 'Start new salary month' })).toBeVisible();
      await page.getByLabel('Quick month select').selectOption('2');
      await expect(page.getByRole('button', { name: 'Start new salary month' })).toHaveCount(0);
      await page.getByLabel('Quick month select').selectOption('1');
    });

    await test.step('Roll leftovers into the next month’s budgets', async () => {
      await page.getByRole('button', { name: 'Start new salary month' }).click();
      await page.getByLabel(/Keep leftovers in their categories/).check();
      await page.getByRole('button', { name: 'Confirm & start' }).click();
      await expect(page.getByLabel('Quick month select')).toHaveValue('2');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('6000');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('4000');
      await expect(page.getByLabel('Total Savings')).toHaveValue('10550');
      await page.getByLabel('Quick month select').selectOption('59');
      await expect(page.getByRole('button', { name: 'Start new salary month' })).toHaveCount(0);
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.data?.[1]?.monthLocked)
        .toBe(true);
      await page.reload();
      await page.getByLabel('Quick month select').selectOption('2');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('6000');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('4000');
      await expect(page.getByLabel('Total Savings')).toHaveValue('10550');
    });

    await test.step('Skip locked months when setting budgets across a range', async () => {
      await page.getByLabel('Quick month select').selectOption('0');
      await page.getByRole('button', { name: 'Set Budgets' }).click();
      const modal = page.getByRole('dialog', { name: 'Set Budgets' });
      await modal.getByRole('radio', { name: /Next/ }).check({ timeout: 10000 });
      await expect(modal.getByTestId('set-budgets-range-summary'))
        .toContainText('1 month will be updated (2 locked months skipped)');
      await modal.getByRole('button', { name: 'Apply', exact: true }).click();
      await expect(modal).toBeHidden();
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await expect(grocery.locator('input[type="number"]').nth(1)).toHaveValue('450');
      await page.getByLabel('Quick month select').selectOption('1');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('3000');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('2000');
      await page.getByLabel('Quick month select').selectOption('2');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('2000');
      await expect(page.getByLabel('Total Savings')).toHaveValue('16050');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect.poll(async () => {
        const saved = (await getDocFromServer(ref)).data();
        return saved
          ? saved.varExp.grocBudg[2] + (saved.data[2].grocExtra ?? 0) + (saved.data[2].grocBonus ?? 0)
          : null;
      }).toBe(2500);
      await page.reload();
      await page.getByLabel('Quick month select').selectOption('2');
      await expect(grocery.locator('input[type="number"]').nth(0)).toHaveValue('2500');
      await expect(entertainment.locator('input[type="number"]').nth(0)).toHaveValue('2000');
      await expect(page.getByLabel('Total Savings')).toHaveValue('16050');
    });

    await test.step('Confirm without rollover choices when both full budgets are spent', async () => {
      await grocery.getByPlaceholder('Add transaction amount').fill('2500');
      await grocery.getByRole('button', { name: '+', exact: true }).click();
      await entertainment.getByPlaceholder('Add transaction amount').fill('2000');
      await entertainment.getByRole('button', { name: '+', exact: true }).click();
      await expect(grocery.locator('input[type="number"]').nth(2)).toHaveValue('0');
      await expect(entertainment.locator('input[type="number"]').nth(2)).toHaveValue('0');
      await page.getByRole('button', { name: 'Start new salary month' }).click();
      const confirmation = page.locator('.fixed.inset-0').filter({
        has: page.getByRole('heading', { name: 'Start new salary month' })
      });
      await expect(confirmation).toContainText('No unspent grocery or entertainment budget remains.');
      await expect(confirmation.getByRole('radio')).toHaveCount(0);
      await confirmation.getByRole('button', { name: 'Confirm & start' }).click();
      await expect(page.getByLabel('Quick month select')).toHaveValue('3');
      await expect.poll(async () => (await getDocFromServer(ref)).data()?.data?.[2]?.monthLocked)
        .toBe(true);
      const saved = (await getDocFromServer(ref)).data();
      expect(saved?.data?.[3]?.rolloverIncome ?? null).toBeNull();
    });
  });
});
