import { describe, expect, it } from 'vitest';
import { resolveRollingActiveMonth } from '@/lib/rollingWindow';

describe('resolving the active rolling salary month', () => {
  const start = new Date(2026, 0, 25);
  const months = Array.from({ length: 10 }, () => ({ monthLocked: false }));

  it('uses the salary day rather than the calendar month', () => {
    expect(resolveRollingActiveMonth(start, 0, months, new Date(2026, 6, 24)))
      .toEqual({ status: 'active', activeIndex: 5 });
    expect(resolveRollingActiveMonth(start, 0, months, new Date(2026, 6, 25)))
      .toEqual({ status: 'active', activeIndex: 6 });
  });

  it('uses the manually advanced month when the clock is behind', () => {
    const locked = months.map((month, i) => ({ ...month, monthLocked: i === 5 || i === 6 }));
    expect(resolveRollingActiveMonth(start, 0, locked, new Date(2026, 6, 20)))
      .toEqual({ status: 'active', activeIndex: 7 });
  });

  it('detects an expired plan instead of mistaking its final month for the current one', () => {
    const shortPlan = [{}, {}];
    const anchor = new Date(2026, 0, 31);
    expect(resolveRollingActiveMonth(anchor, 0, shortPlan, new Date(2026, 2, 30)))
      .toEqual({ status: 'active', activeIndex: 1 });
    expect(resolveRollingActiveMonth(anchor, 0, shortPlan, new Date(2026, 2, 31)))
      .toEqual({ status: 'expired', currentMonthOffset: 2 });
  });

  it('resolves against the original date anchor after months were trimmed', () => {
    expect(resolveRollingActiveMonth(start, 4, months, new Date(2026, 6, 25)))
      .toEqual({ status: 'active', activeIndex: 2 });
  });

  it('uses the configured payday when the original anchor fell in a short month', () => {
    const anchor = new Date(2027, 1, 28);
    expect(resolveRollingActiveMonth(anchor, 0, months, new Date(2027, 2, 30), 31))
      .toEqual({ status: 'active', activeIndex: 0 });
    expect(resolveRollingActiveMonth(anchor, 0, months, new Date(2027, 2, 31), 31))
      .toEqual({ status: 'active', activeIndex: 1 });
  });

  it('does not silently use a locked final month', () => {
    expect(resolveRollingActiveMonth(start, 0, [{ monthLocked: true }], new Date(2026, 0, 25)))
      .toEqual({ status: 'locked-end' });
  });

  it('rejects invalid anchors, offsets, and empty plans', () => {
    expect(() => resolveRollingActiveMonth(new Date(NaN), 0, months, new Date())).toThrow();
    expect(() => resolveRollingActiveMonth(start, -1, months, new Date())).toThrow();
    expect(() => resolveRollingActiveMonth(start, Number.MAX_SAFE_INTEGER, months, new Date())).toThrow();
    expect(() => resolveRollingActiveMonth(start, 0, [], new Date())).toThrow();
  });
});
