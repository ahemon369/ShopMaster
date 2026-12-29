/**
 * Dead-stock + reorder-suggestion math (Step 4 unique features).
 *
 * Pure functions over real aggregates: current branch stock, net units sold
 * in the last 30 days (quantity - returnedQuantity on completed sales),
 * last sale date and product age. Money stays integer poisha.
 *
 * - velocityPerDay = soldLast30Days / 30
 * - reorderPoint   = max(manual reorderLevel, ceil(velocity x (lead + safety)))
 * - needsReorder   = velocity > 0 and stock <= reorderPoint
 * - suggestedQty   = order up to `coverDays` of velocity, at least 1
 * - dead           = stock > 0 and (no sale for >= deadDays, or never sold
 *                    and the product itself is at least deadDays old)
 */

export type DeadStockSuggestion = 'PROMOTE' | 'DISCOUNT' | 'CLEARANCE';

export interface InventoryInsightInput {
  stock: number;
  /** Net units sold in the last 30 days (returns subtracted, floored at 0). */
  soldLast30Days: number;
  /** Whole days since the last completed sale; null = never sold. */
  daysSinceLastSale: number | null;
  /** Whole days since the product was created. */
  ageDays: number;
  /** Manual reorder level from product/variant settings. */
  reorderLevel: number;
  unitCostPoisha: number;
}

export interface InventoryInsightParams {
  deadDays: number;
  leadDays: number;
  safetyDays: number;
  coverDays: number;
}

export interface InventoryInsight {
  velocityPerDay: number;
  daysOfStockLeft: number | null;
  reorderPoint: number;
  needsReorder: boolean;
  suggestedQty: number;
  estimatedReorderCostPoisha: number;
  dead: boolean;
  deadValuePoisha: number;
  suggestion: DeadStockSuggestion | null;
}

export function computeInventoryInsight(
  input: InventoryInsightInput,
  params: InventoryInsightParams,
): InventoryInsight {
  const sold = Math.max(0, input.soldLast30Days);
  const velocityPerDay = sold / 30;
  const daysOfStockLeft =
    velocityPerDay > 0 ? Math.floor(Math.max(0, input.stock) / velocityPerDay) : null;
  const velocityPoint = Math.ceil(velocityPerDay * (params.leadDays + params.safetyDays));
  const reorderPoint = Math.max(input.reorderLevel, velocityPoint);
  const needsReorder = velocityPerDay > 0 && input.stock <= reorderPoint;
  const suggestedQty = needsReorder
    ? Math.max(1, Math.ceil(velocityPerDay * params.coverDays) - input.stock)
    : 0;
  const idleDays = input.daysSinceLastSale ?? input.ageDays;
  const dead = input.stock > 0 && idleDays >= params.deadDays;
  const suggestion: DeadStockSuggestion | null = !dead
    ? null
    : idleDays >= 90
      ? 'CLEARANCE'
      : idleDays >= 60
        ? 'DISCOUNT'
        : 'PROMOTE';
  return {
    velocityPerDay: Math.round(velocityPerDay * 10000) / 10000,
    daysOfStockLeft,
    reorderPoint,
    needsReorder,
    suggestedQty,
    estimatedReorderCostPoisha: suggestedQty * Math.max(0, input.unitCostPoisha),
    dead,
    deadValuePoisha: dead ? input.stock * Math.max(0, input.unitCostPoisha) : 0,
    suggestion,
  };
}
