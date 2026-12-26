import { describe, expect, it } from 'vitest';
import { buildRollingMigrationCandidate } from '@/lib/rollingMigration';
import {
  buildReviewedExpiredRollingRecoveryCandidate, buildReviewedRollingAdvancementCandidate,
  buildRollingAdvancementCandidate, buildRollingRecoveryCandidate,
} from '@/lib/rollingAdvancement';

function plan() {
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
    startDate: '2026-01-25', salaryDay: 25, autoRollover: false, savingsStartIndex: 0,
  };
  const candidate = buildRollingMigrationCandidate(raw, new Date(2026, 0, 25));
  if (candidate.status !== 'ready') throw new Error('Expected initial plan');
  return candidate.plan;
}

describe('rolling plan advancement', () => {
  it('retains five past months, preserves raw values, and extends sixty future months', () => {
    const raw = plan();
    Object.assign(raw.data[2], { saveBonus: null });
    raw.transactions.groc = {
      '0': [{ amt: 10, ts: 'dropped' }],
      '2': [{ amt: 25, ts: 'kept', compensation: null }],
    };
    const result = buildRollingAdvancementCandidate(raw, new Date(2026, 7, 25));
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected advancement candidate');
    expect(result.plan.windowStartOffset).toBe(2);
    expect(result.plan.data).toHaveLength(66);
    expect(result.plan.data[0]).toMatchObject({ saveBonus: null, prev: 1600 });
    expect(result.plan.transactions.groc).toEqual({ '0': raw.transactions.groc['2'] });
    expect(raw.windowStartOffset).toBe(0);
    expect(raw.data).toHaveLength(61);
  });

  it('does nothing when the existing range is already current', () => {
    expect(buildRollingAdvancementCandidate(plan(), new Date(2026, 0, 25)).status).toBe('unchanged');
  });

  it('requires review instead of dropping an unresolved rollover', () => {
    const raw = plan();
    raw.varExp.grocSpent[0] = 50;
    expect(buildRollingAdvancementCandidate(raw, new Date(2026, 7, 25)).status).toBe('rollover-review');
  });

  it('recomputes newly created rollovers in order when advancing reviewed history', () => {
    const raw = plan();
    raw.varExp.grocSpent[0] = 50;
    raw.varExp.grocSpent[1] = 100;
    const now = new Date(2026, 7, 25);
    const first = { currentIdx: 0, choice: 'carryToBudgets' as const };
    const partial = buildReviewedRollingAdvancementCandidate(raw, now, [first]);
    expect(partial).toMatchObject({ status: 'rollover-review', rollovers: [{ sourceIndex: 1, grocRemaining: 50 }] });
    const complete = buildReviewedRollingAdvancementCandidate(raw, now, [
      first, { currentIdx: 1, choice: 'carryToSavings' },
    ]);
    expect(complete.status).toBe('ready');
    if (complete.status !== 'ready') throw new Error('Expected reviewed advancement');
    expect(complete.plan.data[0].rolloverIncome).toBe(50);
    expect(complete.plan.varExp.grocSpent[0]).toBe(100);
    expect(raw.data[1]).not.toHaveProperty('grocExtra');
  });

  it('preserves untracked placeholders and the explicit balance after them', () => {
    const raw = plan();
    raw.data[2] = {
      inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, rolloverProcessed: true, monthLocked: true,
      entBudgLocked: true, untracked: true,
    };
    Object.assign(raw.data[3], { prev: 500, prevManual: true });
    for (const key of ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'] as const) raw.varExp[key][2] = 0;
    const result = buildRollingAdvancementCandidate(raw, new Date(2026, 7, 25));
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected advancement candidate');
    expect(result.plan.data[0]).toEqual(raw.data[2]);
    expect(result.plan.data[1]).toMatchObject({ prev: 500, prevManual: true });
  });

  it('requires budget review rather than projecting a future shortfall', () => {
    const raw = plan();
    raw.data.forEach(month => Object.assign(month, { inc: 200, save: 0, defSave: 0 }));
    raw.fixed.push({
      id: 1, name: 'Future rent', amts: Array(61).fill(0), spent: Array(61).fill(false),
      recurrence: { startMonth: 2031 * 12 + 2, interval: 1, endMonth: null, amount: 100 },
    });

    expect(buildRollingAdvancementCandidate(raw, new Date(2026, 7, 25))).toMatchObject({
      status: 'budget-review', shortfall: 100,
    });
  });

  it('applies reviewed shortfall adjustments to new months without modifying retained months', () => {
    const raw = plan();
    raw.data.forEach(month => Object.assign(month, { inc: 200, save: 0, defSave: 0 }));
    raw.fixed.push({
      id: 1, name: 'Future rent', amts: Array(61).fill(0), spent: Array(61).fill(false),
      recurrence: { startMonth: 2031 * 12 + 2, interval: 1, endMonth: null, amount: 100 },
    });
    const now = new Date(2026, 7, 25);
    const pending = buildRollingAdvancementCandidate(raw, now);
    if (pending.status !== 'budget-review') throw new Error('Expected shortfall');
    const result = buildRollingAdvancementCandidate(raw, now, [
      { monthOffset: pending.monthOffset, income: 500, groceries: 100, entertainment: 100 },
    ]);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected reviewed projection');
    expect(result.plan.data[58].inc).toBe(200);
    expect(result.plan.data[pending.monthOffset - result.plan.windowStartOffset].inc).toBe(500);
    expect(raw.data[60].inc).toBe(200);
  });

  it('requires recovery rather than projecting through an expired plan', () => {
    expect(buildRollingAdvancementCandidate(plan(), new Date(2032, 0, 25)).status).toBe('expired');
  });

  it('recovers an expired rolling plan without adding its final rollover to the confirmed balance', () => {
    const raw = plan();
    raw.startDate = '2021-10-25';
    raw.data.forEach(month => Object.assign(month, { monthLocked: true }));
    Object.assign(raw.data[60], { monthLocked: false, saveBonus: null });
    raw.varExp.grocSpent[60] = 50;
    raw.transactions.groc = { '60': [{ amt: 50, ts: 'preserved' }] };
    const now = new Date(2027, 0, 25);
    expect(buildRollingRecoveryCandidate(raw, now, 500).status).toBe('rollover-review');
    const result = buildReviewedExpiredRollingRecoveryCandidate(raw, now, 500, [{ currentIdx: 60, choice: 'openingBalance' }]);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected reviewed recovery candidate');
    expect(result.plan.windowStartOffset).toBe(58);
    expect(result.plan.data).toHaveLength(66);
    expect(result.plan.data[2]).toMatchObject({ saveBonus: null, monthLocked: true });
    expect(result.plan.data.slice(3, 5).every(month => month.untracked === true)).toBe(true);
    expect(result.plan.data[5]).toMatchObject({ prev: 500, prevManual: true });
    expect(result.plan.transactions.groc).toEqual({ '2': [{ amt: 50, ts: 'preserved' }] });
    expect(raw.data[60].monthLocked).toBe(false);
  });

  it('retains existing untracked history and its following manual balance during recovery', () => {
    const raw = plan();
    raw.startDate = '2021-10-25';
    raw.data.forEach(month => Object.assign(month, { monthLocked: true }));
    raw.data[59] = {
      inc: 0, prev: null, prevManual: false, save: 0, defSave: 0, extraInc: 0,
      grocBonus: 0, entBonus: 0, rolloverProcessed: true, monthLocked: true,
      entBudgLocked: true, untracked: true, saveBonus: null,
    };
    for (const key of ['grocBudg', 'grocSpent', 'entBudg', 'entSpent'] as const) raw.varExp[key][59] = 0;
    Object.assign(raw.data[60], { prev: 300, prevManual: true });
    const result = buildRollingRecoveryCandidate(raw, new Date(2027, 0, 25), 500);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected recovery candidate');
    expect(result.plan.data[1]).toEqual(raw.data[59]);
    expect(result.plan.data[2]).toMatchObject({ prev: 300, prevManual: true });
    expect(result.plan.data[5]).toMatchObject({ prev: 500, prevManual: true });
  });
});
