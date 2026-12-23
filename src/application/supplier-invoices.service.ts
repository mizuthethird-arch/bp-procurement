import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { Logger } from 'pino';
import {
  fileKey,
  matchesType,
  MAX_INVOICE_BYTES,
  SIGNED_URL_SECONDS,
  uploadKey,
  type InvoiceType,
} from '../domain/invoice-file.js';
import { notFound, Refusal } from '../domain/refusal.js';
import { orderExists } from '../infrastructure/purchase-orders.repository.js';
import { savePrice } from '../infrastructure/costs.repository.js';
import type { InventoryClient, StockItem } from '../infrastructure/platform-clients.js';
import {
  deleteAbandoned,
  findInvoice,
  insertInvoice,
  listInvoices,
  lockInvoice,
  saveInvoice,
  type Invoice,
  type InvoiceLineRow,
} from '../infrastructure/supplier-invoices.repository.js';
import type { CleanPhoto, FileStorage, InvoiceConfidence, Ocr, ReadInvoice } from '../ports/invoice-files.js';
import { audit, type Actor } from './actor.js';

const ABANDONED_MS = 24 * 60 * 60 * 1000;

export interface ConfirmedInvoice {
  supplier_name: string;
  invoice_number: string;
  issue_date: string;
  total_cents: number;
  purchase_order_id: string | null;
  lines: {
    description: string;
    stock_item_id: string | null;
    quantity_milli: number;
    unit_price_cents: number;
    pack_quantity_milli?: number | undefined;
  }[];
}

export interface SupplierInvoicesDeps {
  pool: DbPool;
  logger: Logger;
  storage: FileStorage;
  cleanPhoto: CleanPhoto;
  ocr: Ocr;
  inventory: Pick<InventoryClient, 'stockItems'>;
  /** Called once the prices of a confirmed invoice are saved. */
  onPricesSaved: () => Promise<void>;
  now: () => Date;
}

const NOT_KNOWN: InvoiceConfidence = {
  supplier_name: null,
  invoice_number: null,
  issue_date: null,
  total_cents: null,
};

const viewOf = (invoice: Invoice, fileUrl: string | null) => ({
  id: invoice.id,
  status: invoice.status,
  ocr: invoice.ocr,
  supplier_name: invoice.supplier_name,
  invoice_number: invoice.invoice_number,
  issue_date: invoice.issue_date,
  total_cents: invoice.total_cents,
  confidence: invoice.confidence ?? NOT_KNOWN,
  purchase_order_id: invoice.purchase_order_id,
  file_name: invoice.file_name,
  content_type: invoice.content_type,
  file_url: fileUrl,
  created_by_name: invoice.created_by_name,
  created_at: invoice.created_at.toISOString(),
  confirmed_at: invoice.confirmed_at?.toISOString() ?? null,
  lines: invoice.lines.map((line) => ({
    id: line.id,
    description: line.description,
    stock_item_id: line.stock_item_id,
    quantity_milli: line.quantity_milli,
    unit_price_cents: line.unit_price_cents,
    pack_quantity_milli: line.pack_quantity_milli,
    confidence: line.confidence,
  })),
});

export type InvoiceView = ReturnType<typeof viewOf>;

/** The invoice, when it is still a draft. */
function openDraft(invoice: Invoice | null): Invoice {
  if (!invoice) throw notFound();
  if (invoice.status === 'draft') return invoice;
  throw new Refusal(409, `already_${invoice.status}`, `This invoice was already ${invoice.status}`);
}

