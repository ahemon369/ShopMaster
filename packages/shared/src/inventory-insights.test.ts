import { describe, expect, it } from 'vitest';
import { computeInventoryInsight } from './inventory-insights';

const params = { deadDays: 60, leadDays: 7, safetyDays: 3, coverDays: 14 };
const base = {
  stock: 10,
  soldLast30Days: 0,
  daysSinceLastSale: null,
  ageDays: 10,
  reorderLevel: 0,
  unitCostPoisha: 10000,
};

describe('computeInventoryInsight', () => {
  it('velocity, days left, reorder point and suggested qty', () => {
    // 60 sold / 30d = 2/day; stock 10 -> 5 days left.
    // reorder point = ceil(2 x (7+3)) = 20; stock 10 <= 20 -> reorder.
    // order up to 14 days = 28 -> suggest 18.
    const r = computeInventoryInsight(
      { ...base, soldLast30Days: 60, daysSinceLastSale: 1 },
      params,
    );
    expect(r.velocityPerDay).toBe(2);
    expect(r.daysOfStockLeft).toBe(5);
    expect(r.reorderPoint).toBe(20);
    expect(r.needsReorder).toBe(true);
    expect(r.suggestedQty).toBe(18);
    expect(r.estimatedReorderCostPoisha).toBe(18 * 10000);
    expect(r.dead).toBe(false);
  });

  it('manual reorder level wins over velocity point', () => {
    const r = computeInventoryInsight(
      { ...base, stock: 4, soldLast30Days: 3, daysSinceLastSale: 2, reorderLevel: 5 },
      params,
    );
    expect(r.reorderPoint).toBe(5);
    expect(r.needsReorder).toBe(true);
    // ceil(0.1 x 14) = 2, already have 4 -> still suggest at least 1.
    expect(r.suggestedQty).toBe(1);
  });

  it('healthy stock does not need reorder', () => {
    const r = computeInventoryInsight(
      { ...base, stock: 100, soldLast30Days: 30, daysSinceLastSale: 0 },
      params,
    );
    expect(r.needsReorder).toBe(false);
    expect(r.suggestedQty).toBe(0);
    expect(r.daysOfStockLeft).toBe(100);
  });

  it('out of stock fast mover needs reorder', () => {
    const r = computeInventoryInsight(
      { ...base, stock: 0, soldLast30Days: 30, daysSinceLastSale: 3 },
      params,
    );
    expect(r.needsReorder).toBe(true);
    expect(r.daysOfStockLeft).toBe(0);
    expect(r.suggestedQty).toBe(14);
    expect(r.dead).toBe(false);
  });

  it('dead when last sale is older than the window, value at cost', () => {
    const r = computeInventoryInsight({ ...base, daysSinceLastSale: 75 }, params);
    expect(r.dead).toBe(true);
    expect(r.deadValuePoisha).toBe(10 * 10000);
    expect(r.suggestion).toBe('DISCOUNT');
    expect(r.needsReorder).toBe(false);
  });

  it('never-sold young product is not dead yet; old one is clearance', () => {
    expect(computeInventoryInsight(base, params).dead).toBe(false);
    const old = computeInventoryInsight({ ...base, ageDays: 120 }, params);
    expect(old.dead).toBe(true);
    expect(old.suggestion).toBe('CLEARANCE');
  });

  it('dead window filter and promote suggestion at 30 days', () => {
    const r = computeInventoryInsight(
      { ...base, daysSinceLastSale: 35 },
      { ...params, deadDays: 30 },
    );
    expect(r.dead).toBe(true);
    expect(r.suggestion).toBe('PROMOTE');
    expect(computeInventoryInsight({ ...base, daysSinceLastSale: 35 }, params).dead).toBe(false);
  });

  it('returns exceeding sales floor velocity at zero', () => {
    const r = computeInventoryInsight(
      { ...base, soldLast30Days: -5, daysSinceLastSale: 1 },
      params,
    );
    expect(r.velocityPerDay).toBe(0);
    expect(r.daysOfStockLeft).toBeNull();
    expect(r.needsReorder).toBe(false);
  });
});
