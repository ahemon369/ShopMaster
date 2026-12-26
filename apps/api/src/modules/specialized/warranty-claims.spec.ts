import {
  WARRANTY_CLAIM_STATUSES,
  WARRANTY_CLAIM_TRANSITIONS,
} from './specialized.module';

describe('warranty claim lifecycle (unit)', () => {
  it('forward-only transitions, REJECTED only early, terminal states closed', () => {
    expect(WARRANTY_CLAIM_TRANSITIONS.RECEIVED).toEqual(['IN_SERVICE', 'REJECTED']);
    expect(WARRANTY_CLAIM_TRANSITIONS.IN_SERVICE).toEqual(['READY', 'REJECTED']);
    expect(WARRANTY_CLAIM_TRANSITIONS.READY).toEqual(['DELIVERED']);
    expect(WARRANTY_CLAIM_TRANSITIONS.DELIVERED).toEqual([]);
    expect(WARRANTY_CLAIM_TRANSITIONS.REJECTED).toEqual([]);
  });

  it('no status can transition backwards or to itself', () => {
    const order = ['RECEIVED', 'IN_SERVICE', 'READY', 'DELIVERED'];
    for (const status of WARRANTY_CLAIM_STATUSES) {
      for (const next of WARRANTY_CLAIM_TRANSITIONS[status]) {
        expect(next).not.toBe(status);
        if (next !== 'REJECTED') {
          expect(order.indexOf(next)).toBeGreaterThan(order.indexOf(status));
        }
      }
    }
  });
});
