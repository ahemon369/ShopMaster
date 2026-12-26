/**
 * Defensive list-response normalization for dropdown data (roles, plans,
 * suppliers). The API returns bare arrays for some lists and
 * `{ items, total }` for paginated ones; a shape drift between the two
 * previously rendered as a silently empty dropdown. Accept either shape
 * so options still load, and let callers surface real request errors.
 */
export function asList<T>(body: unknown): T[] {
  if (Array.isArray(body)) return body as T[];
  if (body && typeof body === 'object') {
    const items = (body as { items?: unknown }).items;
    if (Array.isArray(items)) return items as T[];
  }
  return [];
}

export function asPagedList<T>(body: unknown): { items: T[]; total: number } {
  const items = asList<T>(body);
  const total =
    body && typeof body === 'object' && typeof (body as { total?: unknown }).total === 'number'
      ? ((body as { total: number }).total as number)
      : items.length;
  return { items, total };
}

/**
 * Unread-notification total from every source the page has (list response,
 * unread-count endpoint, unread rows on screen). The header badge and the
 * "Mark all read" button must agree: if any source says unread > 0, the
 * button stays enabled even if another response is stale or missing the
 * count.
 */
export function unreadNotificationTotal(sources: ReadonlyArray<number | null | undefined>): number {
  return sources.reduce<number>(
    (max, value) =>
      typeof value === 'number' && Number.isFinite(value) ? Math.max(max, value) : max,
    0,
  );
}
