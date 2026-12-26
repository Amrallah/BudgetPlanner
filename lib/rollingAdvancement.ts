import type { DocumentData } from 'firebase/firestore';
import { applyReviewedRollovers, assertSupportedRollingData, type RollingMigrationCandidate } from './rollingMigration';
import {
  extendRollingFuture, findExpiredRolloversRequiringReview, findRolloversRequiringReview,
  getRollingWindowBounds, recoverExpiredRollingPlan, resolveRollingActiveMonth, trimRollingHistory, type RollingWindowPlan,
  type ProjectionAdjustment,
} from './rollingWindow';
import type { HistoricalRolloverDecision } from './historicalRollover';
import { validateFinancialDoc } from './validators';

function prepareAdvancementSource(raw: DocumentData, now: Date) {
  assertSupportedRollingData(raw);
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid advancement date');
  const saved = validateFinancialDoc(raw, raw.data.length).value;
  const start = new Date(`${raw.startDate}T00:00:00`);
  const active = resolveRollingActiveMonth(start, raw.windowStartOffset, saved.data, now, raw.salaryDay);
  const emptyMonths = () => Array.from({ length: saved.data.length }, () => []);
  const source: RollingWindowPlan = {
    data: saved.data, fixed: saved.fixed, varExp: saved.varExp,
    transactions: { groc: emptyMonths(), ent: emptyMonths(), extra: emptyMonths() },
    savingsStartIndex: raw.savingsStartIndex, windowStartOffset: raw.windowStartOffset,
  };
  return { saved, start, active, source };
}

export function buildRollingAdvancementCandidate(raw: DocumentData, now: Date, adjustments: ProjectionAdjustment[] = []) {
  const { saved, start, active, source } = prepareAdvancementSource(raw, now);
  if (active.status !== 'active') return active;
  const trimmed = trimRollingHistory(source, active.activeIndex);
  if (trimmed.status !== 'trimmed') return trimmed;
  if (trimmed.droppedCount === 0 && trimmed.appendCount === 0) return { status: 'unchanged' as const };
  const extended = extendRollingFuture(trimmed.plan, trimmed.activeIndex, start, adjustments);
  if (extended.status !== 'extended') return extended;

  const dropped = trimmed.droppedCount;
  const retained = saved.data.length - dropped;
  const transactions: RollingMigrationCandidate['transactions'] = { groc: {}, ent: {}, extra: {} };
  for (const category of ['groc', 'ent', 'extra'] as const) {
    for (const [index, entries] of Object.entries(raw.transactions?.[category] ?? {})) {
      const rebased = Number(index) - dropped;
      if (rebased >= 0) transactions[category][String(rebased)] = structuredClone(entries as unknown[]);
    }
  }
  const plan: RollingMigrationCandidate = {
    ...extended.plan,
    data: extended.plan.data.map((month, index) => {
      if (index >= retained) return Object.fromEntries(Object.entries(month).filter(([, value]) => value !== undefined));
      return {
        ...raw.data[index + dropped],
        ...(dropped > 0 && index === 0 && !month.untracked ? { prev: month.prev } : {}),
      };
    }),
    fixed: extended.plan.fixed.map((expense, index) => ({
      ...raw.fixed[index], amts: expense.amts, spent: expense.spent,
    })),
    transactions,
    startDate: raw.startDate,
    salaryDay: raw.salaryDay,
    autoRollover: raw.autoRollover,
    schemaVersion: 1,
  };
  assertSupportedRollingData(plan);
  return { status: 'ready' as const, plan, droppedCount: dropped };
}

export function buildReviewedRollingAdvancementCandidate(
  raw: DocumentData, now: Date, decisions: HistoricalRolloverDecision[], adjustments: ProjectionAdjustment[] = [],
) {
  const { saved, active, source } = prepareAdvancementSource(raw, now);
  if (active.status !== 'active') {
    if (decisions.length) throw new Error('Historical rollovers require an active saved plan');
    return active;
  }
  const dropCount = getRollingWindowBounds(active.activeIndex, saved.data.length).dropCount;
  const revised = applyReviewedRollovers(raw, source, decisions,
    plan => findRolloversRequiringReview(plan.data, plan.varExp, dropCount), false);
  return buildRollingAdvancementCandidate(revised, now, adjustments);
}

export function buildRollingRecoveryCandidate(
  raw: DocumentData, now: Date, openingSavings: number, adjustments: ProjectionAdjustment[] = [],
) {
  const { start, source } = prepareAdvancementSource(raw, now);
  const recovered = recoverExpiredRollingPlan(source, start, now, openingSavings, raw.salaryDay, adjustments);
  if (recovered.status !== 'recovered') return recovered;
  const firstSaved = recovered.history.findIndex(slot => slot.status === 'saved');
  const dropped = recovered.plan.windowStartOffset - raw.windowStartOffset;
  const data = recovered.plan.data.map((month, index) => {
    const slot = recovered.history[index];
    if (slot?.status === 'saved') {
      return { ...raw.data[slot.savedIndex], ...(index === firstSaved && dropped > 0 ? { prev: month.prev } : {}) };
    }
    if (slot?.status === 'untracked') {
      const savedIndex = slot.monthOffset - raw.windowStartOffset;
      if (savedIndex >= 0 && savedIndex < raw.data.length && raw.data[savedIndex].untracked === true) {
        return { ...raw.data[savedIndex] };
      }
    }
    return Object.fromEntries(Object.entries(month).filter(([, value]) => value !== undefined));
  });
  const transactions: RollingMigrationCandidate['transactions'] = { groc: {}, ent: {}, extra: {} };
  for (const [index, slot] of recovered.history.entries()) {
    if (slot.status !== 'saved') continue;
    for (const category of ['groc', 'ent', 'extra'] as const) {
      const entries = raw.transactions?.[category]?.[String(slot.savedIndex)];
      if (entries) transactions[category][String(index)] = structuredClone(entries);
    }
  }
  const plan: RollingMigrationCandidate = {
    ...recovered.plan,
    data,
    fixed: recovered.plan.fixed.map((expense, index) => ({
      ...raw.fixed[index], amts: expense.amts, spent: expense.spent,
    })),
    transactions,
    startDate: raw.startDate,
    salaryDay: raw.salaryDay,
    autoRollover: raw.autoRollover,
    schemaVersion: 1,
  };
  assertSupportedRollingData(plan);
  return { status: 'ready' as const, plan, history: recovered.history };
}

export function buildReviewedExpiredRollingRecoveryCandidate(
  raw: DocumentData,
  now: Date,
  openingSavings: number,
  decisions: HistoricalRolloverDecision[],
  adjustments: ProjectionAdjustment[] = [],
) {
  const { active, source } = prepareAdvancementSource(raw, now);
  if (active.status !== 'expired') throw new Error('The rolling plan has not expired');
  const revised = applyReviewedRollovers(raw, source, decisions,
    plan => findExpiredRolloversRequiringReview(plan, active.currentMonthOffset), true);
  return buildRollingRecoveryCandidate(revised, now, openingSavings, adjustments);
}
