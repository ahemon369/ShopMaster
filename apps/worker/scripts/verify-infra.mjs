/**
 * Infrastructure verification (Phase 0.5).
 *
 * Usage (from repo root, after `pnpm build:packages`):
 *   node --env-file=.env apps/worker/scripts/verify-infra.mjs [--write-test] [--enqueue-only]
 *
 * Checks, using only environment variables (never prints secrets):
 *   1. PostgreSQL: SELECT 1, tenant count, and (with --write-test) an
 *      insert+delete round-trip proving write persistence on the DEV db.
 *   2. Redis: PING over the configured connection (rediss:// TLS for Upstash).
 *   3. BullMQ: enqueue a real `system` ping job and wait for the worker to
 *      complete it (start the worker first: `pnpm dev:worker`).
 *      With --enqueue-only it does not wait for completion.
 *
 * Exit codes: 0 = all configured checks passed, 1 = a check failed,
 * 2 = required configuration missing.
 */
import { Queue, QueueEvents } from 'bullmq';
import IORedis from 'ioredis';

const args = new Set(process.argv.slice(2));
const writeTest = args.has('--write-test');
const enqueueOnly = args.has('--enqueue-only');

function maskUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.protocol}//${u.hostname}:${u.port || '(default)'}${u.pathname}`;
  } catch {
    return '(unparseable URL)';
  }
}

function redisOptions() {
  return {
    maxRetriesPerRequest: null, // required by BullMQ
    enableReadyCheck: false, // recommended for Upstash
    retryStrategy: (attempt) => Math.min(attempt * 500, 10_000),
  };
}

let failures = 0;
let missing = 0;

async function checkDatabase() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.log('✗ DATABASE_URL is not set — skipping PostgreSQL check');
    missing++;
    return;
  }
  console.log(`→ PostgreSQL ${maskUrl(url)}`);
  if (!process.env.DIRECT_URL) {
    console.log('  ! DIRECT_URL is not set (required for Prisma migrations)');
    missing++;
  }
  const { prisma } = await import('@shopmaster/db');
  try {
    await prisma.$queryRaw`SELECT 1`;
    const tenants = await prisma.tenant.count();
    console.log(`  ✓ SELECT 1 ok, tenants table reachable (${tenants} rows)`);
    if (writeTest) {
      const row = await prisma.auditLog.create({
        data: { action: 'infra.verify', entityType: 'InfraCheck' },
      });
      const found = await prisma.auditLog.findUnique({ where: { id: row.id } });
      await prisma.auditLog.delete({ where: { id: row.id } });
      if (!found) throw new Error('write-test row not found after insert');
      console.log('  ✓ write persistence ok (insert → read → delete round-trip)');
    }
  } catch (err) {
    failures++;
    console.log(`  ✗ PostgreSQL check failed: ${err.message.split('\n')[0]}`);
    console.log('    Hint: run migrations first (pnpm db:deploy) against the DEV database.');
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function checkRedisAndQueue() {
  const url = process.env.REDIS_URL;
  if (!url) {
    console.log('✗ REDIS_URL is not set — skipping Redis/BullMQ checks');
    missing++;
    return;
  }
  console.log(`→ Redis ${maskUrl(url)}${url.startsWith('rediss://') ? ' (TLS)' : ''}`);
  const connection = new IORedis(url, redisOptions());
  connection.on('error', () => {}); // reported via check results below
  const queue = new Queue('system', { connection });
  const eventsConnection = new IORedis(url, redisOptions());
  eventsConnection.on('error', () => {});
  const events = new QueueEvents('system', { connection: eventsConnection });
  try {
    const pong = await connection.ping();
    if (pong !== 'PONG') throw new Error(`unexpected PING reply: ${pong}`);
    console.log('  ✓ PING ok');

    const job = await queue.add('ping', { source: 'verify-infra', at: new Date().toISOString() });
    console.log(`  ✓ BullMQ job enqueued (id ${job.id})`);
    if (enqueueOnly) {
      console.log('  … --enqueue-only: not waiting for worker completion');
      return;
    }
    await events.waitUntilReady();
    const result = await job.waitUntilFinished(events, 15_000);
    console.log(`  ✓ BullMQ job completed by worker: ${JSON.stringify(result)}`);
  } catch (err) {
    failures++;
    console.log(`  ✗ Redis/BullMQ check failed: ${err.message.split('\n')[0]}`);
    console.log('    Hint: is the worker running? Start it with: pnpm dev:worker');
  } finally {
    await events.close().catch(() => {});
    await queue.close().catch(() => {});
    eventsConnection.disconnect();
    connection.disconnect();
  }
}

await checkDatabase();
await checkRedisAndQueue();

if (missing > 0) {
  console.log(`\nResult: ${missing} required variable(s) missing — see docs/INFRASTRUCTURE.md`);
  process.exit(2);
}
if (failures > 0) {
  console.log(`\nResult: ${failures} check(s) FAILED`);
  process.exit(1);
}
console.log('\nResult: all infrastructure checks passed ✓');
process.exit(0);
