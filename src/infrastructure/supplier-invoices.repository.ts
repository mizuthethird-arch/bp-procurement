import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import type { InvoiceType } from '../domain/invoice-file.js';
import type { InvoiceConfidence } from '../ports/invoice-files.js';

type Db = DbPool | PoolConnection;

export interface InvoiceRow {
  id: string;
  status: 'draft' | 'confirmed' | 'rejected';
  ocr: 'pending' | 'done' | 'failed';
  content_type: InvoiceType;
  file_name: string | null;
  supplier_name: string | null;
  invoice_number: string | null;
  issue_date: string | null;
  total_cents: number | null;
  confidence: InvoiceConfidence | null;
  purchase_order_id: string | null;
  created_by_name: string;
  created_at: Date;
  confirmed_at: Date | null;
}

export interface InvoiceLineRow {
  id: string;
  invoice_id: string;
  position: number;
  description: string;
  stock_item_id: string | null;
  quantity_milli: number;
  unit_price_cents: number;
  pack_quantity_milli: number | null;
  confidence: number | null;
}

export type Invoice = InvoiceRow & { lines: InvoiceLineRow[] };

const COLUMNS = `id, status, ocr, content_type, file_name, supplier_name, invoice_number, issue_date, total_cents, confidence,
  purchase_order_id, created_by_name, created_at, confirmed_at`;

export async function insertInvoice(pool: DbPool, venueId: string, invoice: InvoiceRow): Promise<void> {
  await pool.query('INSERT INTO supplier_invoices SET ?', [{ ...invoice, venue_id: venueId }]);
}

async function withLines(db: Db, invoices: InvoiceRow[]): Promise<Invoice[]> {
  if (invoices.length === 0) return [];
  const [lines] = await db.query<(RowDataPacket & InvoiceLineRow)[]>(
    `SELECT id, invoice_id, position, description, stock_item_id, quantity_milli, unit_price_cents, pack_quantity_milli,
            confidence
       FROM supplier_invoice_lines WHERE invoice_id IN (?) ORDER BY position`,
    [invoices.map((invoice) => invoice.id)],
  );
  return invoices.map((invoice) => ({ ...invoice, lines: lines.filter((line) => line.invoice_id === invoice.id) }));
}

/** The last invoices whose file was read. */
export async function listInvoices(pool: DbPool, venueId: string): Promise<Invoice[]> {
  const [rows] = await pool.query<(RowDataPacket & InvoiceRow)[]>(
    `SELECT ${COLUMNS} FROM supplier_invoices WHERE venue_id = ? AND ocr <> 'pending'
      ORDER BY created_at DESC, id LIMIT 100`,
    [venueId],
  );
  return withLines(pool, rows);
}

export async function findInvoice(db: Db, venueId: string, id: string, lock = ''): Promise<Invoice | null> {
  const [rows] = await db.query<(RowDataPacket & InvoiceRow)[]>(
    `SELECT ${COLUMNS} FROM supplier_invoices WHERE venue_id = ? AND id = ? ${lock}`,
    [venueId, id],
  );
  return (await withLines(db, rows))[0] ?? null;
}

export const lockInvoice = (tx: PoolConnection, venueId: string, id: string): Promise<Invoice | null> =>
  findInvoice(tx, venueId, id, 'FOR UPDATE');

/** Saves the invoice and replaces its lines. */
export async function saveInvoice(tx: PoolConnection, { lines, ...invoice }: Invoice): Promise<void> {
  const confidence = invoice.confidence && JSON.stringify(invoice.confidence);
  await tx.query('UPDATE supplier_invoices SET ? WHERE id = ?', [{ ...invoice, confidence }, invoice.id]);
  await tx.query('DELETE FROM supplier_invoice_lines WHERE invoice_id = ?', [invoice.id]);
  for (const line of lines) await tx.query('INSERT INTO supplier_invoice_lines SET ?', [line]);
}

/** Forgets the uploads that were never read. Answers their ids. */
export async function deleteAbandoned(pool: DbPool, before: Date): Promise<string[]> {
  const [rows] = await pool.query<(RowDataPacket & { id: string })[]>(
    "SELECT id FROM supplier_invoices WHERE ocr = 'pending' AND created_at < ? LIMIT 100",
    [before],
  );
  const ids = rows.map((row) => row.id);
  if (ids.length > 0) await pool.query("DELETE FROM supplier_invoices WHERE id IN (?) AND ocr = 'pending'", [ids]);
  return ids;
}
