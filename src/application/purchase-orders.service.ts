import { randomUUID } from 'node:crypto';
import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { PoolConnection } from 'mysql2/promise';
import { orderSubject, orderText } from '../domain/order-text.js';
import { notFound, Refusal } from '../domain/refusal.js';
import { readPrices } from '../infrastructure/costs.repository.js';
import type { InventoryClient, SupplierMessage } from '../infrastructure/platform-clients.js';
import {
  insertOrder,
  listOrders,
  lockOrder,
  nextNumber,
  saveOrder,
  type Order,
  type OrderLineRow,
  type SendChannel,
} from '../infrastructure/purchase-orders.repository.js';
import { audit, outboxOf, type Actor } from './actor.js';

export interface NewOrder {
  supplier_id: string;
  lines: { stock_item_id: string; quantity_milli: number }[];
}

export interface Receipt {
  lines: { line_id: string; quantity_milli: number; price_cents?: number | undefined }[];
  close: boolean;
}

export interface Sending {
  channel: SendChannel;
  delivery_date?: string | undefined;
}

export interface PurchaseOrdersDeps {
  pool: DbPool;
  inventory: Pick<InventoryClient, 'stockItems'>;
  sendMessage: (message: SupplierMessage) => Promise<void>;
  now: () => Date;
}

const madrid = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' });

const lineView = (line: OrderLineRow) => ({
  id: line.id,
  stock_item_id: line.stock_item_id,
  name: line.name,
  unit: line.unit,
  quantity_milli: line.quantity_milli,
  received_milli: line.received_milli,
  price_cents: line.price_cents,
  received_price_cents: line.received_price_cents,
  pack_quantity_milli: line.pack_quantity_milli,
  over_received: line.received_milli > line.quantity_milli,
  price_changed:
    line.price_cents !== null && line.received_price_cents !== null && line.received_price_cents !== line.price_cents,
});

const viewOf = (order: Order) => ({
  id: order.id,
  number: order.number,
  status: order.status,
  supplier_id: order.supplier_id,
  supplier_name: order.supplier_name,
  supplier_email: order.supplier_email,
  supplier_phone: order.supplier_phone,
  sent_channel: order.sent_channel,
  sent_at: order.sent_at?.toISOString() ?? null,
  delivery_date: order.delivery_date,
  message_text: orderText(order),
  created_by_name: order.created_by_name,
  created_at: order.created_at.toISOString(),
  lines: order.lines.map(lineView),
});

export type OrderView = ReturnType<typeof viewOf>;

const alreadyReceived = () => new Refusal(409, 'already_received', 'This order was already received');

function received(line: OrderLineRow, receipt: Receipt): OrderLineRow {
  const arrived = receipt.lines.find((candidate) => candidate.line_id === line.id);
  if (!arrived) return line;
  return {
    ...line,
    received_milli: line.received_milli + arrived.quantity_milli,
    received_price_cents: arrived.price_cents ?? line.received_price_cents,
  };
}

