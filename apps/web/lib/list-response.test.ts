import { describe, expect, it } from 'vitest';
import { limitLabel } from './billing-format';
import { asList, asPagedList, unreadNotificationTotal } from './list-response';

describe('asList', () => {
  it('passes bare arrays through (roles / plans shape)', () => {
    expect(asList([{ id: '1' }])).toEqual([{ id: '1' }]);
  });

  it('unwraps paginated { items } responses (suppliers shape)', () => {
    expect(asList({ items: [{ id: '2' }], total: 1 })).toEqual([{ id: '2' }]);
  });

  it('returns [] for missing or malformed bodies instead of throwing', () => {
    expect(asList(null)).toEqual([]);
    expect(asList(undefined)).toEqual([]);
    expect(asList({})).toEqual([]);
    expect(asList({ items: 'nope' })).toEqual([]);
  });
});

describe('asPagedList', () => {
  it('keeps the server total when present', () => {
    expect(asPagedList({ items: [1, 2], total: 42 })).toEqual({ items: [1, 2], total: 42 });
  });

  it('falls back to the item count for bare arrays', () => {
    expect(asPagedList([1, 2, 3])).toEqual({ items: [1, 2, 3], total: 3 });
  });
});

describe('unreadNotificationTotal', () => {
  it('enables mark-all when any source reports unread', () => {
    expect(unreadNotificationTotal([0, 3, 0])).toBe(3);
    expect(unreadNotificationTotal([undefined, null, 2])).toBe(2);
  });

  it('is 0 only when every source is empty/zero', () => {
    expect(unreadNotificationTotal([0, undefined, null])).toBe(0);
    expect(unreadNotificationTotal([])).toBe(0);
  });
});

describe('limitLabel', () => {
  it('renders -1 / null plan limits as Unlimited, never raw -1', () => {
    expect(limitLabel(-1)).toBe('Unlimited');
    expect(limitLabel(null)).toBe('Unlimited');
    expect(limitLabel(undefined)).toBe('Unlimited');
    expect(limitLabel(5)).toBe('5');
    expect(limitLabel(0)).toBe('0');
  });
});
