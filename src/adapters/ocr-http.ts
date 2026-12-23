import { z } from 'zod';
import type { Ocr } from '../ports/invoice-files.js';

const TIMEOUT_MS = 12_000;
const cents = z.number().int().min(0).max(1_000_000_000);

const confidence = z
  .number()
  .min(0)
  .max(1)
  .transform((value) => Math.round(value * 100))
  .nullable()
  .default(null);

const answerSchema = z.object({
  supplier: z.object({ name: z.string().min(1).max(120) }),
  invoice_number: z.string().min(1).max(60),
  issue_date: z.iso.date(),
  total_cents: cents,
  confidence: z
    .object({ supplier: confidence, invoice_number: confidence, issue_date: confidence, total_cents: confidence })
    .prefault({}),
  lines: z
    .array(
      z.object({
        description: z.string().min(1).max(200),
        quantity: z.number().min(0.001).max(1_000_000),
        unit_price_cents: cents,
        confidence,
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
      const { supplier, lines, confidence: sure, ...invoice } = answerSchema.parse(await response.json());
      const { supplier: supplier_name, ...rest } = sure;
      return {
        supplier_name: supplier.name,
        ...invoice,
        confidence: { supplier_name, ...rest },
        lines: lines.map(({ quantity, ...line }) => ({ ...line, quantity_milli: Math.round(quantity * 1000) })),
      };
    },
  };
}
