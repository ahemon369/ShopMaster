import { describe, expect, it } from 'vitest';
import { formatBDT, formatTakaBDT, parseTakaToPoisha, takaToPoisha } from './money';

describe('money (integer poisha)', () => {
  it('formats poisha as BDT with lakh grouping', () => {
    expect(formatBDT(0)).toBe('৳0.00');
    expect(formatBDT(123456)).toBe('৳1,234.56');
    expect(formatBDT(123456789)).toBe('৳12,34,567.89');
    expect(formatBDT(-5000)).toBe('-৳50.00');
  });

  it('formats taka strings with lakh grouping for notifications', () => {
    expect(formatTakaBDT('25649.05')).toBe('৳25,649.05');
    expect(formatTakaBDT(1234567.8)).toBe('৳12,34,567.80');
    expect(formatTakaBDT('0.00')).toBe('৳0.00');
  });

  it('parses taka strings into poisha without float errors', () => {
    expect(parseTakaToPoisha('500')).toBe(50000);
    expect(parseTakaToPoisha('1,234.5')).toBe(123450);
    expect(parseTakaToPoisha('৳99.99')).toBe(9999);
    expect(() => parseTakaToPoisha('abc')).toThrow();
    expect(() => parseTakaToPoisha('1.234')).toThrow();
  });

  it('converts taka numbers to poisha', () => {
    expect(takaToPoisha(10.1)).toBe(1010);
  });

  it('rejects non-integer poisha', () => {
    expect(() => formatBDT(10.5)).toThrow();
  });
});
