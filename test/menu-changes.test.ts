import { randomUUID } from 'node:crypto';
import { createBroker, type Broker, type Consumer } from '@barpraza/service-kit';
import { startRabbit, type RabbitHandle } from '@barpraza/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startMenuChangesConsumer } from '../src/consumers/menu-changes.js';
import { startDatabase, type Database } from './database.js';
import { VENUE_ID } from './helpers.js';

let db: Database;
let rabbit: RabbitHandle;
let broker: Broker;
let consumer: Consumer;
let enabled: boolean;
const refresh = vi.fn<() => Promise<{ dishes: number; changed: number }>>();

beforeAll(async () => {
  db = await startDatabase();
  rabbit = await startRabbit();
  broker = createBroker(rabbit.url, { declareExchanges: true });
  consumer = await startMenuChangesConsumer({
    broker,
    pool: db.pool,
    costs: { refresh },
    isEnabled: () => Promise.resolve(enabled),
    retryDelaysMs: [50],
  });
});
afterAll(async () => {
  await consumer.stop();
  await broker.close();
  await rabbit.stop();
  await db.stop();
});
beforeEach(() => {
  enabled = true;
  refresh.mockReset().mockResolvedValue({ dishes: 0, changed: 0 });
});

async function publish(type: string, producer: string, data: object): Promise<void> {
  const event = { id: randomUUID(), type, producer, occurred_at: new Date().toISOString(), venue_id: VENUE_ID, data };
  const channel = await broker.confirmChannel();
  channel.publish('bp.events', type, Buffer.from(JSON.stringify(event)), { messageId: event.id });
  await channel.waitForConfirms();
  await channel.close();
}
const recipeChanged = () => publish('recipe.updated', 'inventory', { product_id: 'p1' });

describe('menu changes', () => {
  it('recalculates the costs when a recipe or a dish changes', async () => {
    await recipeChanged();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), 10_000);
    await publish('product.updated', 'catalog', { product_id: 'p1', fields: ['price_cents'] });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2), 10_000);
  });

  it('tries again when another service is down', async () => {
    refresh.mockRejectedValueOnce(new Error('down'));
    await recipeChanged();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2), 10_000);
  });

  it('does nothing while the feature is off', async () => {
    enabled = false;
    await recipeChanged();
    await vi.waitFor(async () => {
      const [rows] = await db.pool.query('SELECT message_id FROM inbox');
      expect(rows).toHaveLength(4);
    }, 10_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
