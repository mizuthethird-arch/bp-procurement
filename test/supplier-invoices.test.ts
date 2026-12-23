import { randomUUID } from 'node:crypto';
import { expectMatchesOpenApi } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InvoiceView } from '../src/application/supplier-invoices.service.js';
import { MAX_INVOICE_BYTES } from '../src/domain/invoice-file.js';
import type { ReadInvoice } from '../src/ports/invoice-files.js';
import { startDatabase, type Database } from './database.js';
import {
  createMemoryStorage,
  inventory,
  PULPO,
  SAL,
  startIdentity,
  staffHeaders,
  SUPPLIER,
  testApp,
  VENUE_ID,
  type Fakes,
  type Identity,
} from './helpers.js';

const PDF = Buffer.from('%PDF-1.7 factura');
const READ: ReadInvoice = {
  supplier_name: 'Proveedor Dev SL',
  invoice_number: 'F-2026-001',
  issue_date: '2026-11-20',
  total_cents: 12100,
  confidence: { supplier_name: 98, invoice_number: 97, issue_date: 58, total_cents: 99 },
  lines: [{ description: 'Pulpo', quantity_milli: 2000, unit_price_cents: 5000, confidence: 94 }],
};
const PULPO_LINE = {
  description: 'Pulpo',
  quantity_milli: 2000,
  unit_price_cents: 5000,
  stock_item_id: PULPO.id,
  pack_quantity_milli: 5_000_000,
};
const CONFIRMED = {
  supplier_name: 'Proveedor Dev SL',
  invoice_number: 'F-2026-001',
  issue_date: '2026-11-20',
  total_cents: 12100,
  lines: [PULPO_LINE],
};

let db: Database;
let identity: Identity;
let storage: ReturnType<typeof createMemoryStorage>;
let photo: Buffer;

beforeAll(async () => {
  db = await startDatabase();
  identity = await startIdentity();
  photo = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'white' } })
    .withExif({ IFD0: { Copyright: 'secret place' } })
    .jpeg()
    .toBuffer();
});
afterAll(async () => {
  await identity.close();
  await db.stop();
});
beforeEach(async () => {
  storage = createMemoryStorage();
  for (const table of ['supplier_invoice_lines', 'supplier_invoices', 'supplier_prices', 'outbox']) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
});

const app = (fakes: Fakes = {}) =>
  testApp(identity.auth, db.pool, { storage, ocr: { read: () => Promise.resolve(READ) }, ...fakes });
const headers = (extra?: Record<string, unknown>) => staffHeaders(identity, ['procurement.manage'], extra);
const post = async (path: string, body: object = {}, fakes?: Fakes) =>
  request(app(fakes))
    .post(`/api/v1/supplier-invoices${path}`)
    .set(await headers())
    .send(body);
const get = async (path: string, extra?: Record<string, unknown>) =>
  request(app())
    .get(`/api/v1/supplier-invoices${path}`)
    .set(await headers(extra));

async function uploaded(type: string, file: Buffer, fakes?: Fakes): Promise<string> {
  const { id } = (await post('', { content_type: type, bytes: file.length }, fakes)).body as { id: string };
  storage.files.set(`invoices/${id}/upload`, file);
  return id;
}
async function readInvoice(): Promise<string> {
  const id = await uploaded('application/pdf', PDF);
  await post(`/${id}/read`);
  return id;
}

describe('uploading an invoice', () => {
  it('answers a signed URL that works for 10 minutes', async () => {
    const answer = await post('', { content_type: 'image/jpeg', bytes: 1000 });
    expect(answer.status).toBe(201);
    expectMatchesOpenApi(answer, 'procurement', 'postSupplierInvoices');
    expect(answer.body.upload_url).toContain(`invoices/${String(answer.body.id)}/upload?expires=600`);
  });

  it('keeps the name and the type of the file', async () => {
    const { body } = await post('', { content_type: 'image/png', bytes: 10, file_name: 'factura.png' });
    expect((await get(`/${String(body.id)}`)).body).toMatchObject({
      file_name: 'factura.png',
      content_type: 'image/png',
    });
  });

  it.each([
    { content_type: 'image/png', bytes: 10, file_name: 'a'.repeat(121) },
    { content_type: 'image/svg+xml', bytes: 10 },
    { content_type: 'application/pdf', bytes: MAX_INVOICE_BYTES + 1 },
    { content_type: 'application/pdf', bytes: 0 },
  ])('refuses %j', async (body) => {
    expect((await post('', body)).status).toBe(422);
  });

  it('forgets an upload that was never read within a day, with its file', async () => {
    const old = await uploaded('application/pdf', PDF, { now: () => new Date(Date.now() - 25 * 60 * 60 * 1000) });
    const recent = await uploaded('application/pdf', PDF);
    expect((await get(`/${old}`)).status).toBe(404);
    expect((await get(`/${recent}`)).status).toBe(200);
    expect([...storage.files.keys()]).toEqual([`invoices/${recent}/upload`]);
  });

  it('answers 409 while its flag is off', async () => {
    const off = { isEnabled: () => Promise.resolve(false) };
    expect((await post('', { content_type: 'application/pdf', bytes: 1 }, off)).body.error.code).toBe(
      'feature_disabled',
    );
  });
});

