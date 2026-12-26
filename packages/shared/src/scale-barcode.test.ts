import { describe, expect, it } from 'vitest';
import { parseScaleBarcode, weightLineTotalPoisha } from './scale-barcode';

describe('parseScaleBarcode', () => {
  it('parses prefix 21 item code and 500g weight', () => {
    expect(parseScaleBarcode('2100123005000')).toEqual({
      prefix: '21',
      itemCode: '00123',
      weightGrams: 500,
      weightKg: 0.5,
    });
  });

  it('parses 1.25kg', () => {
    expect(parseScaleBarcode('2500456012506')?.weightKg).toBe(1.25);
  });

  it('rejects non-scale prefix, bad check digit, zero weight, short code', () => {
    expect(parseScaleBarcode('3000123005002')).toBeNull();
    expect(parseScaleBarcode('2100123005001')).toBeNull();
    expect(parseScaleBarcode('2100123000005')).toBeNull();
    expect(parseScaleBarcode('2100123')).toBeNull();
    expect(parseScaleBarcode('ABC')).toBeNull();
  });
});

describe('weightLineTotalPoisha', () => {
  it('500g at ৳600/kg = ৳300', () => {
    expect(weightLineTotalPoisha(60000, 500)).toBe(30000);
  });
  it('250g at ৳333/kg rounds to poisha', () => {
    expect(weightLineTotalPoisha(33300, 250)).toBe(8325);
  });
});
