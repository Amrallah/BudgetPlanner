'use client';

import { useRef, useState } from 'react';
import ExpiredPlanRecovery from './ExpiredPlanRecovery';
import LegacyRecurrenceReview from './LegacyRecurrenceReview';
import RollingMigrationConfirmation from './RollingMigrationConfirmation';
import HistoricalRolloverReview from './HistoricalRolloverReview';
import { ProjectedBudgetPreview, ProjectedBudgetReview } from './ProjectedBudgetReview';
import { db } from '@/lib/firebase';
import { DEFAULT_START_DATE, generateMonths, getCurrentMonthIndex } from '@/lib/hooks/useMonthSelection';
import type { HistoricalRolloverDecision } from '@/lib/historicalRollover';
import {
  buildExpiredMigrationCandidate, buildRollingMigrationCandidate, commitExpiredRollingMigration,
  buildReviewedExpiredMigrationCandidate, buildReviewedRollingMigrationCandidate,
  commitReviewedExpiredRollingMigration, commitReviewedRollingMigration, commitRollingMigration,
  prepareRollingMigration, type PreparedRollingMigration, type RollingMigrationCandidate,
} from '@/lib/rollingMigration';
import {
  getExpiredHistorySlots, getRollingWindowBounds, resolveRollingActiveMonth,
  type BudgetReview, type ProjectionAdjustment,
} from '@/lib/rollingWindow';
import type { ExpenseRecurrence } from '@/lib/types';
import { validateFinancialDoc } from '@/lib/validators';

type Review = {
  prepared: PreparedRollingMigration;
  now: Date;
  recurrences: Record<number, ExpenseRecurrence>;
  decisions: HistoricalRolloverDecision[];
  adjustments: ProjectionAdjustment[];
  openingSavings?: number;
};

type Step =
  | { phase: 'idle' | 'loading' }
  | { phase: 'recurrence'; review: Review }
  | { phase: 'rollover'; review: Review }
  | { phase: 'recovery'; review: Review; currentMonthOffset: number }
  | { phase: 'budget'; review: Review; shortfall: BudgetReview }
  | { phase: 'projection'; review: Review; plan: RollingMigrationCandidate }
  | { phase: 'confirmation'; review: Review; plan: RollingMigrationCandidate }
  | { phase: 'blocked'; message: string };

