import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { loadEnv, type Env } from '@shopmaster/config';
import type { Permission } from '@shopmaster/shared';
import type { AuthenticatedUser } from '../../common/auth/auth.types';

/**
 * Phase 16 — S3-compatible object storage (Cloudflare R2) presigned uploads.
 *
 * The API never proxies file bytes and never sees storage credentials in the
 * browser: it validates purpose/content-type/size + tenant permission, then
 * returns a 5-minute presigned PUT URL for a tenant-prefixed object key
 * (tenants/{tenantId}/{purpose}/{uuid}.{ext}). The browser uploads directly
 * to R2. Without S3_* env the endpoint returns 503 STORAGE_NOT_CONFIGURED —
 * never a fake URL. Bucket CORS must allow PUT from the web origin
 * (docs/deployment/ENVIRONMENT.md §Storage).
 */
export const UPLOAD_PURPOSES = [
  'product-image',
  'business-logo',
  'invoice',
  'document',
  'rental-doc',
] as const;
export type UploadPurpose = (typeof UPLOAD_PURPOSES)[number];

interface PurposeRule {
  /** Any ONE of these permissions authorizes the purpose. */
  permissions: Permission[];
  /** contentType -> file extension (allowlist; everything else is 400). */
  types: Record<string, string>;
  maxBytes: number;
}

const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MB = 1024 * 1024;

export const UPLOAD_RULES: Record<UploadPurpose, PurposeRule> = {
  // Creating a product needs its image before the product exists, so either
  // product.create or product.update authorizes a product image upload.
  'product-image': {
    permissions: ['product.create', 'product.update'],
    types: IMAGE_TYPES,
    maxBytes: 5 * MB,
  },
  'business-logo': {
    permissions: ['tenant.settings.manage'],
    types: IMAGE_TYPES,
    maxBytes: 5 * MB,
  },
  invoice: { permissions: ['sale.view'], types: { 'application/pdf': 'pdf' }, maxBytes: 10 * MB },
  document: {
    permissions: ['tenant.settings.manage'],
    types: { 'application/pdf': 'pdf' },
    maxBytes: 10 * MB,
  },
  // Home Rent tenant documents: Qatar ID copy / contract scan / cheque
  // copy as photo or PDF. rental.manage only (owner/manager), 10MB.
  'rental-doc': {
    permissions: ['rental.manage'],
    types: { ...IMAGE_TYPES, 'application/pdf': 'pdf' },
    maxBytes: 10 * MB,
  },
};

export interface PresignInput {
  purpose: UploadPurpose;
  contentType: string;
  sizeBytes: number;
}

export interface PresignResult {
  uploadUrl: string;
  objectKey: string;
  /** Present only when S3_PUBLIC_BASE_URL is configured (public bucket/CDN). */
  publicUrl?: string;
  expiresInSeconds: number;
  requiredHeaders: { 'Content-Type': string; 'Content-Length': string };
}

/** Signer seam so unit tests never touch the network or real credentials. */
export type PresignSigner = (args: {
  bucket: string;
  key: string;
  contentType: string;
  contentLength: number;
  expiresInSeconds: number;
}) => Promise<string>;

const EXPIRES_IN_SECONDS = 300;

@Injectable()
export class UploadsService {
  private client: S3Client | undefined;

  private readonly env: Env;

  // @Optional: Nest constructs with no args (env from loadEnv); unit tests
  // pass a fake env + mock signer directly.
  constructor(
    @Optional() env?: Env,
    @Optional() private readonly signer?: PresignSigner,
  ) {
    this.env = env ?? loadEnv();
  }

  /** Configured = every value needed to sign is present. Boolean only. */
  get configured(): boolean {
    return Boolean(
      this.env.S3_ENDPOINT &&
      this.env.S3_BUCKET &&
      this.env.S3_ACCESS_KEY_ID &&
      this.env.S3_SECRET_ACCESS_KEY,
    );
  }

  status(): { configured: boolean } {
    return { configured: this.configured };
  }

  async presign(user: AuthenticatedUser, input: PresignInput): Promise<PresignResult> {
    const rule = UPLOAD_RULES[input.purpose];
    if (!rule) throw new BadRequestException(`Unknown upload purpose: ${input.purpose}`);
    if (!rule.permissions.some((p) => user.permissions.includes(p))) {
      throw new ForbiddenException(
        `Upload purpose ${input.purpose} requires one of: ${rule.permissions.join(', ')}`,
      );
    }
    const ext = rule.types[input.contentType];
    if (!ext) {
      throw new BadRequestException(
        `Content type ${input.contentType} is not allowed for ${input.purpose} (allowed: ${Object.keys(rule.types).join(', ')})`,
      );
    }
    if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0) {
      throw new BadRequestException('sizeBytes must be a positive integer');
    }
    if (input.sizeBytes > rule.maxBytes) {
      throw new BadRequestException(
        `File too large for ${input.purpose}: max ${Math.round(rule.maxBytes / MB)}MB`,
      );
    }
    if (!this.configured) {
      throw new ServiceUnavailableException({
        code: 'STORAGE_NOT_CONFIGURED',
        message:
          'Object storage is not configured (S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY). Paste an image URL instead.',
      });
    }
    // Tenant id comes from the verified JWT only — a client can never
    // presign into another tenant's prefix.
    const objectKey = `tenants/${user.tenantId}/${input.purpose}/${randomUUID()}.${ext}`;
    const uploadUrl = await this.sign({
      bucket: this.env.S3_BUCKET as string,
      key: objectKey,
      contentType: input.contentType,
      contentLength: input.sizeBytes,
      expiresInSeconds: EXPIRES_IN_SECONDS,
    });
    const publicBase = this.env.S3_PUBLIC_BASE_URL?.replace(/\/$/, '');
    return {
      uploadUrl,
      objectKey,
      ...(publicBase ? { publicUrl: `${publicBase}/${objectKey}` } : {}),
      expiresInSeconds: EXPIRES_IN_SECONDS,
      requiredHeaders: {
        'Content-Type': input.contentType,
        'Content-Length': String(input.sizeBytes),
      },
    };
  }

  private sign(args: Parameters<PresignSigner>[0]): Promise<string> {
    if (this.signer) return this.signer(args);
    this.client ??= new S3Client({
      region: this.env.S3_REGION || 'auto',
      endpoint: this.env.S3_ENDPOINT,
      credentials: {
        accessKeyId: this.env.S3_ACCESS_KEY_ID as string,
        secretAccessKey: this.env.S3_SECRET_ACCESS_KEY as string,
      },
    });
    // ContentType + ContentLength are part of the signed request: the
    // browser cannot upload a different type/size than what was validated.
    return getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: args.bucket,
        Key: args.key,
        ContentType: args.contentType,
        ContentLength: args.contentLength,
      }),
      { expiresIn: args.expiresInSeconds },
    );
  }
}
