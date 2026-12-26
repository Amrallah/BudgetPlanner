import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ prepare: vi.fn(), commit: vi.fn(), commitReviewed: vi.fn(), commitReviewedRecovery: vi.fn(), download: vi.fn() }));
vi.mock('@/lib/rollingMigration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/rollingMigration')>();
  return {
    ...actual, prepareRollingMigration: mocks.prepare, commitRollingMigration: mocks.commit,
    commitReviewedRollingMigration: mocks.commitReviewed, commitReviewedExpiredRollingMigration: mocks.commitReviewedRecovery,
  };
});
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/lib/downloadFinancialBackup', () => ({ downloadFinancialBackup: mocks.download }));
import RollingMigrationFlow from '@/components/RollingMigrationFlow';

function makeRaw(startDate: string) {
  return {
    data: Array.from({ length: 60 }, () => ({
      inc: 1000, prev: null, prevManual: false, save: 800, defSave: 800,
      extraInc: 0, grocBonus: 0, entBonus: 0, rolloverProcessed: false,
    })),
    fixed: [],
    varExp: {
      grocBudg: Array(60).fill(100), grocSpent: Array(60).fill(100),
      entBudg: Array(60).fill(100), entSpent: Array(60).fill(100),
    },
    transactions: { groc: {}, ent: {}, extra: {} },
    startDate, salaryDay: 1, autoRollover: false, savingsStartIndex: 0,
  };
}

