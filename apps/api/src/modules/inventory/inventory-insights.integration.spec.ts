/** Dead stock + reorder insights integration: velocity/dead/reorder math
 * with backdated sales, supplier lookup, CSV export, tenant isolation.
 * Local PG only. */
import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { AppModule } from '../../app.module';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';

const rootEnvPath = join(__dirname, '../../../../../.env');
const hasLocalEnv = existsSync(rootEnvPath);
if (hasLocalEnv) {
  for (const line of readFileSync(rootEnvPath, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m?.[1] && m[2] !== undefined && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const describeLocal = hasLocalEnv && process.env.DATABASE_URL ? describe : describe.skip;
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000);

describeLocal('Inventory insights (integration)', () => {
  let app: INestApplication;
  const stamp = Date.now().toString(36);
  const emails = [`ins-a-${stamp}@test.example`, `ins-b-${stamp}@test.example`];
  const tenantIds: string[] = [];
  let tokenA = '';
  let tokenB = '';
  let branchId = '';
  const http = () => request(app.getHttpServer());
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    const register = async (email: string, shop: string) => {
      const res = await http()
        .post('/api/v1/auth/register')
        .send({
          shopName: `${shop} ${stamp}`,
          businessTypeCode: 'MOBILE_SHOP',
          ownerName: 'Owner',
          email,
          password: 'password-12345',
        })
        .expect(201);
      tenantIds.push(res.body.tenant.id);
      return res.body.accessToken as string;
    };
    tokenA = await register(emails[0]!, 'Insights A');
    tokenB = await register(emails[1]!, 'Insights B');
    const me = await http().get('/api/v1/auth/me').set(auth(tokenA)).expect(200);
    branchId = me.body.branches[0].id;
    const units = await http().get('/api/v1/units').set(auth(tokenA)).expect(200);
    const pcsId = units.body.find((u: { shortCode: string }) => u.shortCode === 'pcs').id;
    const mkProduct = async (name: string, cost: number, stock: number) => {
      const res = await http()
        .post('/api/v1/products')
        .set(auth(tokenA))
        .send({
          name,
          unitId: pcsId,
          sku: `${name}-${stamp}`,
          costPricePoisha: cost,
          salePricePoisha: cost * 2,
          branchId,
          openingQuantity: stock,
        })
        .expect(201);
      return res.body.id as string;
    };
    const fastId = await mkProduct('FastPhone', 10000, 10);
    const deadId = await mkProduct('DeadOld', 5000, 8);
    const neverOldId = await mkProduct('NeverOld', 2000, 3);
    await mkProduct('NeverYoung', 2000, 5);
    const cancelledId = await mkProduct('CancelledOnly', 3000, 4);

    const { prisma } = await import('@shopmaster/db');
    const tenantId = tenantIds[0]!;
    // NeverOld is 120 days old and never sold.
    await prisma.product.update({
      where: { id: neverOldId },
      data: { createdAt: daysAgo(120) },
    });
    const mkSale = (
      invoiceNo: string,
      productId: string,
      quantity: number,
      soldAt: Date,
      status: 'COMPLETED' | 'CANCELLED' = 'COMPLETED',
      returnedQuantity = 0,
    ) =>
      prisma.sale.create({
        data: {
          tenantId,
          branchId,
          invoiceNo,
          status,
          soldAt,
          items: {
            create: {
              tenantId,
              productId,
              productName: 'seed',
              quantity,
              returnedQuantity,
              unitPrice: 200,
              costPrice: 100,
              lineTotal: quantity * 200,
            },
          },
        },
      });
    // FastPhone: 60 sold 5 days ago, 10 returned -> net 50... use 70-10=60 net.
    await mkSale(`INS-F-${stamp}`, fastId, 70, daysAgo(5), 'COMPLETED', 10);
    // DeadOld: last sale 75 days ago.
    await mkSale(`INS-D-${stamp}`, deadId, 2, daysAgo(75));
    // CancelledOnly: only a cancelled sale -> no velocity, no last sale.
    await mkSale(`INS-C-${stamp}`, cancelledId, 30, daysAgo(2), 'CANCELLED');
    // Supplier for FastPhone at ৳90 unit cost.
    const supplier = await prisma.supplier.create({
      data: { tenantId, name: `Insight Supplier ${stamp}` },
    });
    await prisma.purchase.create({
      data: {
        tenantId,
        branchId,
        supplierId: supplier.id,
        purchaseNo: `INS-P-${stamp}`,
        status: 'RECEIVED',
        purchasedAt: daysAgo(20),
        items: {
          create: {
            tenantId,
            productId: fastId,
            productName: 'FastPhone',
            quantity: 100,
            receivedQuantity: 100,
            unitCost: 90,
            lineTotal: 9000,
          },
        },
      },
    });
  }, 120_000);

  afterAll(async () => {
    const { prisma } = await import('@shopmaster/db');
    await prisma.tenant.deleteMany({ where: { id: { in: tenantIds } } });
    await prisma.user.deleteMany({ where: { email: { in: emails } } });
    await app.close();
  }, 60_000);

  it('dead stock, reorder math, supplier and summary', async () => {
    const res = await http()
      .get(`/api/v1/inventory/insights?branchId=${branchId}`)
      .set(auth(tokenA))
      .expect(200);
    const deadNames = res.body.deadStock.map((r: any) => r.productName);
    expect(deadNames).toEqual(expect.arrayContaining(['DeadOld', 'NeverOld']));
    expect(deadNames).not.toContain('NeverYoung');
    expect(deadNames).not.toContain('FastPhone');
    expect(deadNames).not.toContain('CancelledOnly');
    const deadOld = res.body.deadStock.find((r: any) => r.productName === 'DeadOld');
    expect(deadOld).toMatchObject({
      stock: 8,
      daysSinceLastSale: 75,
      deadValuePoisha: 8 * 5000,
      suggestion: 'DISCOUNT',
    });
    const neverOld = res.body.deadStock.find((r: any) => r.productName === 'NeverOld');
    expect(neverOld).toMatchObject({
      lastSaleDate: null,
      daysSinceLastSale: null,
      deadValuePoisha: 3 * 2000,
      suggestion: 'CLEARANCE',
    });
    expect(res.body.summary.deadStockValuePoisha).toBe(8 * 5000 + 3 * 2000);
    expect(res.body.summary.deadSkus).toBe(2);

    // FastPhone: net 60/30d = 2/day, stock 10 -> 5 days left,
    // reorder point ceil(2*(7+3))=20, suggest ceil(2*14)-10=18,
    // estimated at last supplier cost ৳90 -> 18*9000 poisha.
    expect(res.body.reorder).toHaveLength(1);
    expect(res.body.reorder[0]).toMatchObject({
      productName: 'FastPhone',
      stock: 10,
      soldLast30Days: 60,
      velocityPerDay: 2,
      daysOfStockLeft: 5,
      reorderPoint: 20,
      suggestedQty: 18,
      supplierName: `Insight Supplier ${stamp}`,
      lastUnitCostPoisha: 9000,
      estimatedReorderCostPoisha: 18 * 9000,
    });
    expect(res.body.summary.reorderCount).toBe(1);
    expect(res.body.summary.estimatedReorderCostPoisha).toBe(18 * 9000);
    expect(res.body.fastMovers[0].productName).toBe('FastPhone');
  });

  it('deadDays window and lead time change results', async () => {
    const d90 = await http()
      .get(`/api/v1/inventory/insights?branchId=${branchId}&deadDays=90`)
      .set(auth(tokenA))
      .expect(200);
    expect(d90.body.deadStock.map((r: any) => r.productName)).toEqual(['NeverOld']);
    // Lead 1 + safety 0 -> reorder point ceil(2*1)=2, stock 10 -> no reorder.
    const lead = await http()
      .get(`/api/v1/inventory/insights?branchId=${branchId}&leadDays=1&safetyDays=0`)
      .set(auth(tokenA))
      .expect(200);
    expect(lead.body.reorder).toHaveLength(0);
    await http().get('/api/v1/inventory/insights?deadDays=45').set(auth(tokenA)).expect(400);
  });

  it('CSV export and tenant isolation', async () => {
    const deadCsv = await http()
      .get(`/api/v1/inventory/insights/export.csv?type=dead&branchId=${branchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(deadCsv.text).toContain('DeadOld');
    expect(deadCsv.text).toContain('DISCOUNT');
    const reorderCsv = await http()
      .get(`/api/v1/inventory/insights/export.csv?type=reorder&branchId=${branchId}`)
      .set(auth(tokenA))
      .expect(200);
    expect(reorderCsv.text).toContain('FastPhone');
    expect(reorderCsv.text).toContain('Insight Supplier');

    const other = await http().get('/api/v1/inventory/insights').set(auth(tokenB)).expect(200);
    expect(other.body.deadStock).toHaveLength(0);
    expect(other.body.reorder).toHaveLength(0);
    expect(other.body.summary.deadStockValuePoisha).toBe(0);
    // Cross-tenant branch access is rejected.
    const cross = await http()
      .get(`/api/v1/inventory/insights?branchId=${branchId}`)
      .set(auth(tokenB));
    expect([403, 404]).toContain(cross.status);
  });
});
