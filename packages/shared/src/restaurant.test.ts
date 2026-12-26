import { describe, expect, it } from 'vitest';
import { splitBillPoisha } from './restaurant';

describe('splitBillPoisha', () => {
  it('splits evenly when divisible', () => {
    expect(splitBillPoisha(10000, 4)).toEqual([2500, 2500, 2500, 2500]);
  });

  it('assigns remainder poisha to first shares, exact sum', () => {
    expect(splitBillPoisha(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitBillPoisha(9999, 10)).toEqual([1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 999]);
    expect(splitBillPoisha(1, 2)).toEqual([1, 0]);
  });

  it('always sums exactly to total for all share counts', () => {
    for (const total of [0, 1, 99, 12345, 100000, 777777]) {
      for (let shares = 2; shares <= 10; shares++) {
        const parts = splitBillPoisha(total, shares);
        expect(parts).toHaveLength(shares);
        expect(parts.reduce((s, p) => s + p, 0)).toBe(total);
        expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('rejects invalid input', () => {
    expect(() => splitBillPoisha(100, 1)).toThrow();
    expect(() => splitBillPoisha(100, 11)).toThrow();
    expect(() => splitBillPoisha(-5, 2)).toThrow();
    expect(() => splitBillPoisha(10.5, 2)).toThrow();
  });
});
