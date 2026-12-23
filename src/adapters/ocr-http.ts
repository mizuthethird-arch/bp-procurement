import { z } from 'zod';
import type { Ocr } from '../ports/invoice-files.js';

const TIMEOUT_MS = 30_000;
const cents = z.number().int().min(0).max(1_000_000_000);

const answerSchema = z.object({
  supplier: z.object({ name: z.string().min(1).max(120) }),
  invoice_number: z.string().min(1).max(60),
  issue_date: z.iso.date(),
  total_cents: cents,
  lines: z
    .array(
      z.object({
        description: z.string().min(1).max(200),
        quantity: z.number().min(0.001).max(1_000_000),
        unit_price_cents: cents,
      }),
    )
    .max(200),
});

/** Reads invoices with the OCR provider. */
export function createOcr(url: string): Ocr {
  return {
    async read({ bytes, type }) {
      const response = await fetch(`${url}/extract`, {
        method: 'POST',
        headers: { 'content-type': type },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`ocr answered ${String(response.status)}`);
      const { supplier, lines, invoice_number, issue_date, total_cents } = answerSchema.parse(await response.json());
      return {
        supplier_name: supplier.name,
        invoice_number,
        issue_date,
        total_cents,
        lines: lines.map(({ description, quantity, unit_price_cents }) => ({
          description,
          quantity_milli: Math.round(quantity * 1000),
          unit_price_cents,
        })),
      };
    },
  };
}
