import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createS3Storage } from '../src/adapters/s3.js';
import { startFakeS3, type FakeS3 } from './support/fake-s3.js';

const BYTES = Buffer.from([1, 2, 3, 250, 0, 7]);
let fake: FakeS3;

beforeAll(async () => {
  fake = await startFakeS3('bp-invoices');
});
afterAll(() => fake.stop());

const storage = (over: { endpoint?: string; publicEndpoint?: string } = {}) =>
  createS3Storage({
    endpoint: fake.url,
    publicEndpoint: fake.url,
    bucket: 'bp-invoices',
    accessKeyId: 'bp-procurement',
    secretAccessKey: 'secret',
    ...over,
  });

describe('S3 storage on a fake S3 server', () => {
  it('reads back what it wrote, and null for a missing file', async () => {
    await storage().write('invoices/a/file', BYTES, 'image/webp');
    expect((await storage().read('invoices/a/file'))?.equals(BYTES)).toBe(true);
    expect(await storage().read('invoices/none/file')).toBeNull();
  });

  it('removes files, ignores missing ones and accepts an empty list', async () => {
    await storage().write('invoices/b/file', BYTES, 'image/webp');
    await storage().remove(['invoices/b/file', 'invoices/none/file']);
    await storage().remove([]);
    expect(await storage().read('invoices/b/file')).toBeNull();
  });

  it('signs an upload that takes the file and a download that gives it back', async () => {
    const upload = await storage().signUpload('invoices/c/upload', 'application/pdf', BYTES.length, 600);
    const put = await fetch(fake.url + upload, {
      method: 'PUT',
      headers: { 'content-type': 'application/pdf' },
      body: BYTES,
    });
    expect(put.status).toBe(200);
    const got = await fetch(fake.url + (await storage().signDownload('invoices/c/upload', 600)));
    expect(Buffer.from(await got.arrayBuffer()).equals(BYTES)).toBe(true);
  });

  it('signs a path without the host, for 10 minutes, and downloads as an attachment', async () => {
    const outside = storage({ publicEndpoint: 'https://media.bp.localhost' });
    const signed = await outside.signUpload('invoices/d/upload', 'image/jpeg', 10, 600);
    expect(signed.startsWith('/bp-invoices/invoices/d/upload?')).toBe(true);
    const upload = new URL(signed, 'https://panel.test');
    expect(upload.searchParams.get('X-Amz-Expires')).toBe('600');
    expect(upload.searchParams.get('X-Amz-SignedHeaders')).toContain('content-type');
    const download = new URL(await outside.signDownload('invoices/d/file', 600), 'https://panel.test');
    expect(download.searchParams.get('response-content-disposition')).toBe('attachment');
    expect(download.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('passes on an error that is not a missing file', async () => {
    await expect(storage({ endpoint: 'http://127.0.0.1:1' }).read('invoices/a/file')).rejects.toThrow();
  });
});
