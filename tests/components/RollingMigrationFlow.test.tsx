import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  prepare: vi.fn(), build: vi.fn(), reviewedBuild: vi.fn(), recover: vi.fn(), reviewedRecover: vi.fn(),
  commit: vi.fn(), commitReviewed: vi.fn(), commitRecovery: vi.fn(), commitReviewedRecovery: vi.fn(),
}));
vi.mock('@/lib/rollingMigration', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/rollingMigration')>();
  return {
    ...actual, prepareRollingMigration: mocks.prepare, buildRollingMigrationCandidate: mocks.build,
    buildReviewedRollingMigrationCandidate: mocks.reviewedBuild,
    buildExpiredMigrationCandidate: mocks.recover, buildReviewedExpiredMigrationCandidate: mocks.reviewedRecover,
    commitRollingMigration: mocks.commit, commitReviewedRollingMigration: mocks.commitReviewed,
    commitExpiredRollingMigration: mocks.commitRecovery, commitReviewedExpiredRollingMigration: mocks.commitReviewedRecovery,
  };
});
vi.mock('@/lib/firebase', () => ({ db: {} }));
vi.mock('@/components/RollingMigrationConfirmation', () => ({
  default: ({ onConfirm }: { onConfirm: () => Promise<void> }) =>
    <button onClick={() => { void onConfirm(); }}>Confirm backup and migration</button>,
}));
vi.mock('@/components/ExpiredPlanRecovery', () => ({
  default: ({ onConfirm }: { onConfirm: (value: number) => void }) =>
    <button onClick={() => onConfirm(500)}>Confirm opening balance</button>,
}));
vi.mock('@/components/HistoricalRolloverReview', () => ({
  default: ({ onConfirm, expired }: {
    onConfirm: (decisions: { currentIdx: number; choice: 'carryToSavings' | 'openingBalance' }[]) => void;
    expired?: { openingSavings: number };
  }) => <button onClick={() => onConfirm([expired
    ? { currentIdx: 59, choice: 'openingBalance' }
    : { currentIdx: 0, choice: 'carryToSavings' }])}>Confirm rollover review</button>,
}));

import RollingMigrationFlow from '@/components/RollingMigrationFlow';

const prepared = { backupJson: '{"backup":true}', source: { data: () => ({
  data: Array(60).fill({}), fixed: [], startDate: '2021-10-25', salaryDay: 25,
}) } };
const plan = { windowStartOffset: 2, data: [] };

