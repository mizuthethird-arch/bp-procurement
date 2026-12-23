import { randomUUID } from 'node:crypto';
import { withTransaction } from '@barpraza/service-kit';
import { expectMatchesOpenApi } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPurchaseOrdersService, type OrderView } from '../src/application/purchase-orders.service.js';
import { Refusal } from '../src/domain/refusal.js';
import type { SupplierMessage } from '../src/infrastructure/platform-clients.js';
import { published, startDatabase, type Database } from './database.js';
import {
  inventory,
  PAN,
  PULPO,
  SAL,
  STAFF_ID,
  startIdentity,
  staffHeaders,
  SUPPLIER,
  testApp,
  VENUE_ID,
  type Fakes,
  type Identity,
} from './helpers.js';

const TWO_LINES = {
  supplier_id: SUPPLIER.id,
  lines: [
    { stock_item_id: PULPO.id, quantity_milli: 5_000_000 },
    { stock_item_id: PAN.id, quantity_milli: 20_000 },
  ],
};

let db: Database;
let identity: Identity;
let messages: SupplierMessage[];

beforeAll(async () => {
  db = await startDatabase();
  identity = await startIdentity();
});
afterAll(async () => {
  await identity.close();
  await db.stop();
});
beforeEach(async () => {
  messages = [];
  for (const table of [
    'purchase_order_lines',
    'purchase_orders',
    'purchase_order_counters',
    'supplier_prices',
    'idempotency_keys',
    'outbox',
  ]) {
    await db.pool.query(`DELETE FROM ${table}`);
  }
});

const app = (fakes: Fakes = {}) =>
  testApp(identity.auth, db.pool, {
    sendMessage: (message) => {
      messages.push(message);
      return Promise.resolve();
    },
    ...fakes,
  });

interface Call {
  key?: string;
  permissions?: string[];
  claims?: Record<string, unknown>;
  fakes?: Fakes;
}
const post = async (path: string, body: object, { key = randomUUID(), permissions, claims, fakes }: Call = {}) =>
  request(app(fakes))
    .post(`/api/v1/purchase-orders${path}`)
    .set({
      ...(await staffHeaders(identity, permissions ?? ['procurement.manage', 'stock.adjust'], claims)),
      'Idempotency-Key': key,
    })
    .send(body);

const newOrder = async (body: object = TWO_LINES) => (await post('', body)).body as OrderView;
async function sentOrder(): Promise<OrderView> {
  const order = await newOrder();
  return (await post(`/${order.id}/send`, { channel: 'manual' })).body as OrderView;
}
const lineOf = (order: OrderView, name: string) =>
  order.lines.find((line) => line.name === name) as OrderView['lines'][number];
const setPrice = (id: string, cents: number) =>
  db.pool.query('INSERT INTO supplier_prices VALUES (?, ?, ?, ?, ?, NOW(3))', [
    VENUE_ID,
    id,
    SUPPLIER.id,
    cents,
    1_000_000,
  ]);

describe('creating an order', () => {
  it('drafts it with the supplier, the known prices and the text to send', async () => {
    await setPrice(PULPO.id, 1200);
    const answer = await post('', TWO_LINES);
    expect(answer.status).toBe(201);
    expectMatchesOpenApi(answer, 'procurement', 'postPurchaseOrders');
    expect(answer.body).toMatchObject({
      number: 1,
      status: 'draft',
      supplier_name: 'Pescados Dev',
      supplier_email: 'pedidos@proveedor.test',
      created_by_name: 'Uxía Test',
      message_text: 'Pedido n.º 1 de Bar Praza\n\n- Pulpo fresco: 5 kg\n- Pan: 20 ud.\n\nGracias.',
    });
    expect(lineOf(answer.body, 'Pulpo fresco').price_cents).toBe(1200);
    expect(lineOf(answer.body, 'Pan').price_cents).toBeNull();
  });

  it('numbers orders one after another, also when they come together', async () => {
    const service = createPurchaseOrdersService({
      pool: db.pool,
      inventory,
      sendMessage: () => Promise.resolve(),
      now: () => new Date(),
    });
    const actor = { venueId: VENUE_ID, staffId: STAFF_ID, name: 'Uxía Test', requestId: 'r1' };
    const create = () => withTransaction(db.pool, (tx) => service.create(tx, actor, TWO_LINES));
    const orders = await Promise.all([create(), create(), create()]);
    expect(orders.map((order) => order.number).sort()).toEqual([1, 2, 3]);
  });

  it('creates one order for a repeated key', async () => {
    const [first, second] = [await post('', TWO_LINES, { key: 'k1' }), await post('', TWO_LINES, { key: 'k1' })];
    expect(second.body).toEqual(first.body);
    const list = await request(app())
      .get('/api/v1/purchase-orders')
      .set(await staffHeaders(identity, ['stock.adjust']));
    expectMatchesOpenApi(list, 'procurement', 'getPurchaseOrders');
    expect(list.body.items).toHaveLength(1);
  });

  it('works with a token that has no display name', async () => {
    const answer = await post('', TWO_LINES, { claims: { stf: 1, name: 1 } });
    expect(answer.body).toMatchObject({ status: 'draft', created_by_name: '' });
  });

  it('lists nothing before the first order', async () => {
    const list = await request(app())
      .get('/api/v1/purchase-orders')
      .set(await staffHeaders(identity, ['stock.adjust']));
    expect(list.body).toEqual({ items: [] });
  });

  it('refuses an item that does not exist, one of another supplier and a wrong body', async () => {
    const order = (stock_item_id: string) => ({ ...TWO_LINES, lines: [{ stock_item_id, quantity_milli: 1 }] });
    const unknown = await post('', order(randomUUID()));
    expect([unknown.status, unknown.body.error.code]).toEqual([422, 'unknown_item']);
    expect((await post('', order(SAL.id))).body.error.code).toBe('wrong_supplier');
    const repeated = { ...TWO_LINES, lines: [TWO_LINES.lines[0], TWO_LINES.lines[0]] };
    for (const body of [repeated, { ...TWO_LINES, lines: [] }, { ...TWO_LINES, supplier_id: 'x' }]) {
      expect((await post('', body)).body.error.code).toBe('validation_error');
    }
  });

  it('can be repeated with the same key after inventory was down', async () => {
    const down = {
      ...inventory,
      stockItems: () => Promise.reject(new Refusal(502, 'inventory_unavailable', 'down')),
    };
    expect((await post('', TWO_LINES, { key: 'k2', fakes: { inventory: down } })).status).toBe(502);
    expect((await post('', TWO_LINES, { key: 'k2' })).status).toBe(201);
  });

  it('refuses staff that only receives, and a flag that is off', async () => {
    expect((await post('', TWO_LINES, { permissions: ['stock.adjust'] })).status).toBe(403);
    const off = await post('', TWO_LINES, { fakes: { isEnabled: () => Promise.resolve(false) } });
    expect(off.body.error.code).toBe('feature_disabled');
  });
});

