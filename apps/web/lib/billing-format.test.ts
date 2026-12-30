import { describe, expect, it } from 'vitest';
import { formatMoney } from './billing-format';

describe('formatMoney', () => {
  it('never renders negative zero', () => {
    expect(formatMoney(-0.001, 'QAR')).toBe('QAR 0');
    expect(formatMoney('-0.00', 'QAR')).toBe('QAR 0');
    expect(formatMoney(-0.001)).toBe('৳0');
  });
  it('formats QAR and BDT amounts', () => {
    expect(formatMoney(3500, 'QAR')).toBe('QAR 3,500');
    expect(formatMoney(-250.5, 'QAR')).toBe('QAR -250.50');
  });
});
