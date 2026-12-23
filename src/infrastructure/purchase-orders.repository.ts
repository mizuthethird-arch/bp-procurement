import type { DbPool } from '@barpraza/service-kit';
import type { ResultSetHeader, RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import type { StockUnit } from '../domain/order-text.js';

type Db = DbPool | PoolConnection;

export type SendChannel = 'email' | 'whatsapp' | 'manual';
export type OrderStatus = 'draft' | 'sent' | 'partially_received' | 'received';

export interface OrderRow {
  id: string;
  number: number;
  status: OrderStatus;
  supplier_id: string;
  supplier_name: string;
  supplier_email: string | null;
  supplier_phone: string | null;
  sent_channel: SendChannel | null;
  sent_at: Date | null;
  delivery_date: string | null;
  created_by_name: string;
  created_at: Date;
}

export interface OrderLineRow {
  id: string;
  po_id: string;
  position: number;
  stock_item_id: string;
  name: string;
  unit: StockUnit;
  quantity_milli: number;
  received_milli: number;
  price_cents: number | null;
  received_price_cents: number | null;
  pack_quantity_milli: number | null;
}

export type Order = OrderRow & { lines: OrderLineRow[] };

const ORDER_COLUMNS = `id, number, status, supplier_id, supplier_name, supplier_email, supplier_phone, sent_channel,
  sent_at, delivery_date, created_by_name, created_at`;

/** The next order number of a venue. */
export async function nextNumber(tx: PoolConnection, venueId: string): Promise<number> {
  const [result] = await tx.query<ResultSetHeader>(
    `INSERT INTO purchase_order_counters (venue_id, last_number) VALUES (?, LAST_INSERT_ID(1))
     ON DUPLICATE KEY UPDATE last_number = LAST_INSERT_ID(last_number + 1)`,
    [venueId],
  );
  return result.insertId;
}

export async function insertOrder(tx: PoolConnection, venueId: string, { lines, ...order }: Order): Promise<void> {
  await tx.query('INSERT INTO purchase_orders SET ?', [{ ...order, venue_id: venueId }]);
  for (const line of lines) await tx.query('INSERT INTO purchase_order_lines SET ?', [line]);
}

async function withLines(db: Db, orders: OrderRow[]): Promise<Order[]> {
  if (orders.length === 0) return [];
  const [lines] = await db.query<(RowDataPacket & OrderLineRow)[]>(
    `SELECT id, po_id, position, stock_item_id, name, unit, quantity_milli, received_milli, price_cents,
            received_price_cents, pack_quantity_milli
       FROM purchase_order_lines WHERE po_id IN (?) ORDER BY position`,
    [orders.map((order) => order.id)],
  );
  return orders.map((order) => ({ ...order, lines: lines.filter((line) => line.po_id === order.id) }));
}

export async function orderExists(tx: PoolConnection, venueId: string, id: string): Promise<boolean> {
  const [rows] = await tx.query<RowDataPacket[]>('SELECT id FROM purchase_orders WHERE venue_id = ? AND id = ?', [
    venueId,
    id,
  ]);
  return rows.length > 0;
}

export async function listOrders(pool: DbPool, venueId: string): Promise<Order[]> {
  const [rows] = await pool.query<(RowDataPacket & OrderRow)[]>(
    `SELECT ${ORDER_COLUMNS} FROM purchase_orders WHERE venue_id = ? ORDER BY number DESC LIMIT 100`,
    [venueId],
  );
  return withLines(pool, rows);
}

export async function lockOrder(tx: PoolConnection, venueId: string, id: string): Promise<Order | null> {
  const [rows] = await tx.query<(RowDataPacket & OrderRow)[]>(
    `SELECT ${ORDER_COLUMNS} FROM purchase_orders WHERE venue_id = ? AND id = ? FOR UPDATE`,
    [venueId, id],
  );
  return (await withLines(tx, rows))[0] ?? null;
}

export async function saveOrder(tx: PoolConnection, order: Order): Promise<void> {
  const { status, sent_channel, sent_at, delivery_date } = order;
  await tx.query('UPDATE purchase_orders SET ? WHERE id = ?', [
    { status, sent_channel, sent_at, delivery_date },
    order.id,
  ]);
  for (const line of order.lines) {
    await tx.query('UPDATE purchase_order_lines SET received_milli = ?, received_price_cents = ? WHERE id = ?', [
      line.received_milli,
      line.received_price_cents,
      line.id,
    ]);
  }
}
