import { z } from 'zod';
import { Refusal } from '../domain/refusal.js';
import { okJson, type InternalApi } from './internal-api.js';

const TIMEOUT_MS = 5000;
const DEFAULT_VAT_BP = 1000;

const recipesSchema = z.object({
  lines: z.array(z.object({ variant_id: z.string(), stock_item_id: z.string(), quantity_milli: z.number() })),
});
const stockItemsSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      unit: z.enum(['g', 'ml', 'unit']),
      supplier: z
        .object({ id: z.string(), name: z.string(), email: z.string().nullable(), phone: z.string().nullable() })
        .nullable(),
    }),
  ),
});
const menuSchema = z.object({
  categories: z.array(
    z.object({
      items: z.array(
        z.object({
          name: z.string(),
          variants: z.array(
            z.object({
              id: z.string(),
              name: z.string(),
              price_cents: z.number().int(),
              vat_rate_bp: z.number().int().default(DEFAULT_VAT_BP),
            }),
          ),
        }),
      ),
    }),
  ),
});

export type StockItem = z.infer<typeof stockItemsSchema>['items'][number];

async function orRefuse<T>(code: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw Object.assign(new Refusal(502, code, 'Another part of the system does not answer now'), { cause: error });
  }
}

/** Reads the recipes and the stock items from bp-inventory. */
export function createInventoryClient(api: InternalApi) {
  return {
    recipes: () =>
      orRefuse('inventory_unavailable', async () =>
        recipesSchema.parse(await okJson(await api('recipes.read', '/internal/recipes'))),
      ).then((answer) => answer.lines),
    stockItems: () =>
      orRefuse('inventory_unavailable', async () =>
        stockItemsSchema.parse(await okJson(await api('recipes.read', '/internal/stock-items'))),
      ).then((answer) => answer.items),
  };
}

export type InventoryClient = ReturnType<typeof createInventoryClient>;

export interface MenuDish {
  variant_id: string;
  name: string;
  price_cents: number;
  vat_rate_bp: number;
}

/** Reads the sizes of the dishes on the menu from bp-catalog, named as the order lines name them. */
export function createMenuReader(catalogUrl: string) {
  return async (): Promise<MenuDish[]> => {
    const menu = await orRefuse('catalog_unavailable', async () => {
      const response = await fetch(`${catalogUrl}/api/v1/menu`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      return menuSchema.parse(await okJson(response));
    });
    return menu.categories
      .flatMap((category) => category.items)
      .flatMap((dish) =>
        dish.variants.map((variant) => ({
          variant_id: variant.id,
          name: dish.variants.length === 1 ? dish.name : `${dish.name} · ${variant.name}`,
          price_cents: variant.price_cents,
          vat_rate_bp: variant.vat_rate_bp,
        })),
      );
  };
}

export interface SupplierMessage {
  channel: 'email' | 'whatsapp';
  to: string;
  subject: string;
  text: string;
}

/** Sends a message to a supplier through bp-notify and waits for the provider. */
export function createMessageSender(api: InternalApi) {
  return async (message: SupplierMessage): Promise<void> => {
    await orRefuse('send_failed', async () =>
      okJson(await api('messages.send', '/internal/messages', { body: message })),
    );
  };
}
