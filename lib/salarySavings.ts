import type { DataItem } from './types';

export type SalarySavingsReduction = {
  data: DataItem;
  fromCurrent: number;
  fromPrevious: number;
};

export function applySalarySavingsReduction(params: {
  data: DataItem;
  amount: number;
  previousSavings: number;
}): SalarySavingsReduction | null {
  const { data, amount, previousSavings } = params;
  const currentSavings = data.save + (data.saveBonus ?? 0) + (data.saveExtra ?? 0);
  const fromCurrent = Math.min(amount, Math.max(0, currentSavings));
  const fromPrevious = amount - fromCurrent;
  const availablePrevious = Math.max(0, previousSavings);

  if (fromPrevious > availablePrevious) {
    return null;
  }

  const nextData = { ...data, save: data.save - fromCurrent };
  nextData.salarySavingsDraw = (data.salarySavingsDraw ?? 0) + fromPrevious;

  return { data: nextData, fromCurrent, fromPrevious };
}
