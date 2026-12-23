import { idempotent, type DbPool } from '@barpraza/service-kit';
import type { ErrorRequestHandler, Express } from 'express';
import { z } from 'zod';
import type { CostsService } from '../application/costs.service.js';
import type { PurchaseOrdersService } from '../application/purchase-orders.service.js';
import type { SupplierInvoicesService } from '../application/supplier-invoices.service.js';
import { INVOICE_TYPES, MAX_INVOICE_BYTES } from '../domain/invoice-file.js';
import { Refusal } from '../domain/refusal.js';
import type { IsEnabled } from '../infrastructure/flags.js';
import { actorOf } from './actor.js';
import { refuse } from './body.js';
import { requireCsrf, type CsrfOptions } from './csrf.js';
import { refuseCookies, requireFlag, type Auth } from './guards.js';

const quantity = z.number().int().min(1).max(1_000_000_000);
const price = z.number().int().min(0).max(10_000_000);
const isUnique = (values: string[]): boolean => new Set(values).size === values.length;

const priceSchema = z.strictObject({ price_cents: price, pack_quantity_milli: quantity });
const orderSchema = z.strictObject({
  supplier_id: z.uuid(),
  lines: z
    .array(z.strictObject({ stock_item_id: z.uuid(), quantity_milli: quantity }))
    .min(1)
    .max(200)
    .refine((lines) => isUnique(lines.map((line) => line.stock_item_id))),
});
const sendSchema = z.strictObject({
  channel: z.enum(['email', 'whatsapp', 'manual']),
  delivery_date: z.iso.date().optional(),
});
const receiptSchema = z.strictObject({
  lines: z
    .array(z.strictObject({ line_id: z.uuid(), quantity_milli: quantity, price_cents: price.optional() }))
    .min(1)
    .max(200)
    .refine((lines) => isUnique(lines.map((line) => line.line_id))),
  close: z.boolean().default(false),
});
const uploadSchema = z.strictObject({
  content_type: z.enum(INVOICE_TYPES),
  bytes: z.number().int().min(1).max(MAX_INVOICE_BYTES),
  file_name: z.string().trim().min(1).max(120).optional(),
});
const confirmSchema = z.strictObject({
  supplier_name: z.string().trim().min(1).max(120),
  invoice_number: z.string().trim().min(1).max(60),
  issue_date: z.iso.date(),
  total_cents: z.number().int().min(0).max(1_000_000_000),
  purchase_order_id: z.uuid().nullable().default(null),
  lines: z
    .array(
      z
        .strictObject({
          description: z.string().trim().min(1).max(200),
          stock_item_id: z.uuid().nullable(),
          quantity_milli: quantity,
          unit_price_cents: price,
          pack_quantity_milli: quantity.optional(),
        })
        .refine((line) => line.stock_item_id === null || line.pack_quantity_milli !== undefined),
    )
    .min(1)
    .max(200),
});

/** The body checked against the schema. */
function parsed<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new Refusal(422, 'validation_error', 'The body does not match the contract');
  return result.data;
}

const answerRefusals: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof Refusal) refuse(res, error.status, error.code, error.message);
  else next(error);
};

export interface RouteDeps {
  pool: DbPool;
  costs: CostsService;
  orders: PurchaseOrdersService;
  invoices: SupplierInvoicesService;
  auth: Auth;
  csrf: CsrfOptions;
  staffCookie: string;
  isEnabled: IsEnabled;
}

/** Registers prices and costs, purchase orders and supplier invoices. */
export function registerRoutes(app: Express, deps: RouteDeps): void {
  const { pool, costs, orders, invoices, auth, staffCookie } = deps;
  const manager = auth.requireStaff('procurement.manage');
  const receiver = auth.requireStaff('stock.adjust');
  const csrf = requireCsrf(deps.csrf);
  const margins = requireFlag(deps.isEnabled, 'procurement.margins');
  const ordering = requireFlag(deps.isEnabled, 'procurement.purchase_orders');
  const invoicing = requireFlag(deps.isEnabled, 'procurement.supplier_invoices');

  app.get('/api/v1/supplier-prices', manager, async (_req, res) => {
    res.json({ items: await costs.prices() });
  });

  app.put('/api/v1/supplier-prices/:id', manager, csrf, margins, async (req, res) => {
    const body = parsed(priceSchema, req.body);
    res.json(await costs.setPrice(actorOf(req, res, staffCookie), String(req.params['id']), body));
  });

  app.post(
    '/internal/jobs/cost-refresh',
    refuseCookies,
    auth.requireService('jobs.run'),
    margins,
    async (_req, res) => {
      res.json({ job: 'cost-refresh', ...(await costs.refresh()) });
    },
  );

  app.get('/api/v1/purchase-orders', receiver, async (req, res) => {
    res.json({ items: await orders.list(actorOf(req, res, staffCookie).venueId) });
  });

  app.post('/api/v1/purchase-orders', manager, csrf, ordering, (req, res, next) => {
    const body = parsed(orderSchema, req.body);
    const actor = actorOf(req, res, staffCookie);
    return idempotent(pool, 'purchase-orders', async (_req, tx) => ({
      status: 201,
      body: await orders.create(tx, actor, body),
    }))(req, res, next);
  });

  app.post('/api/v1/purchase-orders/:id/send', manager, csrf, ordering, async (req, res) => {
    const body = parsed(sendSchema, req.body);
    res.json(await orders.send(actorOf(req, res, staffCookie), String(req.params['id']), body));
  });

  app.post('/api/v1/purchase-orders/:id/receive', receiver, csrf, ordering, (req, res, next) => {
    const body = parsed(receiptSchema, req.body);
    const actor = actorOf(req, res, staffCookie);
    const id = String(req.params['id']).slice(0, 36);
    return idempotent(pool, `purchase-orders.receive.${id}`, async (_req, tx) => ({
      status: 200,
      body: await orders.receive(tx, actor, id, body),
    }))(req, res, next);
  });

  app.get('/api/v1/supplier-invoices', manager, async (req, res) => {
    res.json({ items: await invoices.list(actorOf(req, res, staffCookie).venueId) });
  });

  app.post('/api/v1/supplier-invoices', manager, csrf, invoicing, async (req, res) => {
    const { content_type, bytes, file_name = null } = parsed(uploadSchema, req.body);
    const actor = actorOf(req, res, staffCookie);
    res.status(201).json(await invoices.requestUpload(actor, content_type, bytes, file_name));
  });

  app.get('/api/v1/supplier-invoices/:id', manager, async (req, res) => {
    res.json(await invoices.get(actorOf(req, res, staffCookie).venueId, String(req.params['id'])));
  });

  app.post('/api/v1/supplier-invoices/:id/read', manager, csrf, invoicing, async (req, res) => {
    res.json(await invoices.read(actorOf(req, res, staffCookie).venueId, String(req.params['id'])));
  });

  app.post('/api/v1/supplier-invoices/:id/confirm', manager, csrf, invoicing, async (req, res) => {
    const body = parsed(confirmSchema, req.body);
    res.json(await invoices.confirm(actorOf(req, res, staffCookie), String(req.params['id']), body));
  });

  app.post('/api/v1/supplier-invoices/:id/reject', manager, csrf, invoicing, async (req, res) => {
    res.json(await invoices.reject(actorOf(req, res, staffCookie), String(req.params['id'])));
  });

  app.use(answerRefusals);
}
