import type { DbPool } from '@barpraza/service-kit';
import type { RowDataPacket } from 'mysql2';
import type { PoolConnection } from 'mysql2/promise';
import type { MenuDish } from './platform-clients.js';

type Db = DbPool | PoolConnection;

export interface PriceRow {
  stock_item_id: string;
  price_cents: number;
  pack_quantity_milli: number;
  updated_at: Date;
}

/** The price of each stock item, by its id. */
export async function readPrices(db: Db, venueId: string): Promise<Map<string, PriceRow>> {
  const [rows] = await db.query<(RowDataPacket & PriceRow)[]>(
    'SELECT stock_item_id, price_cents, pack_quantity_milli, updated_at FROM supplier_prices WHERE venue_id = ?',
    [venueId],
  );
  return new Map(rows.map((row) => [row.stock_item_id, row]));
}

export async function savePrice(
  tx: PoolConnection,
  venueId: string,
  supplierId: string | null,
  price: PriceRow,
): Promise<void> {
  await tx.query(
    `REPLACE INTO supplier_prices (venue_id, stock_item_id, supplier_id, price_cents, pack_quantity_milli, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [venueId, price.stock_item_id, supplierId, price.price_cents, price.pack_quantity_milli, price.updated_at],
  );
}

export interface CostSnapshot extends MenuDish {
  cost_cents: number | null;
  on_menu: boolean;
}

/** The last cost of each dish, by its variant. */
export async function readSnapshots(tx: PoolConnection, venueId: string): Promise<Map<string, CostSnapshot>> {
  const [rows] = await tx.query<RowDataPacket[]>(
    'SELECT variant_id, name, price_cents, vat_rate_bp, cost_cents, on_menu FROM cost_snapshots WHERE venue_id = ?',
    [venueId],
  );
  return new Map(
    rows.map((row) => [String(row['variant_id']), { ...(row as CostSnapshot), on_menu: Boolean(row['on_menu']) }]),
  );
}

export async function saveSnapshot(tx: PoolConnection, venueId: string, dish: CostSnapshot, at: Date): Promise<void> {
  await tx.query(
    `REPLACE INTO cost_snapshots (venue_id, variant_id, name, price_cents, vat_rate_bp, cost_cents, on_menu, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [venueId, dish.variant_id, dish.name, dish.price_cents, dish.vat_rate_bp, dish.cost_cents, dish.on_menu, at],
  );
}