/** Purchase orders: written from the shopping list, sent to the supplier and received into the stock. */
export function createPurchaseOrdersService(deps: PurchaseOrdersDeps) {
  const { pool, now } = deps;

  const note = (tx: PoolConnection, actor: Actor, action: string, order: Order, data: Record<string, string> = {}) =>
    audit(tx, actor, {
      action: `procurement.${action}`,
      entity: 'purchase_order',
      entityId: order.id,
      data: { number: String(order.number), ...data },
    });

  return {
    list: async (venueId: string): Promise<OrderView[]> => (await listOrders(pool, venueId)).map(viewOf),

    async create(tx: PoolConnection, actor: Actor, input: NewOrder): Promise<OrderView> {
      const items = new Map((await deps.inventory.stockItems()).map((item) => [item.id, item]));
      const prices = await readPrices(tx, actor.venueId);
      const id = randomUUID();
      const lines = input.lines.map((line, position): OrderLineRow => {
        const item = items.get(line.stock_item_id);
        if (!item) throw new Refusal(422, 'unknown_item', 'A stock item does not exist');
        if (item.supplier?.id !== input.supplier_id) {
          throw new Refusal(422, 'wrong_supplier', 'A stock item belongs to another supplier');
        }
        const price = prices.get(item.id);
        return {
          id: randomUUID(),
          po_id: id,
          position,
          stock_item_id: item.id,
          name: item.name,
          unit: item.unit,
          quantity_milli: line.quantity_milli,
          received_milli: 0,
          price_cents: price?.price_cents ?? null,
          received_price_cents: null,
          pack_quantity_milli: price?.pack_quantity_milli ?? null,
        };
      });
      const supplier = [...items.values()].find((item) => item.supplier?.id === input.supplier_id)?.supplier;
      const order: Order = {
        id,
        number: await nextNumber(tx, actor.venueId),
        status: 'draft',
        supplier_id: input.supplier_id,
        supplier_name: String(supplier?.name),
        supplier_email: supplier?.email ?? null,
        supplier_phone: supplier?.phone ?? null,
        sent_channel: null,
        sent_at: null,
        delivery_date: null,
        created_by_name: actor.name,
        created_at: now(),
        lines,
      };
      await insertOrder(tx, actor.venueId, order);
      await note(tx, actor, 'order_created', order);
      return viewOf(order);
    },

    /** Sends the order. A failure leaves it as it was, and its text can be sent by hand. */
    async send(actor: Actor, id: string, { channel, delivery_date }: Sending): Promise<OrderView> {
      return withTransaction(pool, async (tx) => {
        const order = await lockOrder(tx, actor.venueId, id);
        if (!order) throw notFound();
        if (order.status !== 'draft' && order.status !== 'sent') throw alreadyReceived();
        if (channel !== 'manual') {
          const to = channel === 'email' ? order.supplier_email : order.supplier_phone;
          if (!to) throw new Refusal(422, 'no_contact', 'The supplier has no address for this channel');
          await deps.sendMessage({ channel, to, subject: orderSubject(order.number), text: orderText(order) });
        }
        const sent: Order = {
          ...order,
          status: 'sent',
          sent_channel: channel,
          sent_at: now(),
          delivery_date: delivery_date ?? order.delivery_date,
        };
        await saveOrder(tx, sent);
        await note(tx, actor, 'order_sent', sent, { channel });
        return viewOf(sent);
      });
    },

    /** Receives all or part of an order. The event makes bp-inventory raise the stock. */
    async receive(tx: PoolConnection, actor: Actor, id: string, receipt: Receipt): Promise<OrderView> {
      const order = await lockOrder(tx, actor.venueId, id);
      if (!order) throw notFound();
      if (order.status === 'draft') throw new Refusal(409, 'not_sent', 'This order was not sent yet');
      if (order.status === 'received') throw alreadyReceived();
      const byId = new Map(order.lines.map((line) => [line.id, line]));
      const arrived = receipt.lines.map(({ line_id, quantity_milli }) => {
        const line = byId.get(line_id);
        if (!line) throw new Refusal(422, 'unknown_line', 'A line is not of this order');
        return { stock_item_id: line.stock_item_id, quantity_milli };
      });
      const lines = order.lines.map((line) => received(line, receipt));
      const isComplete = receipt.close || lines.every((line) => line.received_milli >= line.quantity_milli);
      const updated: Order = {
        ...order,
        lines,
        status: isComplete ? 'received' : 'partially_received',
        delivery_date: madrid.format(now()),
      };
      await saveOrder(tx, updated);
      await outboxOf(actor.venueId).enqueue(tx, 'goods.received', {
        po_id: order.id,
        po_number: order.number,
        staff_id: actor.staffId,
        staff_name: actor.name,
        lines: arrived,
      });
      await note(tx, actor, 'order_received', updated, { status: updated.status });
      return viewOf(updated);
    },
  };
}

export type PurchaseOrdersService = ReturnType<typeof createPurchaseOrdersService>;