describe('migration workflow with real review and confirmation', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('builds a migration candidate and requires a downloaded backup and acknowledgement', async () => {
    const now = new Date();
    const startDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const raw = makeRaw(startDate);
    const prepared = { backupJson: '{"backup":true}', source: { data: () => raw } };
    mocks.prepare.mockResolvedValue(prepared);
    mocks.commit.mockResolvedValue(undefined);
    const complete = vi.fn();
    render(<RollingMigrationFlow uid="user" onComplete={complete} onCancel={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    const confirm = await screen.findByRole('button', { name: 'Confirm migration' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Download backup' }));
    expect(mocks.download).toHaveBeenCalledWith(prepared.backupJson);
    expect(confirm.disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/I saved the backup/i));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.commit).toHaveBeenCalledOnce());
    expect(mocks.commit.mock.calls[0][3]).toMatchObject({
      schemaVersion: 1, windowStartOffset: 0, startDate, data: expect.arrayContaining([expect.anything()]),
    });
    expect(complete).toHaveBeenCalledOnce();
  });

  it('reviews a projected shortfall before backup confirmation without changing saved months', async () => {
      const now = new Date();
      const startDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
      const raw = {
        ...makeRaw(startDate),
        fixed: [{
          id: 1, name: 'Rent', amts: Array(60).fill(0), spent: Array(60).fill(false),
          recurrence: { startMonth: now.getFullYear() * 12 + now.getMonth() + 60, interval: 1, endMonth: null, amount: 100 },
        }],
      };
      raw.data.forEach(month => Object.assign(month, { inc: 200, save: 0, defSave: 0 }));
      const prepared = { backupJson: '{"backup":true}', source: { data: () => raw } };
      mocks.prepare.mockResolvedValue(prepared);
      mocks.commit.mockResolvedValue(undefined);
      const complete = vi.fn();
      render(<RollingMigrationFlow uid="user" onComplete={complete} onCancel={() => {}} />);

      fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
      expect(await screen.findByText(/shortfall.*100\.00/i)).toBeTruthy();
      fireEvent.change(screen.getByLabelText(/projected income/i), { target: { value: '500' } });
      fireEvent.click(screen.getByRole('button', { name: /preview adjustment/i }));
      expect(await screen.findByRole('heading', { name: /review projected budgets/i })).toBeTruthy();
      expect(screen.getByText('500.00')).toBeTruthy();
      expect(mocks.commit).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: /confirm projected budgets/i }));
      fireEvent.click(await screen.findByRole('button', { name: 'Download backup' }));
      fireEvent.click(screen.getByLabelText(/I saved the backup/i));
      fireEvent.click(screen.getByRole('button', { name: 'Confirm migration' }));
      await waitFor(() => expect(mocks.commit).toHaveBeenCalledOnce());
      const candidate = mocks.commit.mock.calls[0][3];
      expect(candidate.data[59]).toEqual(raw.data[59]);
      expect(candidate.data[60].inc).toBe(500);
      expect(mocks.commit.mock.calls[0][5]).toEqual([
        { monthOffset: 60, income: 500, groceries: 100, entertainment: 100 },
      ]);
      expect(complete).toHaveBeenCalledOnce();
  });

  it('previews rollover changes before backup confirmation and preserves recorded spending', async () => {
    const now = new Date();
    const anchor = new Date(now.getFullYear(), now.getMonth() - 6, 1);
    const startDate = `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-01`;
    const raw = makeRaw(startDate);
    raw.varExp.grocSpent[0] = 50;
    raw.varExp.grocSpent[1] = 75;
    raw.transactions.groc = { '1': [{ amt: 75, ts: 'preserved' }] };
    const prepared = { backupJson: '{"backup":true}', source: { data: () => raw } };
    mocks.prepare.mockResolvedValue(prepared);
    mocks.commitReviewed.mockResolvedValue(undefined);
    const complete = vi.fn();
    render(<RollingMigrationFlow uid="user" onComplete={complete} onCancel={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    fireEvent.click(await screen.findByRole('button', { name: /carry to savings/i }));
    expect(screen.getByText(/review recalculated balances/i)).toBeTruthy();
    expect(mocks.commitReviewed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm reviewed rollovers/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download backup' }));
    fireEvent.click(screen.getByLabelText(/I saved the backup/i));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm migration' }));
    await waitFor(() => expect(mocks.commitReviewed).toHaveBeenCalledOnce());
    const candidate = mocks.commitReviewed.mock.calls[0][3];
    expect(candidate.data[0].rolloverIncome).toBe(50);
    expect(candidate.varExp.grocSpent[0]).toBe(75);
    expect(candidate.transactions.groc).toEqual({ '0': [{ amt: 75, ts: 'preserved' }] });
    expect(raw.data[1]).not.toHaveProperty('rolloverIncome');
    expect(complete).toHaveBeenCalledOnce();
  });

  it('reviews an expired final rollover without adding it to the entered opening balance', async () => {
    const now = new Date();
    const anchor = new Date(now.getFullYear(), now.getMonth() - 62, 1);
    const startDate = `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-01`;
    const raw = makeRaw(startDate);
    raw.data.forEach(month => Object.assign(month, { monthLocked: true }));
    Object.assign(raw.data[59], { monthLocked: false });
    raw.varExp.grocSpent[59] = 50;
    raw.transactions.groc = { '59': [{ amt: 50, ts: 'preserved' }] };
    const prepared = { backupJson: '{"backup":true}', source: { data: () => raw } };
    mocks.prepare.mockResolvedValue(prepared);
    mocks.commitReviewedRecovery.mockResolvedValue(undefined);
    const complete = vi.fn();
    render(<RollingMigrationFlow uid="user" onComplete={complete} onCancel={() => {}} />);

    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    fireEvent.change(await screen.findByLabelText(/savings balance before/i), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/following month.*untracked/i)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /use confirmed opening balance/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm reviewed rollovers/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Download backup' }));
    fireEvent.click(screen.getByLabelText(/I saved the backup/i));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm migration' }));
    await waitFor(() => expect(mocks.commitReviewedRecovery).toHaveBeenCalledOnce());
    const candidate = mocks.commitReviewedRecovery.mock.calls[0][3];
    expect(candidate.data[5]).toMatchObject({ prev: 500, prevManual: true });
    expect(candidate.transactions.groc).toEqual({ '2': [{ amt: 50, ts: 'preserved' }] });
    expect(raw.data[59]).toMatchObject({ monthLocked: false, rolloverProcessed: false });
    expect(complete).toHaveBeenCalledOnce();
  });
});
