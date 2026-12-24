#!/usr/bin/env node
/**
 * ShopMaster deployment verification (Phase 16). No dependencies (Node >= 18).
 *
 * Read-only by default — safe against staging/production:
 *   WEB_URL=https://shopmaster-web.vercel.app \
 *   API_URL=https://shopmaster-api-production.up.railway.app \
 *   node scripts/verify-production.mjs
 *
 * --smoke additionally registers a disposable business and exercises
 * register -> category/product/stock -> POS sale -> dashboard -> tenant
 * isolation -> subscription trial. Created data REMAINS (no tenant-delete
 * API); the test email is printed. Run --smoke against staging/local only,
 * never real production without explicit approval.
 */
import { randomUUID } from 'node:crypto';

const WEB_URL = (process.env.WEB_URL ?? 'https://shopmaster-web.vercel.app').replace(/\/$/, '');
const API_BASE = (process.env.API_URL ?? 'https://shopmaster-api-production.up.railway.app')
  .replace(/\/$/, '')
  .replace(/\/api\/v1$/, '');
const API = `${API_BASE}/api/v1`;
const SMOKE = process.argv.includes('--smoke');
const isLocal = /localhost|127\.0\.0\.1/.test(API_BASE);

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (ok) passed++;
  else failed++;
}
function warn(name, detail = '') {
  console.log(`WARN  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function req(url, init = {}, token) {
  const headers = { 'Content-Type': 'application/json', ...(init.headers ?? {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(url, { ...init, headers, redirect: 'manual' });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* html/text */
  }
  return { res, body, text };
}
const api = (path, init, token) => req(`${API}${path}`, init, token);
const post = (path, data, token) =>
  api(path, { method: 'POST', body: JSON.stringify(data) }, token);

async function readOnly() {
  console.log(`Web: ${WEB_URL}\nAPI: ${API}\nMode: ${SMOKE ? 'read-only + smoke' : 'read-only'}\n`);

  const home = await req(`${WEB_URL}/`);
  check('web home 200', home.res.status === 200, `status ${home.res.status}`);
  check('web title mentions ShopMaster', /<title>[^<]*ShopMaster/i.test(home.text));
  const login = await req(`${WEB_URL}/login`);
  check('web /login 200', login.res.status === 200, `status ${login.res.status}`);

  const webHeaders = home.res.headers;
  check(
    'web security headers (CSP + nosniff)',
    Boolean(webHeaders.get('content-security-policy')) &&
      webHeaders.get('x-content-type-options') === 'nosniff',
  );

  const health = await api('/health');
  check('api health ok', health.res.status === 200 && health.body?.status === 'ok');
  check(
    'api security headers (nosniff, no X-Powered-By)',
    health.res.headers.get('x-content-type-options') === 'nosniff' &&
      !health.res.headers.get('x-powered-by'),
  );
  const ready = await api('/health/ready');
  check(
    'api ready: database + redis ok',
    ready.body?.database === 'ok' && ready.body?.redis === 'ok',
    JSON.stringify({ database: ready.body?.database, redis: ready.body?.redis }),
  );

  const plans = await api('/billing/plans');
  const planList = Array.isArray(plans.body) ? plans.body : (plans.body?.items ?? []);
  check('subscription plans seeded', plans.res.status === 200 && planList.length >= 4,
    `${planList.length} plans`);
  const types = await api('/business-types');
  const typeList = Array.isArray(types.body) ? types.body : (types.body?.items ?? []);
  check('business types seeded (11)', types.res.status === 200 && typeList.length === 11,
    `${typeList.length} types`);

  // CORS preflight must echo exactly the web origin (never wildcard).
  const preflight = await fetch(`${API}/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: WEB_URL,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  check(
    'CORS preflight exact web origin',
    preflight.headers.get('access-control-allow-origin') === WEB_URL,
    `allow-origin=${preflight.headers.get('access-control-allow-origin')}`,
  );
  const evil = await fetch(`${API}/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://evil.example.com',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  check(
    'CORS rejects foreign origin',
    evil.headers.get('access-control-allow-origin') !== 'https://evil.example.com',
  );

  const swagger = await req(`${API_BASE}/api/docs`);
  if (isLocal) warn('swagger check skipped on localhost (dev exposes /api/docs)');
  else check('swagger not exposed in production (404)', swagger.res.status === 404,
    `status ${swagger.res.status}`);

  const unauth = await api('/products');
  check('protected endpoint without token is 401', unauth.res.status === 401,
    `status ${unauth.res.status}`);
}

async function smoke() {
  if (!isLocal && !/staging|railway\.app|vercel\.app/.test(API_BASE)) {
    console.log(
      '\nREFUSING --smoke: API URL does not look like local/staging. ' +
        'Smoke creates a real tenant that remains in the database.',
    );
    failed++;
    return;
  }
  console.log('\n-- smoke (creates a disposable tenant; data remains) --');
  const stamp = Date.now();
  const email = `verify-smoke-${stamp}@example.com`;
  const password = `Verify-${randomUUID()}!`;
  const reg = await post('/auth/register', {
    shopName: `Verify Smoke ${stamp}`,
    businessTypeCode: 'GROCERY',
    ownerName: 'Verify Smoke',
    email,
    password,
  });
  check('smoke register + business creation', reg.res.status < 300 && Boolean(reg.body?.accessToken),
    `status ${reg.res.status}, tenant email ${email}`);
  const token = reg.body?.accessToken;
  if (!token) return;

  const loginRes = await post('/auth/login', { email, password });
  check('smoke login', loginRes.res.status === 200 && Boolean(loginRes.body?.accessToken));

  const me = await api('/auth/me', { method: 'GET' }, token);
  const branchId = me.body?.branches?.[0]?.id;
  check('smoke main branch provisioned', Boolean(branchId));

  const sub = await api('/billing/subscription', { method: 'GET' }, token);
  check(
    'smoke subscription trial active',
    ['TRIAL', 'TRIALING', 'ACTIVE'].includes(sub.body?.subscription?.status ?? ''),
    `status=${sub.body?.subscription?.status} plan=${sub.body?.subscription?.plan?.code}`,
  );

  const units = await api('/units', { method: 'GET' }, token);
  const unitId = (Array.isArray(units.body) ? units.body : units.body?.items)?.[0]?.id;
  const category = await post('/categories', { name: `Verify Category ${stamp}` }, token);
  check('smoke category created', category.res.status < 300 && Boolean(category.body?.id));

  const product = await post(
    '/products',
    {
      name: `Verify Product ${stamp}`,
      categoryId: category.body?.id,
      unitId,
      sku: `VERIFY-${stamp}`,
      costPricePoisha: 42000,
      salePricePoisha: 48000,
      reorderLevel: 1,
      branchId,
      openingQuantity: 10,
    },
    token,
  );
  check('smoke product + opening stock', product.res.status < 300 && Boolean(product.body?.id),
    `status ${product.res.status}`);

  const sale = await post(
    '/sales',
    {
      branchId,
      items: [{ productId: product.body?.id, quantity: 2 }],
      payments: [{ method: 'CASH', amount: 960 }],
      idempotencyKey: randomUUID(),
    },
    token,
  );
  check(
    'smoke POS sale (2 x ৳480 = ৳960)',
    sale.res.status < 300 && Number(sale.body?.totalAmount) === 960,
    `invoice=${sale.body?.invoiceNo} total=${sale.body?.totalAmount}`,
  );

  const dash = await api('/dashboard/summary?preset=today', { method: 'GET' }, token);
  check(
    'smoke dashboard reflects sale',
    Number(dash.body?.metrics?.totalRevenue) >= 960 && dash.body?.metrics?.totalOrders >= 1,
    `revenue=${dash.body?.metrics?.totalRevenue} orders=${dash.body?.metrics?.totalOrders}`,
  );

  // Tenant isolation: a second tenant must not read the first tenant's product.
  const email2 = `verify-smoke-b-${stamp}@example.com`;
  const reg2 = await post('/auth/register', {
    shopName: `Verify Smoke B ${stamp}`,
    businessTypeCode: 'GROCERY',
    ownerName: 'Verify Smoke B',
    email: email2,
    password,
  });
  const token2 = reg2.body?.accessToken;
  const cross = await api(`/products/${product.body?.id}`, { method: 'GET' }, token2);
  check('smoke tenant isolation (cross-tenant product read denied)',
    [403, 404].includes(cross.res.status), `status ${cross.res.status}`);
  console.log(`Smoke tenants remain in DB: ${email}, ${email2} (delete manually if desired)`);
}

await readOnly();
if (SMOKE) await smoke();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
