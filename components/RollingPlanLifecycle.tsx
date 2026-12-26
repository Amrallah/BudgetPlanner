'use client';

import { useEffect, useRef, useState } from 'react';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import ExpiredPlanRecovery from './ExpiredPlanRecovery';
import HistoricalRolloverReview from './HistoricalRolloverReview';
import { ProjectedBudgetPreview, ProjectedBudgetReview } from './ProjectedBudgetReview';
import { db } from '@/lib/firebase';
import { generateMonths } from '@/lib/hooks/useMonthSelection';
import type { HistoricalRolloverDecision } from '@/lib/historicalRollover';
import {
  buildReviewedExpiredRollingRecoveryCandidate, buildReviewedRollingAdvancementCandidate,
  buildRollingAdvancementCandidate, buildRollingRecoveryCandidate,
} from '@/lib/rollingAdvancement';
import { advanceReviewedRollingPlan, advanceRollingPlan, recoverRollingPlan } from '@/lib/rollingPersistence';
import type { RollingMigrationCandidate } from '@/lib/rollingMigration';
import {
  getExpiredHistorySlots, getRollingWindowBounds, resolveRollingActiveMonth,
  type BudgetReview, type ProjectionAdjustment,
} from '@/lib/rollingWindow';
import { validateFinancialDoc } from '@/lib/validators';

type Snapshot = QueryDocumentSnapshot<DocumentData>;
type Review = {
  now: Date;
  decisions: HistoricalRolloverDecision[];
  adjustments: ProjectionAdjustment[];
  openingSavings?: number;
};
type Step =
  | { phase: 'loading' | 'saving' }
  | { phase: 'recovery'; review: Review; currentMonthOffset: number }
  | { phase: 'rollover'; review: Review }
  | { phase: 'budget'; review: Review; shortfall: BudgetReview }
  | { phase: 'projection' | 'confirmation'; review: Review; plan: RollingMigrationCandidate }
  | { phase: 'blocked'; message: string };

