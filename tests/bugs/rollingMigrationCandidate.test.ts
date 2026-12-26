import { describe, expect, it } from 'vitest';
import {
  buildExpiredMigrationCandidate, buildReviewedExpiredMigrationCandidate,
  buildReviewedRollingMigrationCandidate, buildRollingMigrationCandidate,
} from '@/lib/rollingMigration';

const now = new Date(2026, 11, 25);
const makeLegacy = () => ({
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
  startDate: '2026-12-25',
  salaryDay: 25,
  autoRollover: false,
  savingsStartIndex: 0,
});

describe('legacy rolling migration candidate', () => {
  it('preserves explicit nulls and structured transactions while extending the plan', () => {
    const raw = makeLegacy();
    Object.assign(raw.data[1], { saveBonus: null, baseSalary: null, monthLocked: null });
    const transaction = { amt: 25, ts: '2026-12-25', compensation: null };
    raw.transactions.groc = { '1': [transaction] };

    const result = buildRollingMigrationCandidate(raw, now);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected migration candidate');
    expect(result.plan.data).toHaveLength(61);
    expect(result.plan.data[1]).toEqual(raw.data[1]);
    expect(result.plan.transactions?.groc).toEqual({ '1': [transaction] });
    expect(raw.data).toHaveLength(60);
  });

  describe('expired legacy migration candidate', () => {
    it('keeps saved history, marks missing months untracked, and uses the supplied opening balance', () => {
      const raw = makeLegacy();
      raw.startDate = '2021-10-25';
      raw.data.forEach(month => Object.assign(month, { monthLocked: true }));
      Object.assign(raw.data[59], { saveBonus: null });
      const transaction = { amt: 25, ts: '2026-09-25', compensation: null };
      raw.transactions.groc = { '59': [transaction] };

      const result = buildExpiredMigrationCandidate(raw, now, 500);
      expect(result.status).toBe('ready');
      if (result.status !== 'ready') throw new Error('Expected recovery candidate');
      expect(result.plan.windowStartOffset).toBe(57);
      expect(result.plan.data).toHaveLength(66);
      expect(result.plan.data.slice(0, 5).map(month => Boolean(month.untracked)))
        .toEqual([false, false, false, true, true]);
      expect(result.plan.data[2]).toEqual(raw.data[59]);
      expect(result.plan.transactions.groc).toEqual({ '2': [transaction] });
      expect(result.plan.data[5]).toMatchObject({ prev: 500, prevManual: true });
    });

    it('blocks recovery when the final saved month has an unresolved rollover', () => {
      const raw = makeLegacy();
      raw.startDate = '2021-10-25';
      raw.varExp.grocSpent[59] = 50;
      expect(buildExpiredMigrationCandidate(raw, now, 500).status).toBe('rollover-review');
    });

    it('uses the confirmed current opening balance without carrying a rollover into missing history', () => {
      const raw = makeLegacy();
      raw.startDate = '2021-10-25';
      raw.data.forEach(month => Object.assign(month, { monthLocked: true }));
      Object.assign(raw.data[59], { monthLocked: false });
      raw.varExp.grocSpent[59] = 50;
      raw.transactions.groc = { '59': [{ amt: 50, ts: 'preserved' }] };
      const result = buildReviewedExpiredMigrationCandidate(raw, now, 500, [{ currentIdx: 59, choice: 'openingBalance' }]);
      expect(result.status).toBe('ready');
      if (result.status !== 'ready') throw new Error('Expected reviewed recovery candidate');
      expect(result.plan.data[2]).toMatchObject({ monthLocked: true, rolloverProcessed: true });
      expect(result.plan.data[5]).toMatchObject({ prev: 500, prevManual: true });
      expect(result.plan.varExp.grocSpent[2]).toBe(50);
      expect(result.plan.transactions.groc).toEqual({ '2': [{ amt: 50, ts: 'preserved' }] });
      expect(raw.data[59]).toMatchObject({ monthLocked: false, rolloverProcessed: false });
    });

    it('does not carry a final rollover into an untracked month', () => {
      const raw = makeLegacy();
      raw.startDate = '2021-10-25';
      raw.data.forEach(month => Object.assign(month, { monthLocked: true }));
      Object.assign(raw.data[59], { monthLocked: false });
      raw.varExp.grocSpent[59] = 50;
      expect(() => buildReviewedExpiredMigrationCandidate(raw, now, 500, [{ currentIdx: 59, choice: 'carryToSavings' }]))
        .toThrow(/opening balance/i);
    });
  });

  it('reports an expired plan without inventing its missing history', () => {
    const raw = makeLegacy();
    raw.startDate = '2020-01-25';
    const result = buildRollingMigrationCandidate(raw, now);
    expect(result.status).toBe('expired');
  });

  it('rebases retained history and transaction indexes when old months are trimmed', () => {
    const raw = makeLegacy();
    raw.startDate = '2026-06-25';
    const transaction = { amt: 25, ts: '2026-07-25' };
    raw.transactions.groc = { '0': [{ amt: 5, ts: '2026-06-25' }], '1': [transaction] };
    const result = buildRollingMigrationCandidate(raw, now);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected migration candidate');
    expect(result.plan.windowStartOffset).toBe(1);
    expect(result.plan.data).toHaveLength(66);
    expect(result.plan.data[0].prev).toBe(800);
    expect(result.plan.transactions.groc).toEqual({ '0': [transaction] });
  });

  it('requires review of unresolved rollover before trimming', () => {
    const raw = makeLegacy();
    raw.startDate = '2026-06-25';
    raw.varExp.grocSpent[0] = 50;
    expect(buildRollingMigrationCandidate(raw, now).status).toBe('rollover-review');
  });

  it('builds a candidate from reviewed rollovers without changing saved spending or transactions', () => {
    const raw = makeLegacy();
    raw.startDate = '2026-06-25';
    raw.varExp.grocSpent[0] = 50;
    raw.varExp.grocSpent[1] = 75;
    raw.transactions.groc = { '1': [{ amt: 75, ts: 'preserved' }] };
    const result = buildReviewedRollingMigrationCandidate(raw, now, [{ currentIdx: 0, choice: 'carryToSavings' }]);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected reviewed candidate');
    expect(result.plan.windowStartOffset).toBe(1);
    expect(result.plan.data[0].rolloverIncome).toBe(50);
    expect(result.plan.varExp.grocSpent[0]).toBe(75);
    expect(result.plan.transactions.groc).toEqual({ '0': [{ amt: 75, ts: 'preserved' }] });
    expect(raw.data[1]).not.toHaveProperty('rolloverIncome');
    expect(raw.varExp.grocSpent[1]).toBe(75);
  });

  it('rejects review decisions for periods that are not the next pending rollover', () => {
    const raw = makeLegacy();
    raw.startDate = '2026-06-25';
    raw.varExp.grocSpent[0] = 50;
    expect(() => buildReviewedRollingMigrationCandidate(raw, now, [{ currentIdx: 1, choice: 'carryToSavings' }]))
      .toThrow(/next pending rollover/i);
  });

  it('preserves reviewed savings before the legacy savings cutover', () => {
    const raw = makeLegacy();
    raw.startDate = '2026-06-25';
    raw.savingsStartIndex = 6;
    raw.varExp.grocSpent[0] = 50;
    const result = buildReviewedRollingMigrationCandidate(raw, now, [{ currentIdx: 0, choice: 'carryToSavings' }]);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected reviewed candidate');
    expect(result.plan.data[0]).toMatchObject({ rolloverIncome: 50, saveExtra: 50 });
    expect(result.plan.savingsStartIndex).toBe(5);
    expect(raw.data[1]).not.toHaveProperty('saveExtra');
  });

  it('requires recurrence review and reports future budget shortfalls', () => {
    const raw = {
      ...makeLegacy(),
      fixed: [{ id: 1, name: 'Rent', amts: Array(60).fill(0), spent: Array(60).fill(false) }],
    };
    raw.data.forEach(month => { month.inc = 200; month.save = 0; month.defSave = 0; });
    expect(buildRollingMigrationCandidate(raw, now)).toMatchObject({
      status: 'recurrence-review', expenseIndices: [0],
    });

    const recurrence = { startMonth: 2026 * 12 + 11, interval: 1 as const, endMonth: null, amount: 100 };
    expect(buildRollingMigrationCandidate(raw, now, { 0: recurrence })).toMatchObject({
      status: 'budget-review', shortfall: 100,
    });
  });

  it('builds a migration using reviewed future-only shortfall adjustments', () => {
    const raw = {
      ...makeLegacy(),
      fixed: [{ id: 1, name: 'Rent', amts: Array(60).fill(0), spent: Array(60).fill(false) }],
    };
    raw.data.forEach(month => { month.inc = 200; month.save = 0; month.defSave = 0; });
    const recurrence = { startMonth: 2026 * 12 + 11, interval: 1 as const, endMonth: null, amount: 100 };
    const adjustment = { monthOffset: 60, income: 500, groceries: 100, entertainment: 100 };
    const result = buildRollingMigrationCandidate(raw, now, { 0: recurrence }, [adjustment]);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected reviewed projection');
    expect(result.plan.data[59]).toEqual(raw.data[59]);
    expect(result.plan.data[60]).toMatchObject({ inc: 500, baseSalary: 500 });
    expect(raw.data[59].inc).toBe(200);
  });

  it('uses a reviewed recurrence only for the projected future', () => {
    const raw = {
      ...makeLegacy(),
      fixed: [{ id: 1, name: 'Rent', amts: Array(60).fill(100), spent: Array(60).fill(false) }],
    };
    const recurrence = { startMonth: 2026 * 12 + 11, interval: 1 as const, endMonth: null, amount: 150 };
    const result = buildRollingMigrationCandidate(raw, now, { 0: recurrence });
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') throw new Error('Expected migration candidate');
    expect(result.plan.fixed[0].amts.slice(0, 60)).toEqual(raw.fixed[0].amts);
    expect(result.plan.fixed[0].amts[60]).toBe(150);
    expect(result.plan.fixed[0].recurrence).toEqual(recurrence);
    expect(raw.fixed[0]).not.toHaveProperty('recurrence');
  });

  it('rejects unsupported fields rather than dropping them', () => {
    const raw = makeLegacy();
    Object.assign(raw.data[1], { unknownValue: 1 });
    expect(() => buildRollingMigrationCandidate(raw, now)).toThrow(/unsupported/i);
  });

  it('does not present a candidate as ready when persisted settings cannot be preserved', () => {
    const raw = { ...makeLegacy(), autoRollover: null };
    expect(() => buildRollingMigrationCandidate(raw, now)).toThrow(/preserv/i);
  });
});
