import { withTransaction, type DbPool } from '@barpraza/service-kit';
import type { Logger } from 'pino';
import { dishCosts, type PackPrice } from '../domain/dish-cost.js';
import { notFound } from '../domain/refusal.js';
import {
  readPrices,
  readSnapshots,
  savePrice,
  saveSnapshot,
  type CostSnapshot,
  type PriceRow,
} from '../infrastructure/costs.repository.js';
import type { InventoryClient, MenuDish, StockItem } from '../infrastructure/platform-clients.js';
import { audit, outboxOf, type Actor } from './actor.js';

export interface CostsDeps {
  pool: DbPool;
  logger: Logger;
  venueId: string;
  inventory: InventoryClient;
  readMenu: () => Promise<MenuDish[]>;
  now: () => Date;
}

const priceView = (item: StockItem, price: PriceRow | undefined) => ({
  stock_item_id: item.id,
  name: item.name,
  unit: item.unit,
  supplier_id: item.supplier?.id ?? null,
  supplier_name: item.supplier?.name ?? null,
  price_cents: price?.price_cents ?? null,
  pack_quantity_milli: price?.pack_quantity_milli ?? null,
  updated_at: price?.updated_at.toISOString() ?? null,
});

const isSame = (a: CostSnapshot | undefined, b: CostSnapshot): boolean =>
  a?.name === b.name &&
  a.price_cents === b.price_cents &&
  a.vat_rate_bp === b.vat_rate_bp &&
  a.cost_cents === b.cost_cents &&
  a.on_menu === b.on_menu;

/** The price of each stock item and the cost of each dish made from them. */
export function createCostsService(deps: CostsDeps) {
  const { pool, venueId, now } = deps;
  let running: Promise<unknown> = Promise.resolve();

  async function recalculate(): Promise<{ dishes: number; changed: number }> {
    const [menu, recipes] = await Promise.all([deps.readMenu(), deps.inventory.recipes()]);
    return withTransaction(pool, async (tx) => {
      const costs = dishCosts(recipes, await readPrices(tx, venueId));
      const before = await readSnapshots(tx, venueId);
      const onMenu = new Set(menu.map((dish) => dish.variant_id));
      const after = [
        ...menu.map((dish) => ({ ...dish, cost_cents: costs.get(dish.variant_id) ?? null, on_menu: true })),
        ...[...before.values()]
          .filter((dish) => !onMenu.has(dish.variant_id))
          .map((dish) => ({ ...dish, on_menu: false })),
      ];
      const changed = after.filter((dish) => !isSame(before.get(dish.variant_id), dish));
      for (const dish of changed) {
        await saveSnapshot(tx, venueId, dish, now());
        await outboxOf(venueId).enqueue(tx, 'cost.snapshot_updated', {
          variant_id: dish.variant_id,
          name: dish.name,
          price_cents: dish.price_cents,
          vat_rate_bp: dish.vat_rate_bp,
          cost_cents: dish.cost_cents,
          on_menu: dish.on_menu,
        });
      }
      return { dishes: menu.length, changed: changed.length };
    });
  }

  /** Recalculates every dish and publishes the ones that changed. Runs one at a time, so an old answer never wins. */
  function refresh(): Promise<{ dishes: number; changed: number }> {
    const next = running.then(recalculate);
    running = next.catch(() => undefined);
    return next;
  }

  /** Refreshes after a price is saved. The price stays when it fails: the nightly job tries again. */
  async function refreshAfterSaving(): Promise<void> {
    await refresh().catch((error: unknown) => {
      deps.logger.warn({ err: error }, 'costs were not refreshed after a price change');
    });
  }

  return {
    refresh,
    refreshAfterSaving,

    async prices() {
      const items = await deps.inventory.stockItems();
      const prices = await readPrices(pool, venueId);
      return items.map((item) => priceView(item, prices.get(item.id)));
    },

    async setPrice(actor: Actor, stockItemId: string, price: PackPrice) {
      const item = (await deps.inventory.stockItems()).find((candidate) => candidate.id === stockItemId);
      if (!item) throw notFound();
      const row = { ...price, stock_item_id: stockItemId, updated_at: now() };
      await withTransaction(pool, async (tx) => {
        await savePrice(tx, venueId, item.supplier?.id ?? null, row);
        await audit(tx, actor, {
          action: 'procurement.price_changed',
          entity: 'stock_item',
          entityId: stockItemId,
          data: { price_cents: String(price.price_cents), pack_quantity_milli: String(price.pack_quantity_milli) },
        });
      });
      await refreshAfterSaving();
      return priceView(item, row);
    },
  };
}

export type CostsService = ReturnType<typeof createCostsService>;