function LifecycleSession({ uid, snapshot, onComplete, onCancel }: {
  uid: string;
  snapshot: Snapshot;
  onComplete: (snapshot: Snapshot) => void;
  onCancel: () => void;
}) {
  const [step, setStep] = useState<Step>({ phase: 'loading' });
  const pending = useRef<{ snapshot: Snapshot; request: ReturnType<typeof advanceRollingPlan> } | null>(null);
  const submitting = useRef(false);
  const completeRef = useRef(onComplete);

  useEffect(() => { completeRef.current = onComplete; }, [onComplete]);

  const reviewPlan = (review: Review) => {
    try {
      const raw = snapshot.data();
      const result = review.openingSavings === undefined
        ? review.decisions.length
          ? buildReviewedRollingAdvancementCandidate(raw, review.now, review.decisions, review.adjustments)
          : buildRollingAdvancementCandidate(raw, review.now, review.adjustments)
        : review.decisions.length
          ? buildReviewedExpiredRollingRecoveryCandidate(raw, review.now, review.openingSavings, review.decisions, review.adjustments)
          : buildRollingRecoveryCandidate(raw, review.now, review.openingSavings, review.adjustments);
      switch (result.status) {
        case 'ready':
          setStep({ phase: review.adjustments.length ? 'projection' : 'confirmation', review, plan: result.plan });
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
        case 'recurrence-review':
          setStep({ phase: 'blocked', message: 'Expense schedules require review before the plan can advance.' });
          break;
        case 'locked-end':
          setStep({ phase: 'blocked', message: 'The saved plan has no unlocked salary month.' });
          break;
        case 'unchanged':
          completeRef.current(snapshot);
          break;
      }
    } catch (error) {
      console.error('Failed to review rolling plan', error);
      setStep({ phase: 'blocked', message: error instanceof Error ? error.message : 'Could not review the financial plan.' });
    }
  };

  useEffect(() => {
    let active = true;
    if (!pending.current || pending.current.snapshot !== snapshot) {
      pending.current = { snapshot, request: advanceRollingPlan(db, uid, snapshot) };
    }
    pending.current.request.then(result => {
      if (!active) return;
      if (result.status === 'advanced') completeRef.current(result.snapshot);
      else if (result.status === 'unchanged') completeRef.current(snapshot);
      else reviewPlan({ now: new Date(), decisions: [], adjustments: [] });
    }).catch(error => {
      if (!active) return;
      console.error('Failed to advance rolling plan', error);
      setStep({ phase: 'blocked', message: error instanceof Error ? error.message : 'Could not advance the financial plan.' });
    });
    return () => { active = false; };
    // The request and its snapshot are bound to this mounted session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, snapshot]);

  const commit = async (review: Review, plan: RollingMigrationCandidate) => {
    if (submitting.current) return;
    submitting.current = true;
    setStep({ phase: 'saving' });
    try {
      const saved = review.openingSavings === undefined
        ? await advanceReviewedRollingPlan(db, uid, snapshot, plan, review.decisions, true, review.adjustments)
        : await recoverRollingPlan(db, uid, snapshot, plan, review.openingSavings, review.decisions, true, review.adjustments);
      onComplete(saved);
    } catch (error) {
      console.error('Failed to save rolling plan review', error);
      setStep({ phase: 'blocked', message: 'The reviewed plan could not be confirmed. Reload before editing.' });
    } finally {
      submitting.current = false;
    }
  };

  if (step.phase === 'projection') {
    return <ProjectedBudgetPreview
      plan={step.plan}
      adjustments={step.review.adjustments}
      onConfirm={() => setStep({ phase: 'confirmation', review: step.review, plan: step.plan })}
      onRestart={() => reviewPlan({ ...step.review, adjustments: [] })}
      onCancel={onCancel}
    />;
  }
  if (step.phase === 'confirmation') {
    const recovering = step.review.openingSavings !== undefined;
    return <div role="dialog" aria-modal="true" aria-label={recovering ? 'Confirm plan recovery' : 'Confirm plan advancement'} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-lg rounded-xl bg-card p-6 shadow-xl">
        <h2 className="text-xl font-semibold">{recovering ? 'Confirm plan recovery' : 'Confirm plan advancement'}</h2>
        <p className="mt-2 text-sm">
          {recovering ? `The confirmed opening savings balance is ${step.review.openingSavings?.toFixed(2)} SEK. ` : ''}
          Reviewed changes will be saved and older periods outside the rolling window will be removed.
        </p>
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onCancel} className="rounded-lg border border-border px-4 py-2">Cancel</button>
          <button type="button" onClick={() => { void commit(step.review, step.plan); }} className="rounded-lg bg-primary px-4 py-2 text-white">
            {recovering ? 'Confirm recovery' : 'Confirm advancement'}
          </button>
        </div>
      </div>
    </div>;
  }
  if (step.phase === 'recovery' || step.phase === 'rollover' || step.phase === 'budget') {
    const raw = snapshot.data();
    const saved = validateFinancialDoc(raw, raw.data.length).value;
    const start = new Date(`${raw.startDate}T00:00:00`);
    if (step.phase === 'budget') {
      return <ProjectedBudgetReview
        key={`${step.shortfall.monthOffset}:${step.shortfall.shortfall}`}
        review={step.shortfall}
        startDate={start}
        salaryDay={raw.salaryDay}
        onSubmit={adjustment => reviewPlan({
          ...step.review,
          adjustments: [...step.review.adjustments.filter(item => item.monthOffset !== adjustment.monthOffset), adjustment]
            .sort((a, b) => a.monthOffset - b.monthOffset),
        })}
        onCancel={onCancel}
      />;
    }
    if (step.phase === 'recovery') {
      const history = getExpiredHistorySlots(raw.windowStartOffset, saved.data.length, step.currentMonthOffset)
        .map(slot => slot.status === 'saved' && saved.data[slot.savedIndex].untracked
          ? { monthOffset: slot.monthOffset, status: 'untracked' as const }
          : slot);
      return <ExpiredPlanRecovery
        planStartDate={start}
        salaryDay={raw.salaryDay}
        currentMonthOffset={step.currentMonthOffset}
        history={history}
        onConfirm={openingSavings => reviewPlan({ ...step.review, openingSavings })}
        onCancel={onCancel}
      />;
    }
    const active = resolveRollingActiveMonth(start, raw.windowStartOffset, saved.data, step.review.now, raw.salaryDay);
    if (active.status !== 'active' && (active.status !== 'expired' || step.review.openingSavings === undefined)) {
      throw new Error('The saved plan requires recovery before rollover review');
    }
    return <HistoricalRolloverReview
      data={saved.data}
      varExp={saved.varExp}
      fixed={saved.fixed}
      months={generateMonths(saved.data.length, start, raw.windowStartOffset, raw.salaryDay)}
      savingsStartIndex={raw.savingsStartIndex}
      windowStartOffset={raw.windowStartOffset}
      dropCount={active.status === 'active' ? getRollingWindowBounds(active.activeIndex, saved.data.length).dropCount : 0}
      expired={active.status === 'expired' && step.review.openingSavings !== undefined
        ? { currentMonthOffset: active.currentMonthOffset, openingSavings: step.review.openingSavings }
        : undefined}
      onConfirm={decisions => reviewPlan({ ...step.review, decisions })}
      onCancel={onCancel}
    />;
  }
  return <div role={step.phase === 'blocked' ? 'alert' : 'status'} className="p-6">
    {step.phase === 'blocked' ? step.message : step.phase === 'saving' ? 'Saving reviewed plan...' : 'Checking your rolling plan...'}
    {step.phase === 'blocked' && <button type="button" onClick={onCancel} className="ml-3 rounded-lg border border-border px-4 py-2">Close</button>}
  </div>;
}

export default function RollingPlanLifecycle(props: {
  uid: string;
  snapshot: Snapshot;
  onComplete: (snapshot: Snapshot) => void;
  onCancel: () => void;
}) {
  return <LifecycleSession key={props.uid} {...props} />;
}
