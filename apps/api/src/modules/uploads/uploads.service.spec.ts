import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Env } from '@shopmaster/config';
import type { AuthenticatedUser } from '../../common/auth/auth.types';
import { UploadsService, type PresignSigner } from './uploads.service';

const configuredEnv = {
  S3_ENDPOINT: 'https://acct.r2.cloudflarestorage.com',
  S3_REGION: 'auto',
  S3_BUCKET: 'shopmaster-staging',
  S3_ACCESS_KEY_ID: 'test-access-key',
  S3_SECRET_ACCESS_KEY: 'test-secret-key',
  S3_PUBLIC_BASE_URL: 'https://cdn.example.com',
} as Env;

const user = (
  tenantId: string,
  permissions: AuthenticatedUser['permissions'],
): AuthenticatedUser => ({
  userId: 'user-1',
  tenantId,
  membershipId: 'membership-1',
  role: 'OWNER',
  permissions,
  isSuperAdmin: false,
});

describe('UploadsService.presign (Phase 16)', () => {
  const signer: jest.MockedFunction<PresignSigner> = jest.fn(
    async (args) => `https://signed.example.com/${args.bucket}/${args.key}?sig=test`,
  );

  beforeEach(() => signer.mockClear());

  it('presigns a tenant-prefixed key with public URL and signed headers', async () => {
    const svc = new UploadsService(configuredEnv, signer);
    const result = await svc.presign(user('tenant-a', ['product.update']), {
      purpose: 'product-image',
      contentType: 'image/png',
      sizeBytes: 12345,
    });
    expect(result.objectKey).toMatch(/^tenants\/tenant-a\/product-image\/[0-9a-f-]{36}\.png$/);
    expect(result.publicUrl).toBe(`https://cdn.example.com/${result.objectKey}`);
    expect(result.uploadUrl).toContain(result.objectKey);
    expect(result.expiresInSeconds).toBe(300);
    expect(result.requiredHeaders).toEqual({
      'Content-Type': 'image/png',
      'Content-Length': '12345',
    });
    expect(signer).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: 'shopmaster-staging', contentLength: 12345 }),
    );
    expect(svc.status()).toEqual({ configured: true });
  });

  it('isolates keys per tenant (client input cannot choose the prefix)', async () => {
    const svc = new UploadsService(configuredEnv, signer);
    const a = await svc.presign(user('tenant-a', ['product.create']), {
      purpose: 'product-image',
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    const b = await svc.presign(user('tenant-b', ['product.create']), {
      purpose: 'product-image',
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    expect(a.objectKey.startsWith('tenants/tenant-a/')).toBe(true);
    expect(b.objectKey.startsWith('tenants/tenant-b/')).toBe(true);
    expect(a.objectKey).not.toBe(b.objectKey);
  });

  it('rejects disallowed content types and oversize files per purpose', async () => {
    const svc = new UploadsService(configuredEnv, signer);
    const owner = user('tenant-a', ['product.update', 'tenant.settings.manage', 'sale.view']);
    await expect(
      svc.presign(owner, { purpose: 'product-image', contentType: 'image/gif', sizeBytes: 10 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.presign(owner, {
        purpose: 'product-image',
        contentType: 'application/pdf',
        sizeBytes: 10,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.presign(owner, {
        purpose: 'product-image',
        contentType: 'image/jpeg',
        sizeBytes: 5 * 1024 * 1024 + 1,
      }),
    ).rejects.toThrow(/max 5MB/);
    await expect(
      svc.presign(owner, { purpose: 'invoice', contentType: 'application/pdf', sizeBytes: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // invoice PDF at the 10MB cap is allowed
    const ok = await svc.presign(owner, {
      purpose: 'invoice',
      contentType: 'application/pdf',
      sizeBytes: 10 * 1024 * 1024,
    });
    expect(ok.objectKey).toMatch(/\.pdf$/);
    expect(signer).toHaveBeenCalledTimes(1);
  });

  it('denies purposes the role has no permission for', async () => {
    const svc = new UploadsService(configuredEnv, signer);
    const cashier = user('tenant-a', ['sale.create', 'sale.view']);
    await expect(
      svc.presign(cashier, { purpose: 'product-image', contentType: 'image/png', sizeBytes: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.presign(cashier, { purpose: 'business-logo', contentType: 'image/png', sizeBytes: 10 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(signer).not.toHaveBeenCalled();
  });

  it('returns 503 STORAGE_NOT_CONFIGURED when S3 env is missing (never fake)', async () => {
    const svc = new UploadsService({ S3_REGION: 'auto' } as Env, signer);
    expect(svc.status()).toEqual({ configured: false });
    const err = await svc
      .presign(user('tenant-a', ['product.update']), {
        purpose: 'product-image',
        contentType: 'image/png',
        sizeBytes: 10,
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ServiceUnavailableException);
    expect((err as ServiceUnavailableException).getResponse()).toMatchObject({
      code: 'STORAGE_NOT_CONFIGURED',
    });
    expect(signer).not.toHaveBeenCalled();
  });

  it('rental-doc: rental.manage only, image/PDF up to 10MB', async () => {
    const svc = new UploadsService(configuredEnv, signer);
    const manager = user('tenant-a', ['rental.manage']);
    const pdf = await svc.presign(manager, {
      purpose: 'rental-doc',
      contentType: 'application/pdf',
      sizeBytes: 10 * 1024 * 1024,
    });
    expect(pdf.objectKey).toMatch(/^tenants\/tenant-a\/rental-doc\/[0-9a-f-]{36}\.pdf$/);
    const img = await svc.presign(manager, {
      purpose: 'rental-doc',
      contentType: 'image/jpeg',
      sizeBytes: 2048,
    });
    expect(img.objectKey).toMatch(/\.jpg$/);
    await expect(
      svc.presign(user('tenant-a', ['rental.view']), {
        purpose: 'rental-doc',
        contentType: 'image/png',
        sizeBytes: 10,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.presign(manager, {
        purpose: 'rental-doc',
        contentType: 'image/gif',
        sizeBytes: 10,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.presign(manager, {
        purpose: 'rental-doc',
        contentType: 'application/pdf',
        sizeBytes: 10 * 1024 * 1024 + 1,
      }),
    ).rejects.toThrow(/max 10MB/);
  });

  it('omits publicUrl when no public base URL is configured', async () => {
    const svc = new UploadsService({ ...configuredEnv, S3_PUBLIC_BASE_URL: '' }, signer);
    const result = await svc.presign(user('tenant-a', ['tenant.settings.manage']), {
      purpose: 'business-logo',
      contentType: 'image/webp',
      sizeBytes: 99,
    });
    expect(result.publicUrl).toBeUndefined();
    expect(result.objectKey).toMatch(/^tenants\/tenant-a\/business-logo\/.+\.webp$/);
  });
});