describe('sending an order', () => {
  it.each([
    ['email', 'pedidos@proveedor.test'],
    ['whatsapp', '+34 600 000 001'],
  ])('sends it by %s', async (channel, to) => {
    const order = await newOrder();
    const answer = await post(`/${order.id}/send`, { channel });
    expectMatchesOpenApi(answer, 'procurement', 'postPurchaseOrdersByIdSend');
    expect(answer.body).toMatchObject({ status: 'sent', sent_channel: channel });
    expect(messages).toEqual([{ channel, to, subject: 'Pedido n.º 1 de Bar Praza', text: order.message_text }]);
  });

  it('keeps the day the goods are expected, also when it is sent again without one', async () => {
    const order = await newOrder();
    expect(order.delivery_date).toBeNull();
    const first = await post(`/${order.id}/send`, { channel: 'manual', delivery_date: '2026-12-26' });
    expect(first.body.delivery_date).toBe('2026-12-26');
    expect((await post(`/${order.id}/send`, { channel: 'manual' })).body.delivery_date).toBe('2026-12-26');
    expect((await post(`/${order.id}/send`, { channel: 'manual', delivery_date: 'mañana' })).status).toBe(422);
  });

  it('only marks it as sent by hand', async () => {
    expect(await sentOrder()).toMatchObject({ status: 'sent', sent_channel: 'manual' });
    expect(messages).toEqual([]);
  });

  it('leaves it a draft when sending fails, so it can be sent by hand', async () => {
    const order = await newOrder();
    const failing = { sendMessage: () => Promise.reject(new Refusal(502, 'send_failed', 'down')) };
    const failed = await post(`/${order.id}/send`, { channel: 'email' }, { fakes: failing });
    expect([failed.status, failed.body.error.code]).toEqual([502, 'send_failed']);
    expect((await post(`/${order.id}/send`, { channel: 'manual' })).body).toMatchObject({ status: 'sent' });
  });

  it('can be sent again, but not once goods came', async () => {
    const order = await sentOrder();
    expect((await post(`/${order.id}/send`, { channel: 'email' })).status).toBe(200);
    const lines = [{ line_id: order.lines[0]?.id, quantity_milli: 1 }];
    await post(`/${order.id}/receive`, { lines });
    const late = await post(`/${order.id}/send`, { channel: 'email' });
    expect([late.status, late.body.error.code]).toEqual([409, 'already_received']);
  });

  it.each(['email', 'whatsapp'])('refuses %s when the supplier has no address for it', async (channel) => {
    const supplier = { ...SUPPLIER, email: null, phone: null };
    const items = { ...inventory, stockItems: () => Promise.resolve([{ ...PULPO, supplier }]) };
    const body = { ...TWO_LINES, lines: [TWO_LINES.lines[0]] };
    const order = (await post('', body, { fakes: { inventory: items } })).body as OrderView;
    expect((await post(`/${order.id}/send`, { channel })).body.error.code).toBe('no_contact');
  });

  it('refuses an unknown order and an unknown channel', async () => {
    expect((await post(`/${randomUUID()}/send`, { channel: 'email' })).status).toBe(404);
    expect((await post(`/${randomUUID()}/send`, { channel: 'fax' })).status).toBe(422);
  });
});

