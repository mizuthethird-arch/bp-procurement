import { describe, expect, it } from 'vitest';
import { loadProcurementConfig } from '../src/config.js';

const base = {
  SERVICE_NAME: 'bp-procurement',
  DB_HOST: 'mysql',
  DB_NAME: 'procurement',
  DB_USER: 'procurement',
  DB_PASSWORD: 'secret',
  RABBITMQ_URL: 'amqp://procurement:procurement@rabbitmq:5672/bp',
  IDENTITY_URL: 'http://identity:3000',
  SERVICE_CLIENT_SECRET: 'secret',
  VALKEY_URL: 'redis://valkey:6379',
  JWKS_URL: 'http://identity:3000/.well-known/jwks.json',
  JWT_ISSUER: 'https://identity.barpraza.test',
  CSRF_ALLOWED_ORIGINS: 'https://bp.localhost, https://admin.localhost',
  OCR_URL: 'http://wiremock:8080/ocr',
  CATALOG_URL: 'http://catalog:3000',
  INVENTORY_URL: 'http://inventory:3000',
  NOTIFY_URL: 'http://notify:3000',
  OPS_URL: 'http://ops:3000',
  S3_ENDPOINT: 'http://seaweedfs:8333',
  S3_PUBLIC_ENDPOINT: 'https://media.bp.localhost',
  S3_ACCESS_KEY: 'bp-procurement',
  S3_SECRET_KEY: 'secret',
};

describe('loadProcurementConfig', () => {
  it('uses the OCR mock and its own bucket by default, and splits the allowed origins', () => {
    expect(loadProcurementConfig(base)).toMatchObject({
      PROVIDER_OCR: 'mock',
      S3_BUCKET: 'bp-invoices',
      CSRF_ALLOWED_ORIGINS: ['https://bp.localhost', 'https://admin.localhost'],
    });
  });

  it.each(['OCR_URL', 'INVENTORY_URL', 'S3_SECRET_KEY', 'SERVICE_CLIENT_SECRET'])('refuses a missing %s', (name) => {
    expect(() => loadProcurementConfig({ ...base, [name]: '' })).toThrow();
  });

  it('refuses an OCR provider that does not exist yet', () => {
    expect(() => loadProcurementConfig({ ...base, PROVIDER_OCR: 'other' })).toThrow();
  });
});