describe('migration workflow', () => {
  afterEach(() => { cleanup(); vi.clearAllMocks(); });

  it('prepares a backup and commits only after confirmation', async () => {
    mocks.prepare.mockResolvedValue(prepared);
    mocks.build.mockReturnValue({ status: 'ready', plan });
    mocks.commit.mockResolvedValue(undefined);
    const complete = vi.fn();
    render(<RollingMigrationFlow uid="user" onComplete={complete} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm backup and migration' }));
    await waitFor(() => expect(mocks.commit).toHaveBeenCalledWith(
      expect.anything(), 'user', prepared, plan, true, [],
    ));
    expect(complete).toHaveBeenCalledOnce();
  });

  it('requires an opening balance before preparing expired-plan recovery', async () => {
    mocks.prepare.mockResolvedValue(prepared);
    mocks.build.mockReturnValue({ status: 'expired', currentMonthOffset: 62 });
    mocks.recover.mockReturnValue({ status: 'ready', plan });
    mocks.commitRecovery.mockResolvedValue(undefined);
    render(<RollingMigrationFlow uid="user" onComplete={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm opening balance' }));
    expect(mocks.recover).toHaveBeenCalledWith(expect.anything(), expect.any(Date), 500, {}, []);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm backup and migration' }));
    await waitFor(() => expect(mocks.commitRecovery).toHaveBeenCalledWith(
      expect.anything(), 'user', prepared, plan, 500, true, [],
    ));
  });

  it('reviews an expired rollover using the confirmed opening balance', async () => {
    mocks.prepare.mockResolvedValue(prepared);
    mocks.build.mockReturnValue({ status: 'expired', currentMonthOffset: 62 });
    mocks.recover.mockReturnValue({ status: 'rollover-review', rollovers: [] });
    mocks.reviewedRecover.mockReturnValue({ status: 'ready', plan });
    mocks.commitReviewedRecovery.mockResolvedValue(undefined);
    render(<RollingMigrationFlow uid="user" onComplete={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm opening balance' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm rollover review' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm backup and migration' }));
    await waitFor(() => expect(mocks.commitReviewedRecovery).toHaveBeenCalledWith(
      expect.anything(), 'user', prepared, plan, 500, [{ currentIdx: 59, choice: 'openingBalance' }], true, [],
    ));
    expect(mocks.commitRecovery).not.toHaveBeenCalled();
  });

  it('passes explicitly reviewed expense schedules back to candidate construction', async () => {
    const expense = { id: 1, name: 'Rent', amts: Array(60).fill(100), spent: Array(60).fill(false) };
    const source = { ...prepared, source: { data: () => ({ ...prepared.source.data(), fixed: [expense] }) } };
    mocks.prepare.mockResolvedValue(source);
    mocks.build.mockReturnValueOnce({ status: 'recurrence-review', expenseIndices: [0] })
      .mockReturnValueOnce({ status: 'ready', plan });
    render(<RollingMigrationFlow uid="user" onComplete={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    fireEvent.click(await screen.findByLabelText('I reviewed Rent'));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm expense schedules' }));
    expect(await screen.findByRole('button', { name: 'Confirm backup and migration' })).toBeTruthy();
    expect(mocks.build).toHaveBeenLastCalledWith(expect.anything(), expect.any(Date), {
      0: { startMonth: 2021 * 12 + 9, interval: 1, endMonth: null, amount: 100 },
    }, []);
  });

  it('requires rollover review before building and committing the reviewed plan', async () => {
    const now = new Date();
    const anchor = new Date(now.getFullYear(), now.getMonth() - 6, 1);
    const startDate = `${anchor.getFullYear()}-${String(anchor.getMonth() + 1).padStart(2, '0')}-01`;
    const source = { ...prepared, source: { data: () => ({ ...prepared.source.data(), startDate, salaryDay: 1 }) } };
    mocks.prepare.mockResolvedValue(source);
    mocks.build.mockReturnValue({ status: 'rollover-review', rollovers: [] });
    mocks.reviewedBuild.mockReturnValue({ status: 'ready', plan });
    mocks.commitReviewed.mockResolvedValue(undefined);
    render(<RollingMigrationFlow uid="user" onComplete={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    const review = await screen.findByRole('button', { name: 'Confirm rollover review' });
    expect(screen.queryByRole('button', { name: 'Confirm backup and migration' })).toBeNull();
    fireEvent.click(review);
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm backup and migration' }));
    await waitFor(() => expect(mocks.commitReviewed).toHaveBeenCalledWith(
      expect.anything(), 'user', source, plan, [{ currentIdx: 0, choice: 'carryToSavings' }], true, [],
    ));
    expect(mocks.commit).not.toHaveBeenCalled();
  });

  it('reports backup preparation failures without allowing a migration', async () => {
    mocks.prepare.mockRejectedValue(new Error('Backup unavailable'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<RollingMigrationFlow uid="user" onComplete={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /prepare migration/i }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/backup unavailable/i);
    expect(mocks.commit).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('does not prepare multiple backups while the first request is pending', () => {
    mocks.prepare.mockReturnValue(new Promise(() => {}));
    render(<RollingMigrationFlow uid="user" onComplete={() => {}} onCancel={() => {}} />);
    const prepare = screen.getByRole('button', { name: /prepare migration/i });
    act(() => {
      fireEvent.click(prepare);
      fireEvent.click(prepare);
    });
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(screen.getByRole('status').textContent).toMatch(/preparing/i);
  });
});
