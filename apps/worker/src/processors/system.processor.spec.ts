import type { Job } from 'bullmq';
import { processSystemJob } from './system.processor';

describe('processSystemJob', () => {
  it('acknowledges a ping job', async () => {
    const job = { name: 'ping', id: '1', data: {} } as Job;
    await expect(processSystemJob(job)).resolves.toEqual({ ok: true, job: 'ping' });
  });
});
