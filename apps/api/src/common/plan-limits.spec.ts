import { usageCounts } from './plan-limits';

describe('usageCounts', () => {
  it('counts actual rental properties and units for Home Rent billing', async () => {
    const count = (n: number) => jest.fn().mockResolvedValue(n);
    const prisma = {
      db: {
        branch: { count: count(1) },
        membership: { count: count(2) },
        product: { count: count(0) },
        warehouse: { count: count(0) },
        rentalProperty: { count: count(3) },
        rentalUnit: { count: count(7) },
      },
    } as never;
    await expect(usageCounts(prisma, 'tenant-1')).resolves.toEqual({
      branches: 1, users: 2, products: 0, warehouses: 0, rentalProperties: 3, rentalUnits: 7,
    });
  });
});
