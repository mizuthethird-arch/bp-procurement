import { loadConfig, type EnvSource } from '@barpraza/service-kit';
import { z } from 'zod';

/** Reads the settings of bp-procurement on top of the common ones. */
export function loadProcurementConfig(source: EnvSource = process.env) {
  return loadConfig(
    {
      VENUE_ID: z.string().min(1).default('11111111-1111-1111-1111-111111111111'),
      PROVIDER_OCR: z.enum(['mock']).default('mock'),
      OCR_URL: z.url(),
      CATALOG_URL: z.url(),
      INVENTORY_URL: z.url(),
      NOTIFY_URL: z.url(),
      OPS_URL: z.url(),
      S3_ENDPOINT: z.url(),
      S3_PUBLIC_ENDPOINT: z.url(),
      S3_BUCKET: z.string().min(1).default('bp-invoices'),
      S3_ACCESS_KEY: z.string().min(1),
      S3_SECRET_KEY: z.string().min(1),
      IDENTITY_URL: z.url(),
      SERVICE_CLIENT_SECRET: z.string().min(1),
      VALKEY_URL: z.url(),
      JWKS_URL: z.url(),
      JWT_ISSUER: z.string().min(1),
      STAFF_COOKIE: z.string().min(1).default('__Host-bp_s_at'),
      CSRF_COOKIE: z.string().min(1).default('__Host-bp_csrf'),
      CSRF_ALLOWED_ORIGINS: z
        .string()
        .min(1)
        .transform((value) => value.split(',').map((origin) => origin.trim())),
    },
    source,
  );
}