/** Supplier invoices: a photo or a PDF that the OCR turns into a draft for the owner to confirm. */
export function createSupplierInvoicesService(deps: SupplierInvoicesDeps) {
  const { pool, storage, now } = deps;

  const withFile = async (invoice: Invoice): Promise<InvoiceView> =>
    viewOf(
      invoice,
      invoice.ocr === 'pending' ? null : await storage.signDownload(fileKey(invoice.id), SIGNED_URL_SECONDS),
    );

  /** Checks the uploaded file and keeps a clean copy. A file that was already checked is only read. */
  async function checkedFile(invoice: Invoice): Promise<{ bytes: Buffer; type: InvoiceType }> {
    const type = invoice.content_type;
    const known = invoice.ocr === 'pending' ? null : await storage.read(fileKey(invoice.id));
    if (known) return { bytes: known, type };
    const upload = await storage.read(uploadKey(invoice.id));
    if (!upload) throw new Refusal(422, 'file_missing', 'The file was not uploaded');
    if (upload.length > MAX_INVOICE_BYTES) throw new Refusal(422, 'file_too_large', 'The file is bigger than 8 MB');
    const isPdf = type === 'application/pdf';
    const clean = !matchesType(type, upload) ? null : isPdf ? upload : await deps.cleanPhoto(upload);
    if (!clean) throw new Refusal(422, 'invalid_file', 'The file is not of the type it claims');
    const file = { bytes: clean, type: isPdf ? type : ('image/webp' as const) };
    await storage.write(fileKey(invoice.id), file.bytes, file.type);
    await storage.remove([uploadKey(invoice.id)]);
    return file;
  }

  const readData = (file: { bytes: Buffer; type: string }): Promise<ReadInvoice | null> =>
    deps.ocr.read(file).catch((error: unknown) => {
      deps.logger.warn({ err: error }, 'ocr provider failed');
      return null;
    });

  async function itemsOf(lines: ConfirmedInvoice['lines']): Promise<Map<string, StockItem>> {
    if (lines.every((line) => line.stock_item_id === null)) return new Map();
    const items = new Map((await deps.inventory.stockItems()).map((item) => [item.id, item]));
    if (lines.some((line) => line.stock_item_id !== null && !items.has(line.stock_item_id))) {
      throw new Refusal(422, 'unknown_item', 'A stock item does not exist');
    }
    return items;
  }

  return {
    list: async (venueId: string): Promise<InvoiceView[]> =>
      (await listInvoices(pool, venueId)).map((invoice) => viewOf(invoice, null)),

    async get(venueId: string, id: string): Promise<InvoiceView> {
      const invoice = await findInvoice(pool, venueId, id);
      if (!invoice) throw notFound();
      return withFile(invoice);
    },

    async requestUpload(actor: Actor, type: InvoiceType, bytes: number, fileName: string | null) {
      const at = now();
      const abandoned = await deleteAbandoned(pool, new Date(at.getTime() - ABANDONED_MS));
      await storage.remove(abandoned.map(uploadKey));
      const id = randomUUID();
      await insertInvoice(pool, actor.venueId, {
        id,
        status: 'draft',
        ocr: 'pending',
        content_type: type,
        file_name: fileName,
        supplier_name: null,
        invoice_number: null,
        issue_date: null,
        total_cents: null,
        confidence: null,
        purchase_order_id: null,
        created_by_name: actor.name,
        created_at: at,
        confirmed_at: null,
      });
      return {
        id,
        upload_url: await storage.signUpload(uploadKey(id), type, bytes, SIGNED_URL_SECONDS),
        expires_at: new Date(at.getTime() + SIGNED_URL_SECONDS * 1000).toISOString(),
      };
    },

    /** Reads the file into a draft. When the OCR fails the draft is empty and is typed by hand. */
    async read(venueId: string, id: string): Promise<InvoiceView> {
      const file = await checkedFile(openDraft(await findInvoice(pool, venueId, id)));
      const data = await readData(file);
      return withTransaction(pool, async (tx) => {
        const invoice = openDraft(await lockInvoice(tx, venueId, id));
        const draft: Invoice = {
          ...invoice,
          content_type: file.type,
          ocr: data ? 'done' : 'failed',
          supplier_name: data?.supplier_name ?? null,
          invoice_number: data?.invoice_number ?? null,
          issue_date: data?.issue_date ?? null,
          total_cents: data?.total_cents ?? null,
          confidence: data?.confidence ?? null,
          lines: (data?.lines ?? []).map((line, position) => ({
            ...line,
            id: randomUUID(),
            invoice_id: id,
            position,
            stock_item_id: null,
            pack_quantity_milli: null,
          })),
        };
        await saveInvoice(tx, draft);
        return withFile(draft);
      });
    },

    /** Confirms the lines the owner checked. The lines with a stock item update its price. */
    async confirm(actor: Actor, id: string, input: ConfirmedInvoice): Promise<InvoiceView> {
      const items = await itemsOf(input.lines);
      const lines = input.lines.map((line, position): InvoiceLineRow => ({
        ...line,
        id: randomUUID(),
        invoice_id: id,
        position,
        pack_quantity_milli: line.pack_quantity_milli ?? null,
        confidence: null,
      }));
      const confirmed = await withTransaction(pool, async (tx) => {
        const invoice = openDraft(await lockInvoice(tx, actor.venueId, id));
        if (invoice.ocr === 'pending') throw new Refusal(409, 'not_read', 'The file was not read yet');
        if (input.purchase_order_id !== null && !(await orderExists(tx, actor.venueId, input.purchase_order_id))) {
          throw new Refusal(422, 'unknown_order', 'The linked order does not exist');
        }
        const next: Invoice = { ...invoice, ...input, lines, status: 'confirmed', confirmed_at: now() };
        await saveInvoice(tx, next);
        for (const { stock_item_id, unit_price_cents, pack_quantity_milli } of lines) {
          if (stock_item_id === null || pack_quantity_milli === null) continue;
          const price = { stock_item_id, price_cents: unit_price_cents, pack_quantity_milli, updated_at: now() };
          await savePrice(tx, actor.venueId, items.get(stock_item_id)?.supplier?.id ?? null, price);
        }
        await audit(tx, actor, {
          action: 'procurement.invoice_confirmed',
          entity: 'supplier_invoice',
          entityId: id,
          data: { invoice_number: input.invoice_number, total_cents: String(input.total_cents) },
        });
        return next;
      });
      if (items.size > 0) await deps.onPricesSaved();
      return withFile(confirmed);
    },

    /** Rejects an invoice. Its file stays and no price changes. */
    async reject(actor: Actor, id: string): Promise<InvoiceView> {
      return withTransaction(pool, async (tx) => {
        const invoice = openDraft(await lockInvoice(tx, actor.venueId, id));
        const rejected: Invoice = { ...invoice, status: 'rejected' };
        await saveInvoice(tx, rejected);
        await audit(tx, actor, {
          action: 'procurement.invoice_rejected',
          entity: 'supplier_invoice',
          entityId: id,
          data: { invoice_number: invoice.invoice_number ?? '' },
        });
        return withFile(rejected);
      });
    },
  };
}

export type SupplierInvoicesService = ReturnType<typeof createSupplierInvoicesService>;
