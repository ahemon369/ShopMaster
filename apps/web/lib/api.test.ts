import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { useSessionStore } from '@/stores/session';

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
  useSessionStore.getState().clearSession();
});

describe('api 401 refresh retry', () => {
  it('refreshes once and retries an authenticated request (POS snapshot)', async () => {
    useSessionStore.getState().setSession('expired-token', 'tenant-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(401, { error: { message: 'Unauthorized' } }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          accessToken: 'fresh-token',
          tokenType: 'Bearer',
          expiresIn: 900,
          user: { id: 'u1', email: 'a@b.c', fullName: 'A', emailVerified: true, isSuperAdmin: false },
          tenant: {
            id: 'tenant-1',
            name: 'Shop',
            slug: 'shop',
            shopType: 'OTHER',
            status: 'ACTIVE',
            businessType: null,
            logoUrl: null,
          },
          role: 'OWNER',
          permissions: [],
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, { unchanged: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.posSnapshot('branch-1')).resolves.toEqual({ unchanged: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/auth/refresh');
    const retryHeaders = fetchMock.mock.calls[2][1].headers as Headers;
    expect(retryHeaders.get('Authorization')).toBe('Bearer fresh-token');
  });
});