describe('receiving an order', () => {
  it('receives a part, then the rest, and tells inventory only what came each time', async () => {
    const order = await sentOrder();
    const [pulpo, pan] = [lineOf(order, 'Pulpo fresco'), lineOf(order, 'Pan')];
    const part = await post(`/${order.id}/receive`, { lines: [{ line_id: pulpo.id, quantity_milli: 2_000_000 }] });
    expectMatchesOpenApi(part, 'procurement', 'postPurchaseOrdersByIdReceive');
    expect(part.body.status).toBe('partially_received');
    const rest = await post(`/${order.id}/receive`, {
      lines: [
        { line_id: pulpo.id, quantity_milli: 3_000_000 },
        { line_id: pan.id, quantity_milli: 20_000 },
      ],
    });
    expect(rest.body.status).toBe('received');
    expect(lineOf(rest.body, 'Pulpo fresco')).toMatchObject({ received_milli: 5_000_000, over_received: false });
    const event = { po_id: order.id, po_number: 1, staff_id: STAFF_ID, staff_name: 'Uxía Test' };
    expect(await published(db.pool, 'goods.received')).toEqual([
      { ...event, lines: [{ stock_item_id: PULPO.id, quantity_milli: 2_000_000 }] },
      {
        ...event,
        lines: [
          { stock_item_id: PULPO.id, quantity_milli: 3_000_000 },
          { stock_item_id: PAN.id, quantity_milli: 20_000 },
        ],
      },
    ]);
  });

  it('takes the Madrid day of the receipt as the delivery', async () => {
    const order = await sentOrder();
    const body = { lines: [{ line_id: order.lines[0]?.id, quantity_milli: 1 }] };
    const late = { now: () => new Date('2026-12-26T23:30:00Z') };
    const answer = await post(`/${order.id}/receive`, body, { fakes: late });
    expect(answer.body.delivery_date).toBe('2026-12-27');
  });

  it('flags more than ordered and another price for the owner', async () => {
    await setPrice(PULPO.id, 1200);
    const order = await sentOrder();
    const [pulpo, pan] = [lineOf(order, 'Pulpo fresco'), lineOf(order, 'Pan')];
    const { body } = await post(`/${order.id}/receive`, {
      lines: [
        { line_id: pulpo.id, quantity_milli: 6_000_000, price_cents: 1350 },
        { line_id: pan.id, quantity_milli: 20_000, price_cents: 90 },
      ],
    });
    expect(lineOf(body, 'Pulpo fresco')).toMatchObject({
      over_received: true,
      price_changed: true,
      price_cents: 1200,
      received_price_cents: 1350,
    });
    expect(lineOf(body, 'Pan')).toMatchObject({ over_received: false, price_changed: false });
  });

  it('does not flag the same price', async () => {
    await setPrice(PULPO.id, 1200);
    const order = await sentOrder();
    const lines = [{ line_id: lineOf(order, 'Pulpo fresco').id, quantity_milli: 1, price_cents: 1200 }];
    const { body } = await post(`/${order.id}/receive`, { lines });
    expect(lineOf(body, 'Pulpo fresco').price_changed).toBe(false);
  });

  it('closes an order whose rest will not come', async () => {
    const order = await sentOrder();
    const body = { lines: [{ line_id: order.lines[0]?.id, quantity_milli: 1 }], close: true };
    expect((await post(`/${order.id}/receive`, body)).body.status).toBe('received');
    expect((await post(`/${order.id}/receive`, body)).body.error.code).toBe('already_received');
  });

  it('receives once for a repeated key, and the same key on another order is another receipt', async () => {
    const order = await sentOrder();
    const body = { lines: [{ line_id: order.lines[0]?.id, quantity_milli: 1000 }] };
    await post(`/${order.id}/receive`, body, { key: 'r1' });
    const again = await post(`/${order.id}/receive`, body, { key: 'r1' });
    expect(again.body.lines[0].received_milli).toBe(1000);
    expect(await published(db.pool, 'goods.received')).toHaveLength(1);
    const other = await sentOrder();
    expect((await post(`/${other.id}/receive`, body, { key: 'r1' })).body.error.code).toBe('unknown_line');
  });

  it('refuses a draft, an unknown order and a repeated line', async () => {
    const draft = await newOrder();
    const line = { line_id: draft.lines[0]?.id, quantity_milli: 1 };
    expect((await post(`/${draft.id}/receive`, { lines: [line] })).body.error.code).toBe('not_sent');
    expect((await post(`/${randomUUID()}/receive`, { lines: [line] })).status).toBe(404);
    expect((await post(`/${draft.id}/receive`, { lines: [line, line] })).status).toBe(422);
  });

  it('lets staff that only adjusts stock receive', async () => {
    const order = await sentOrder();
    const body = { lines: [{ line_id: order.lines[0]?.id, quantity_milli: 1 }] };
    expect((await post(`/${order.id}/receive`, body, { permissions: ['stock.adjust'] })).status).toBe(200);
  });
});
