import { describe, expect, it } from 'vitest';
import { getRollingWindowBounds } from '@/lib/rollingWindow';

describe('rolling salary-month window bounds', () => {
  it.each([
    [0, 60, 0, 1, 0, 61],
    [3, 60, 0, 4, 3, 64],
    [5, 60, 0, 6, 5, 66],
    [6, 60, 1, 7, 5, 66],
    [59, 60, 54, 60, 5, 66],
    [6, 66, 1, 1, 5, 66],
  ])('retains the right past and future months for active index %i and length %i',
    (active, length, drop, append, newActive, total) => {
      expect(getRollingWindowBounds(active, length)).toEqual({
        dropCount: drop,
        appendCount: append,
        activeIndex: newActive,
        totalMonths: total,
      });
    });

  it('does not discard already-planned future months if the active month moves backward', () => {
    expect(getRollingWindowBounds(3, 66)).toEqual({
      dropCount: 0, appendCount: 0, activeIndex: 3, totalMonths: 66,
    });
  });

  it('rejects invalid indices and requests for months beyond the saved plan', () => {
    for (const [active, length] of [[-1, 60], [60, 60], [0, 0], [1.5, 60], [0, Number.NaN]]) {
      expect(() => getRollingWindowBounds(active, length)).toThrow();
    }
  });
});