describe('reading an invoice', () => {
  it('turns a PDF into draft lines to confirm', async () => {
    const id = await uploaded('application/pdf', PDF);
    const answer = await post(`/${id}/read`);
    expect(answer.status).toBe(200);
    expectMatchesOpenApi(answer, 'procurement', 'postSupplierInvoicesByIdRead');
    expect(answer.body).toMatchObject({
      status: 'draft',
      ocr: 'done',
      invoice_number: 'F-2026-001',
      confidence: READ.confidence,
      lines: [{ ...READ.lines[0], stock_item_id: null }],
    });
    expect(answer.body.file_url).toContain(`invoices/${id}/file`);
    expect(storage.files.get(`invoices/${id}/file`)?.equals(PDF)).toBe(true);
    expect(storage.files.has(`invoices/${id}/upload`)).toBe(false);
  });

  it('keeps a photo without its metadata and sends that copy to the OCR', async () => {
    const seen: string[] = [];
    const ocr = {
      read: ({ type }: { type: string }) => {
        seen.push(type);
        return Promise.resolve(READ);
      },
    };
    expect(photo.includes('secret place')).toBe(true);
    const id = await uploaded('image/jpeg', photo);
    await post(`/${id}/read`, {}, { ocr });
    await post(`/${id}/read`, {}, { ocr });
    expect(seen).toEqual(['image/webp', 'image/webp']);
    const kept = storage.files.get(`invoices/${id}/file`) as Buffer;
    expect((await sharp(kept).metadata()).format).toBe('webp');
    expect(kept.includes('secret place')).toBe(false);
  });

  it('gives an empty draft to type by hand when the OCR fails, and can be read again', async () => {
    const id = await uploaded('application/pdf', PDF);
    const failed = await post(`/${id}/read`, {}, { ocr: { read: () => Promise.reject(new Error('down')) } });
    expect(failed.body).toMatchObject({ ocr: 'failed', supplier_name: null, lines: [] });
    expect(failed.body.confidence).toEqual({
      supplier_name: null,
      invoice_number: null,
      issue_date: null,
      total_cents: null,
    });
    expect((await post(`/${id}/read`)).body).toMatchObject({ ocr: 'done', lines: [{ description: 'Pulpo' }] });
  });

  it('refuses a missing file, a big one and one that is not what it claims', async () => {
    const { id } = (await post('', { content_type: 'application/pdf', bytes: 1 })).body as { id: string };
    const codeOf = async (path: string) => (await post(path)).body.error.code as string;
    expect(await codeOf(`/${id}/read`)).toBe('file_missing');
    storage.files.set(`invoices/${id}/upload`, Buffer.alloc(MAX_INVOICE_BYTES + 1));
    expect(await codeOf(`/${id}/read`)).toBe('file_too_large');
    storage.files.set(`invoices/${id}/upload`, Buffer.from('<script>'));
    expect(await codeOf(`/${id}/read`)).toBe('invalid_file');
    const broken = await uploaded('image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0, 1]));
    expect(await codeOf(`/${broken}/read`)).toBe('invalid_file');
  });

  it('refuses an unknown invoice and one that is confirmed while it is read', async () => {
    expect((await post(`/${randomUUID()}/read`)).status).toBe(404);
    const id = await uploaded('application/pdf', PDF);
    const confirmMeanwhile = {
      read: async () => {
        await db.pool.query("UPDATE supplier_invoices SET status = 'confirmed' WHERE id = ?", [id]);
        return READ;
      },
    };
    expect((await post(`/${id}/read`, {}, { ocr: confirmMeanwhile })).body.error.code).toBe('already_confirmed');
  });
});

describe('confirming an invoice', () => {
  it('saves the checked lines and updates the supplier price', async () => {
    const id = await readInvoice();
    const answer = await post(`/${id}/confirm`, CONFIRMED);
    expect(answer.status).toBe(200);
    expectMatchesOpenApi(answer, 'procurement', 'postSupplierInvoicesByIdConfirm');
    expect(answer.body).toMatchObject({ status: 'confirmed', lines: [PULPO_LINE] });
    const [prices] = await db.pool.query<RowDataPacket[]>(
      'SELECT stock_item_id, supplier_id, price_cents, pack_quantity_milli FROM supplier_prices',
    );
    expect(prices).toEqual([
      { stock_item_id: PULPO.id, supplier_id: SUPPLIER.id, price_cents: 5000, pack_quantity_milli: 5_000_000 },
    ]);
  });

  it('recalculates the costs only when a price changed', async () => {
    let refreshed = 0;
    const onPricesSaved = () => {
      refreshed += 1;
      return Promise.resolve();
    };
    const transport = { description: 'Portes', stock_item_id: null, quantity_milli: 1000, unit_price_cents: 500 };
    const down = { ...inventory, stockItems: () => Promise.reject(new Error('not needed')) };
    const withoutItems = { ...CONFIRMED, lines: [transport] };
    const first = await post(`/${await readInvoice()}/confirm`, withoutItems, { onPricesSaved, inventory: down });
    expect([first.status, refreshed]).toEqual([200, 0]);
    const salt = { ...PULPO_LINE, stock_item_id: SAL.id };
    await post(`/${await readInvoice()}/confirm`, { ...CONFIRMED, lines: [transport, salt] }, { onPricesSaved });
    expect(refreshed).toBe(1);
  });

  it('confirms once', async () => {
    const id = await readInvoice();
    const answers = await Promise.all([post(`/${id}/confirm`, CONFIRMED), post(`/${id}/confirm`, CONFIRMED)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
    expect((await post(`/${id}/read`)).body.error.code).toBe('already_confirmed');
  });

  it('refuses one that was not read, an unknown one and an unknown item', async () => {
    const pending = await uploaded('application/pdf', PDF);
    expect((await post(`/${pending}/confirm`, CONFIRMED)).body.error.code).toBe('not_read');
    expect((await post(`/${randomUUID()}/confirm`, CONFIRMED)).status).toBe(404);
    const unknown = { ...CONFIRMED, lines: [{ ...PULPO_LINE, stock_item_id: randomUUID() }] };
    expect((await post(`/${pending}/confirm`, unknown)).body.error.code).toBe('unknown_item');
  });

  it('links the order the goods came from, only when it exists', async () => {
    const orderId = randomUUID();
    await db.pool.query('INSERT INTO purchase_orders SET ?', [
      {
        id: orderId,
        venue_id: VENUE_ID,
        number: 900,
        supplier_id: SUPPLIER.id,
        supplier_name: SUPPLIER.name,
        created_by_name: 'Uxía Test',
        created_at: new Date(),
      },
    ]);
    const id = await readInvoice();
    const unknown = await post(`/${id}/confirm`, { ...CONFIRMED, purchase_order_id: randomUUID() });
    expect([unknown.status, unknown.body.error.code]).toEqual([422, 'unknown_order']);
    const answer = await post(`/${id}/confirm`, { ...CONFIRMED, purchase_order_id: orderId });
    expect(answer.body).toMatchObject({ status: 'confirmed', purchase_order_id: orderId });
  });

  it.each([
    { ...CONFIRMED, issue_date: '2026-02-30' },
    { ...CONFIRMED, lines: [] },
    { ...CONFIRMED, lines: [{ ...PULPO_LINE, pack_quantity_milli: undefined }] },
    { ...CONFIRMED, supplier_name: ' ' },
  ])('refuses the body %#', async (body) => {
    expect((await post(`/${randomUUID()}/confirm`, body)).body.error.code).toBe('validation_error');
  });
});

describe('rejecting an invoice', () => {
  it('keeps it with its file and changes no price', async () => {
    const id = await readInvoice();
    const answer = await post(`/${id}/reject`);
    expectMatchesOpenApi(answer, 'procurement', 'postSupplierInvoicesByIdReject');
    expect(answer.body).toMatchObject({ status: 'rejected', invoice_number: 'F-2026-001' });
    expect(answer.body.file_url).toContain(`invoices/${id}/file`);
    const [prices] = await db.pool.query<RowDataPacket[]>('SELECT stock_item_id FROM supplier_prices');
    expect(prices).toEqual([]);
  });

  it('rejects one that could not be read', async () => {
    const id = await uploaded('application/pdf', PDF);
    await post(`/${id}/read`, {}, { ocr: { read: () => Promise.reject(new Error('down')) } });
    expect((await post(`/${id}/reject`)).body).toMatchObject({ status: 'rejected', invoice_number: null });
  });

  it('decides an invoice once', async () => {
    const id = await readInvoice();
    await post(`/${id}/reject`);
    expect((await post(`/${id}/confirm`, CONFIRMED)).body.error.code).toBe('already_rejected');
    const confirmed = await readInvoice();
    await post(`/${confirmed}/confirm`, CONFIRMED);
    const late = await post(`/${confirmed}/reject`);
    expect([late.status, late.body.error.code]).toEqual([409, 'already_confirmed']);
    expect((await post(`/${randomUUID()}/reject`)).status).toBe(404);
  });
});

describe('seeing invoices', () => {
  it('lists the read ones without a link and shows one with its link', async () => {
    expect((await get('')).body).toEqual({ items: [] });
    await uploaded('application/pdf', PDF);
    const id = await readInvoice();
    const list = await get('');
    expectMatchesOpenApi(list, 'procurement', 'getSupplierInvoices');
    expect((list.body.items as InvoiceView[]).map((invoice) => [invoice.id, invoice.file_url])).toEqual([[id, null]]);
    const one = await get(`/${id}`);
    expectMatchesOpenApi(one, 'procurement', 'getSupplierInvoicesById');
    expect(one.body.file_url).toContain('expires=600');
  });

  it('has no link before the file is checked, and hides the invoices of another venue', async () => {
    const id = await uploaded('application/pdf', PDF);
    expect((await get(`/${id}`)).body.file_url).toBeNull();
    expect((await get(`/${id}`, { venue_id: 'other' })).status).toBe(404);
  });
});
