import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, validateLogoFile, validateRentalDocumentFile } from './api';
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
      .mockResolvedValueOnce(jsonResponse(401, { error: { message: 'Unauthorized' } }))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          accessToken: 'fresh-token',
          tokenType: 'Bearer',
          expiresIn: 900,
          user: {
            id: 'u1',
            email: 'a@b.c',
            fullName: 'A',
            emailVerified: true,
            isSuperAdmin: false,
          },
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

describe('rental lease edit', () => {
  it('PATCHes lease terms incl. start date and Kahramaa toggle', async () => {
    useSessionStore.getState().setSession('token', 'tenant-1');
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(200, { id: 'lease-1' }));
    vi.stubGlobal('fetch', fetchMock);
    await api.updateRentalLease('lease-1', {
      startDate: '2026-12-01',
      endDate: '2027-11-30',
      monthlyRent: 3500,
      dueDay: 1,
      advanceAmount: 0,
      securityDepositAmount: 0,
      kahramaaIncluded: false,
    });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/rental/leases/lease-1');
    expect(fetchMock.mock.calls[0][1].method).toBe('PATCH');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      startDate: '2026-12-01',
      endDate: '2027-11-30',
      monthlyRent: 3500,
      dueDay: 1,
      advanceAmount: 0,
      securityDepositAmount: 0,
      kahramaaIncluded: false,
    });
  });
});

describe('logo upload', () => {
  it('validates type and size', () => {
    expect(validateLogoFile({ type: 'image/png', size: 1024 })).toBeNull();
    expect(validateLogoFile({ type: 'image/gif', size: 1024 })).toMatch(/JPG, PNG or WebP/);
    expect(validateLogoFile({ type: 'image/png', size: 6 * 1024 * 1024 })).toMatch(/5MB/);
    expect(validateLogoFile({ type: 'image/png', size: 0 })).toMatch(/empty/);
  });

  it('presigns business-logo then PUTs to storage and returns public URL', async () => {
    useSessionStore.getState().setSession('token', 'tenant-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          uploadUrl: 'https://r2.example/put?sig=1',
          objectKey: 'tenants/tenant-1/business-logo/x.png',
          publicUrl: 'https://cdn.example/tenants/tenant-1/business-logo/x.png',
          requiredHeaders: { 'Content-Type': 'image/png', 'Content-Length': '4' },
        }),
      )
      .mockResolvedValueOnce({ ok: true, status: 200 } as Response);
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['logo'], 'logo.png', { type: 'image/png' });
    await expect(api.uploadBusinessLogo(file)).resolves.toBe(
      'https://cdn.example/tenants/tenant-1/business-logo/x.png',
    );
    expect(String(fetchMock.mock.calls[0][0])).toContain('/uploads/presign');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      purpose: 'business-logo',
      contentType: 'image/png',
      sizeBytes: 4,
    });
    expect(fetchMock.mock.calls[1][1].method).toBe('PUT');
  });

  it('rejects invalid logo before any request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['x'], 'logo.gif', { type: 'image/gif' });
    await expect(api.uploadBusinessLogo(file)).rejects.toThrow(/JPG, PNG or WebP/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('rental document upload', () => {
  it('validates type and size (image/PDF, 10MB)', () => {
    expect(validateRentalDocumentFile({ type: 'application/pdf', size: 1024 })).toBeNull();
    expect(validateRentalDocumentFile({ type: 'image/png', size: 1024 })).toBeNull();
    expect(validateRentalDocumentFile({ type: 'image/gif', size: 1024 })).toMatch(/PDF/);
    expect(validateRentalDocumentFile({ type: 'application/pdf', size: 11 * 1024 * 1024 })).toMatch(
      /10MB/,
    );
    expect(validateRentalDocumentFile({ type: 'image/png', size: 0 })).toMatch(/empty/);
  });

  it('presigns rental-doc, PUTs to storage, then saves the document record', async () => {
    useSessionStore.getState().setSession('token', 'tenant-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          uploadUrl: 'https://r2.example/put?sig=1',
          objectKey: 'tenants/tenant-1/rental-doc/id.png',
          publicUrl: 'https://cdn.example/tenants/tenant-1/rental-doc/id.png',
          requiredHeaders: { 'Content-Type': 'image/png', 'Content-Length': '4' },
        }),
      )
      .mockResolvedValueOnce({ ok: true, status: 200 } as Response)
      .mockResolvedValueOnce(jsonResponse(201, { id: 'doc-1', type: 'QATAR_ID' }));
    vi.stubGlobal('fetch', fetchMock);
    const file = new File(['id!!'], 'qatar-id.png', { type: 'image/png' });
    await expect(
      api.uploadRentalDocument({ file, rentalTenantId: 'rt-1', type: 'QATAR_ID' }),
    ).resolves.toMatchObject({ id: 'doc-1' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      purpose: 'rental-doc',
      contentType: 'image/png',
      sizeBytes: 4,
    });
    expect(fetchMock.mock.calls[1][1].method).toBe('PUT');
    expect(String(fetchMock.mock.calls[2][0])).toContain('/rental/documents');
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({
      rentalTenantId: 'rt-1',
      type: 'QATAR_ID',
      name: 'qatar-id.png',
      fileUrl: 'https://cdn.example/tenants/tenant-1/rental-doc/id.png',
      fileKey: 'tenants/tenant-1/rental-doc/id.png',
      contentType: 'image/png',
      sizeBytes: 4,
    });
  });
});
