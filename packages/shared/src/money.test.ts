import { describe, expect, it } from 'vitest';
import {
  formatBDT,
  formatMoneyAmount,
  formatMoneyMinor,
  formatTakaBDT,
  moneyInWords,
  normalizeCurrency,
  numberToWords,
  parseTakaToPoisha,
  takaToPoisha,
} from './money';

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
  it('formats QAR western-grouped, BDT lakh-grouped, unknown falls back to BDT', () => {
    expect(formatMoneyMinor(350000, 'QAR')).toBe('QAR 3,500.00');
    expect(formatMoneyMinor(123456789, 'QAR')).toBe('QAR 1,234,567.89');
    expect(formatMoneyMinor(-350050, 'QAR')).toBe('-QAR 3,500.50');
    expect(formatMoneyMinor(123456789, 'BDT')).toBe('৳12,34,567.89');
    expect(formatMoneyAmount('3500.00', 'QAR')).toBe('QAR 3,500.00');
    expect(formatMoneyAmount(15000, 'BDT')).toBe('৳15,000.00');
    expect(formatMoneyAmount('abc', 'QAR')).toBe('QAR 0.00');
    expect(normalizeCurrency('QAR')).toBe('QAR');
    expect(normalizeCurrency('USD')).toBe('BDT');
    expect(normalizeCurrency(undefined)).toBe('BDT');
  });

  it('spells amounts in words for contracts (QAR riyal / BDT taka)', () => {
    expect(numberToWords(0)).toBe('Zero');
    expect(numberToWords(3500)).toBe('Three Thousand Five Hundred');
    expect(numberToWords(1234567)).toBe(
      'One Million Two Hundred Thirty-Four Thousand Five Hundred Sixty-Seven',
    );
    expect(moneyInWords(350000, 'QAR')).toBe('Three Thousand Five Hundred Qatari Riyal only');
    expect(moneyInWords(1500000, 'BDT')).toBe('Fifteen Thousand Taka only');
    expect(moneyInWords(350050, 'QAR')).toBe(
      'Three Thousand Five Hundred Qatari Riyal and Fifty Dirham only',
    );
    expect(moneyInWords(0, 'QAR')).toBe('Zero Qatari Riyal only');
    expect(() => numberToWords(-1)).toThrow();
  });
});
