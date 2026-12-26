import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { buildRollingMigrationCandidate } from '@/lib/rollingMigration';
import { buildRollingAdvancementCandidate } from '@/lib/rollingAdvancement';

const mocks = vi.hoisted(() => ({ advance: vi.fn(), reviewed: vi.fn(), recover: vi.fn() }));
vi.mock('@/lib/rollingPersistence', () => ({
  advanceRollingPlan: mocks.advance,
  advanceReviewedRollingPlan: mocks.reviewed,
  recoverRollingPlan: mocks.recover,
}));
vi.mock('@/lib/firebase', () => ({ db: {} }));
import RollingPlanLifecycle from '@/components/RollingPlanLifecycle';

function initialPlan(monthsAgo: number) {
  const now = new Date();
  const anchor = new Date(now.getFullYear(), now.getMonth() - monthsAgo, 1);
  const date = `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-01`;
  const raw = {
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
    startDate: date, salaryDay: 1, autoRollover: false, savingsStartIndex: 0,
  };
  const result = buildRollingMigrationCandidate(raw, anchor);
  if (result.status !== 'ready') throw new Error('Expected initial rolling plan');
  return result.plan;
}

describe('rolling plan lifecycle', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('continues with the loaded snapshot when no advancement is needed', async () => {
    const snapshot = { data: () => initialPlan(0) } as unknown as QueryDocumentSnapshot<DocumentData>;
    mocks.advance.mockResolvedValue({ status: 'unchanged' });
    const onComplete = vi.fn();
    render(<RollingPlanLifecycle uid="user" snapshot={snapshot} onComplete={onComplete} onCancel={() => {}} />);
    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(snapshot));
    expect(mocks.reviewed).not.toHaveBeenCalled();
  });

  it('previews adjusted projected budgets before advancing', async () => {
    const plan = initialPlan(7);
    plan.data.forEach(month => Object.assign(month, { inc: 200, save: 0, defSave: 0 }));
    const anchor = new Date(`${plan.startDate}T00:00:00`);
    plan.fixed.push({
      id: 1, name: 'Rent', amts: Array(61).fill(0), spent: Array(61).fill(false),
      recurrence: { startMonth: anchor.getFullYear() * 12 + anchor.getMonth() + 61, interval: 1, endMonth: null, amount: 100 },
    });
    const snapshot = { data: () => plan } as unknown as QueryDocumentSnapshot<DocumentData>;
    mocks.advance.mockResolvedValue(buildRollingAdvancementCandidate(plan, new Date()));
    mocks.reviewed.mockResolvedValue(snapshot);
    const onComplete = vi.fn();
    render(<RollingPlanLifecycle uid="user" snapshot={snapshot} onComplete={onComplete} onCancel={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/projected income/i), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: /preview adjustment/i }));
    expect(await screen.findByRole('heading', { name: /review projected budgets/i })).toBeTruthy();
    expect(mocks.reviewed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirm projected budgets/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm advancement/i }));
    await waitFor(() => expect(mocks.reviewed).toHaveBeenCalledOnce());
    const args = mocks.reviewed.mock.calls[0];
    expect(args[2]).toBe(snapshot);
    expect(args[4]).toEqual([]);
    expect(args[5]).toBe(true);
    expect(args[6]).toEqual([{ monthOffset: 61, income: 500, groceries: 100, entertainment: 100 }]);
    expect(onComplete).toHaveBeenCalledWith(snapshot);
  });

  it('requires explicit recovery confirmation before saving the opening balance', async () => {
    const plan = initialPlan(63);
    plan.data.forEach(month => { month.monthLocked = true; });
    const snapshot = { data: () => plan } as unknown as QueryDocumentSnapshot<DocumentData>;
    mocks.advance.mockResolvedValue({ status: 'expired', currentMonthOffset: 63 });
    mocks.recover.mockResolvedValue(snapshot);
    const onComplete = vi.fn();
    render(<RollingPlanLifecycle uid="user" snapshot={snapshot} onComplete={onComplete} onCancel={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/savings balance before/i), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(mocks.recover).not.toHaveBeenCalled();
    expect(await screen.findByRole('dialog', { name: 'Confirm plan recovery' })).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /confirm recovery/i }));
    await waitFor(() => expect(mocks.recover).toHaveBeenCalledOnce());
    expect(mocks.recover.mock.calls[0][4]).toBe(500);
    expect(onComplete).toHaveBeenCalledWith(snapshot);
  });

  it('does not restart a recovery review when the parent callback changes', async () => {
    const plan = initialPlan(63);
    plan.data.forEach(month => { month.monthLocked = true; });
    const snapshot = { data: () => plan } as unknown as QueryDocumentSnapshot<DocumentData>;
    mocks.advance.mockResolvedValue({ status: 'expired', currentMonthOffset: 63 });
    const rendered = render(<RollingPlanLifecycle uid="user" snapshot={snapshot} onComplete={() => {}} onCancel={() => {}} />);
    fireEvent.change(await screen.findByLabelText(/savings balance before/i), { target: { value: '500' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('button', { name: /confirm recovery/i })).toBeTruthy();
    rendered.rerender(<RollingPlanLifecycle uid="user" snapshot={snapshot} onComplete={() => {}} onCancel={() => {}} />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole('button', { name: /confirm recovery/i })).toBeTruthy();
    expect(mocks.advance).toHaveBeenCalledOnce();
  });
});