function MigrationSession({ uid, onComplete, onCancel }: {
  uid: string;
  onComplete: () => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState<Step>({ phase: 'idle' });
  const preparing = useRef(false);

  const reviewPlan = (review: Review) => {
    try {
      const raw = review.prepared.source.data();
      const result = review.openingSavings === undefined
        ? review.decisions.length
          ? buildReviewedRollingMigrationCandidate(raw, review.now, review.decisions, review.recurrences, review.adjustments)
          : buildRollingMigrationCandidate(raw, review.now, review.recurrences, review.adjustments)
        : review.decisions.length
          ? buildReviewedExpiredMigrationCandidate(raw, review.now, review.openingSavings, review.decisions, review.recurrences, review.adjustments)
          : buildExpiredMigrationCandidate(raw, review.now, review.openingSavings, review.recurrences, review.adjustments);
      switch (result.status) {
        case 'ready':
          setStep({ phase: review.adjustments.length ? 'projection' : 'confirmation', review, plan: result.plan });
          break;
        case 'recurrence-review':
          setStep({ phase: 'recurrence', review });
          break;
        case 'expired':
          setStep({ phase: 'recovery', review, currentMonthOffset: result.currentMonthOffset });
          break;
        case 'rollover-review':
          setStep({ phase: 'rollover', review });
          break;
        case 'budget-review':
          setStep({ phase: 'budget', review, shortfall: result });
          break;
        case 'locked-end':
          setStep({ phase: 'blocked', message: 'The saved plan has no unlocked salary month. Review the existing plan before migration.' });
          break;
      }
    } catch (error) {
      console.error('Failed to prepare rolling migration', error);
      setStep({ phase: 'blocked', message: error instanceof Error ? error.message : 'Could not review the financial plan.' });
    }
  };

  const prepare = async () => {
    if (preparing.current) return;
    preparing.current = true;
    setStep({ phase: 'loading' });
    try {
      const prepared = await prepareRollingMigration(db, uid);
      reviewPlan({ prepared, now: new Date(), recurrences: {}, decisions: [], adjustments: [] });
    } catch (error) {
      console.error('Failed to prepare rolling migration backup', error);
      setStep({ phase: 'blocked', message: error instanceof Error ? error.message : 'Could not prepare the backup.' });
    } finally {
      preparing.current = false;
    }
  };

  if (step.phase === 'confirmation') {
    return <RollingMigrationConfirmation
      backupJson={step.review.prepared.backupJson}
      droppedCount={Math.min(60, step.plan.windowStartOffset)}
      onCancel={onCancel}
      onConfirm={async () => {
        if (step.review.openingSavings === undefined) {
          if (step.review.decisions.length) {
            await commitReviewedRollingMigration(db, uid, step.review.prepared, step.plan, step.review.decisions, true, step.review.adjustments);
          } else {
            await commitRollingMigration(db, uid, step.review.prepared, step.plan, true, step.review.adjustments);
          }
        } else {
          if (step.review.decisions.length) {
            await commitReviewedExpiredRollingMigration(db, uid, step.review.prepared, step.plan, step.review.openingSavings, step.review.decisions, true, step.review.adjustments);
          } else {
            await commitExpiredRollingMigration(db, uid, step.review.prepared, step.plan, step.review.openingSavings, true, step.review.adjustments);
          }
        }
        onComplete();
      }}
    />;
  }
  if (step.phase === 'projection') {
    return <ProjectedBudgetPreview
      plan={step.plan}
      adjustments={step.review.adjustments}
      onConfirm={() => setStep({ phase: 'confirmation', review: step.review, plan: step.plan })}
      onRestart={() => reviewPlan({ ...step.review, adjustments: [] })}
      onCancel={onCancel}
    />;
  }
  if (step.phase === 'budget') {
    const saved = validateFinancialDoc(step.review.prepared.source.data()).value;
    const start = saved.startDate ? new Date(`${saved.startDate}T00:00:00`) : DEFAULT_START_DATE;
    return <ProjectedBudgetReview
      key={`${step.shortfall.monthOffset}:${step.shortfall.shortfall}`}
      review={step.shortfall}
      startDate={start}
      salaryDay={saved.salaryDay ?? 25}
      onSubmit={adjustment => reviewPlan({
        ...step.review,
        adjustments: [...step.review.adjustments.filter(item => item.monthOffset !== adjustment.monthOffset), adjustment]
          .sort((a, b) => a.monthOffset - b.monthOffset),
      })}
      onCancel={onCancel}
    />;
  }
  if (step.phase === 'recovery' || step.phase === 'recurrence' || step.phase === 'rollover') {
    const raw = step.review.prepared.source.data();
    const saved = validateFinancialDoc(raw).value;
    const start = saved.startDate ? new Date(`${saved.startDate}T00:00:00`) : DEFAULT_START_DATE;
    if (step.phase === 'rollover') {
      const salaryDay = saved.salaryDay ?? 25;
      const active = resolveRollingActiveMonth(start, 0, saved.data, step.review.now, salaryDay);
      if (active.status !== 'active' && (active.status !== 'expired' || step.review.openingSavings === undefined)) {
        throw new Error('The saved plan requires recovery before rollover review');
      }
      const months = generateMonths(saved.data.length, start, 0, salaryDay);
      return <HistoricalRolloverReview
        data={saved.data}
        varExp={saved.varExp}
        fixed={saved.fixed}
        months={months}
        savingsStartIndex={saved.savingsStartIndex ?? getCurrentMonthIndex(months, step.review.now)}
        dropCount={active.status === 'active' ? getRollingWindowBounds(active.activeIndex, saved.data.length).dropCount : 0}
        expired={active.status === 'expired' && step.review.openingSavings !== undefined
          ? { currentMonthOffset: active.currentMonthOffset, openingSavings: step.review.openingSavings }
          : undefined}
        onConfirm={decisions => reviewPlan({ ...step.review, decisions })}
        onCancel={onCancel}
      />;
    }
    return step.phase === 'recovery'
      ? <ExpiredPlanRecovery
          planStartDate={start}
          salaryDay={saved.salaryDay ?? 25}
          currentMonthOffset={step.currentMonthOffset}
          history={getExpiredHistorySlots(0, saved.data.length, step.currentMonthOffset)}
          onConfirm={openingSavings => reviewPlan({ ...step.review, openingSavings })}
          onCancel={onCancel}
        />
      : <LegacyRecurrenceReview
          fixed={saved.fixed}
          planStartDate={start}
          windowStartOffset={0}
          onConfirm={fixed => reviewPlan({
            ...step.review,
            recurrences: Object.fromEntries(fixed.flatMap((expense, index) =>
              expense.recurrence ? [[index, expense.recurrence]] : [])),
          })}
          onCancel={onCancel}
        />;
  }
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="migration-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg rounded-xl bg-card p-6 shadow-xl">
        <h2 id="migration-title" className="text-xl font-semibold">Move to a rolling financial plan</h2>
        <p className="mt-2 text-sm">Your existing plan will not be changed until you review and confirm the backup.</p>
        {step.phase === 'blocked' && <p role="alert" className="mt-3 text-sm text-red-600">{step.message}</p>}
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onCancel} disabled={step.phase === 'loading'} className="rounded-lg border border-border px-4 py-2">Cancel</button>
          {step.phase === 'idle' && <button type="button" onClick={() => { void prepare(); }} className="rounded-lg bg-primary px-4 py-2 text-white">Prepare migration</button>}
          {step.phase === 'loading' && <p role="status">Preparing backup...</p>}
        </div>
      </div>
    </div>
  );
}

export default function RollingMigrationFlow(props: {
  uid: string;
  onComplete: () => void;
  onCancel: () => void;
}) {
  return <MigrationSession key={props.uid} {...props} />;
}
