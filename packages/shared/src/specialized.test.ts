import { describe, expect, it } from 'vitest';
import {
  formatBaseQuantity,
  fromBaseQuantity,
  resolveFeatures,
  toBaseQuantity,
} from './specialized';

describe('resolveFeatures', () => {
  it('maps categories to features', () => {
    expect(resolveFeatures({ categoryCode: 'PHARMACY' })['pharmacy.batchExpiry']).toBe(true);
    expect(resolveFeatures({ categoryCode: 'RESTAURANT' })['restaurant.kitchen']).toBe(true);
    expect(resolveFeatures({ categoryCode: 'OTHER' })['restaurant.tables']).toBe(false);
  });
  it('settings override wins over category defaults', () => {
    const f = resolveFeatures({
      categoryCode: 'GROCERY',
      settingsFeatures: { 'pharmacy.batchExpiry': true, 'grocery.weightUnits': false },
    });
    expect(f['pharmacy.batchExpiry']).toBe(true);
    expect(f['grocery.weightUnits']).toBe(false);
  });
});

describe('unit conversion', () => {
  it('converts kg/g, litre/ml, dozen/pcs', () => {
    expect(toBaseQuantity(0.5, 'kg')).toBe(500);
    expect(toBaseQuantity(2, 'kg')).toBe(2000);
    expect(toBaseQuantity(1.5, 'litre')).toBe(1500);
    expect(toBaseQuantity(2, 'dozen')).toBe(24);
    expect(fromBaseQuantity(1500, 'kg')).toBe(1.5);
    expect(formatBaseQuantity(1500, 'kg')).toBe('1.5 kg');
  });
  it('rounds to nearest base unit', () => {
    expect(toBaseQuantity(0.0005, 'kg')).toBe(1);
    expect(toBaseQuantity(0.3333, 'kg')).toBe(333);
  });
});
