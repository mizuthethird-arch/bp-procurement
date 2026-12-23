import { describe, expect, it } from 'vitest';
import { createFlags } from '../../src/infrastructure/flags.js';
import { createInternalApi } from '../../src/infrastructure/internal-api.js';
import {
  createInventoryClient,
  createMenuReader,
  createMessageSender,
} from '../../src/infrastructure/platform-clients.js';
import { startHttpServer } from '../http-server.js';

const getServiceToken = (scope: string) => Promise.resolve(`token-${scope}`);
const apiOf = (baseUrl: string) => createInternalApi({ baseUrl, getServiceToken });
const NOBODY = 'http://127.0.0.1:9';

describe('inventory client', () => {
  it('reads recipes and stock items with its scope', async () => {
    const lines = [{ variant_id: 'v1', stock_item_id: 's1', quantity_milli: 5 }];
    const items = [{ id: 's1', name: 'Pulpo', unit: 'g', supplier: null }];
    const server = await startHttpServer(({ url }) => ({
      status: 200,
      body: url === '/internal/recipes' ? { lines } : { items },
    }));
    const inventory = createInventoryClient(apiOf(server.url));
    expect(await inventory.recipes()).toEqual(lines);
    expect(await inventory.stockItems()).toEqual(items);
    expect(server.seen[0]?.authorization).toBe('Bearer token-recipes.read');
    await server.close();
  });

  it('refuses with 502 when inventory is down', async () => {
    const down = createInventoryClient(apiOf(NOBODY));
    await expect(down.recipes()).rejects.toMatchObject({ status: 502, code: 'inventory_unavailable' });
    await expect(down.stockItems()).rejects.toMatchObject({ code: 'inventory_unavailable' });
  });
});

describe('menu reader', () => {
  it('names a dish of several sizes with its size, and uses 10% VAT when catalog says none', async () => {
    const variant = (id: string, name: string, vat?: number) => ({
      id,
      name,
      price_cents: 900,
      ...(vat === undefined ? {} : { vat_rate_bp: vat }),
    });
    const dishes = [
      { name: 'Pulpo', variants: [variant('v1', 'Media'), variant('v2', 'Ración')] },
      { name: 'Licor', variants: [variant('v3', 'Única', 2100)] },
    ];
    const server = await startHttpServer(() => ({
      status: 200,
      body: { categories: [{ items: dishes }], bundles: [] },
    }));
    expect(await createMenuReader(server.url)()).toEqual([
      { variant_id: 'v1', name: 'Pulpo · Media', price_cents: 900, vat_rate_bp: 1000 },
      { variant_id: 'v2', name: 'Pulpo · Ración', price_cents: 900, vat_rate_bp: 1000 },
      { variant_id: 'v3', name: 'Licor', price_cents: 900, vat_rate_bp: 2100 },
    ]);
    await server.close();
  });

  it('refuses with 502 when catalog is down', async () => {
    await expect(createMenuReader(NOBODY)()).rejects.toMatchObject({ status: 502, code: 'catalog_unavailable' });
  });
});

describe('message sender', () => {
  const message = { channel: 'email' as const, to: 'a@b.es', subject: 'Pedido', text: 'Hola' };

  it('sends the message and refuses with 502 when notify could not', async () => {
    let status = 200;
    const server = await startHttpServer(() => ({ status, body: { notification_id: 'n1' } }));
    const send = createMessageSender(apiOf(server.url));
    await send(message);
    expect(server.seen[0]).toMatchObject({ method: 'POST', authorization: 'Bearer token-messages.send' });
    expect(JSON.parse(String(server.seen[0]?.body))).toEqual(message);
    for (status of [422, 502]) await expect(send(message)).rejects.toMatchObject({ status: 502, code: 'send_failed' });
    await server.close();
  });
});

describe('createFlags', () => {
  it('is off until ops answers, keeps an answer 30 seconds and the last one when ops is down', async () => {
    let time = 0;
    let up = false;
    const server = await startHttpServer(() =>
      up
        ? {
            status: 200,
            body: {
              items: [
                { key: 'a', enabled: true },
                { key: 'b', enabled: false },
              ],
            },
          }
        : { status: 503 },
    );
    const isEnabled = createFlags(apiOf(server.url), () => time);
    expect(await isEnabled('a')).toBe(false);
    up = true;
    expect(await isEnabled('a')).toBe(true);
    expect(await isEnabled('b')).toBe(false);
    up = false;
    time = 30_000;
    expect(await isEnabled('a')).toBe(true);
    await server.close();
  });

  it('reads the clock of the system by default', async () => {
    const server = await startHttpServer(() => ({ status: 200, body: { items: [{ key: 'a', enabled: true }] } }));
    const isEnabled = createFlags(apiOf(server.url));
    expect([await isEnabled('a'), await isEnabled('a')]).toEqual([true, true]);
    expect(server.seen).toHaveLength(1);
    await server.close();
  });
});
