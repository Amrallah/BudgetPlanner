import { describe, expect, it } from 'vitest';
import { generateMonths } from '@/lib/hooks/useMonthSelection';

describe('rolling month labels and payday dates', () => {
  it('keeps the original payday anchor when history is trimmed at a short month', () => {
    const anchor = new Date(2026, 0, 31);
    const original = generateMonths(8, anchor);
    const shifted = generateMonths(7, anchor, 1);
    expect(shifted.map(month => month.date.getTime())).toEqual(original.slice(1).map(month => month.date.getTime()));
    expect(shifted.map(month => month.name)).toEqual(original.slice(1).map(month => month.name));
    expect(shifted[0].day).toBe(28);
    expect(shifted[1].day).toBe(31);
  });

  it('matches the original month sequence across a year boundary', () => {
    const anchor = new Date(2026, 10, 25);
    expect(generateMonths(4, anchor, 3)).toEqual(generateMonths(7, anchor).slice(3));
  });

  it('uses the configured payday after the original anchor was clamped in February', () => {
    const anchor = new Date(2027, 1, 28);
    const months = generateMonths(3, anchor, 0, 31);
    expect(months.map(month => month.day)).toEqual([28, 31, 30]);
    expect(generateMonths(2, anchor, 1, 31)).toEqual(months.slice(1));
  });

  it('rejects invalid offsets instead of shifting saved data unpredictably', () => {
    expect(() => generateMonths(2, new Date(2026, 0, 1), -1)).toThrow('offset');
    expect(() => generateMonths(2, new Date(2026, 0, 1), 0.5)).toThrow('offset');
  });
});
