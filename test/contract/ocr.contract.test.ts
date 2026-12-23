import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOcr } from '../../src/adapters/ocr-http.js';
import { startHttpServer } from '../http-server.js';
import { startWiremock, type Wiremock } from '../wiremock.js';

let wiremock: Wiremock;
beforeAll(async () => {
  wiremock = await startWiremock('ocr');
});
afterAll(() => wiremock.stop());

describe('OCR contract against the mock', () => {
  it('sends the file and reads the invoice', async () => {
    const invoice = await createOcr(wiremock.url).read({ bytes: Buffer.from('%PDF-1.7'), type: 'application/pdf' });
    expect(invoice).toEqual({
      supplier_name: 'Proveedor Dev SL',
      invoice_number: 'F-2026-001',
      issue_date: '2026-11-20',
      total_cents: 12100,
      lines: [{ description: 'Pulpo', quantity_milli: 2000, unit_price_cents: 5000 }],
    });
    const request = await wiremock.lastRequest();
    expect(request.body).toBe('%PDF-1.7');
    expect(Object.entries(request.headers)).toContainEqual([expect.stringMatching(/content-type/i), 'application/pdf']);
  });

  it('rejects when the provider cannot read the file', async () => {
    const file = { bytes: Buffer.from('%PDF-1.7 error-case'), type: 'application/pdf' };
    await expect(createOcr(wiremock.url).read(file)).rejects.toThrow('422');
  });

  it('rejects an answer of another shape', async () => {
    const server = await startHttpServer(() => ({ status: 200, body: { lines: [{ quantity: -1 }] } }));
    await expect(createOcr(server.url).read({ bytes: Buffer.from('x'), type: 'image/webp' })).rejects.toThrow();
    await server.close();
  });
});
