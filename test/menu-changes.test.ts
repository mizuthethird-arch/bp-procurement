import { randomUUID } from 'node:crypto';
import { createBroker, createPool, withTransaction, type Broker, type Consumer } from '@barpraza/service-kit';
import { startRabbit, type RabbitHandle } from '@barpraza/testing';
import type { RowDataPacket } from 'mysql2';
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

const startConsumer = () =>
  startMenuChangesConsumer({
    broker,
    db: db.settings,
    costs: { refresh },
    isEnabled: () => Promise.resolve(enabled),
    retryDelaysMs: [50],
  });

beforeAll(async () => {
  db = await startDatabase();
  rabbit = await startRabbit();
  broker = createBroker(rabbit.url, { declareExchanges: true });
  consumer = await startConsumer();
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

async function publish(type: string, producer: string, data: object): Promise<string> {
  const event = { id: randomUUID(), type, producer, occurred_at: new Date().toISOString(), venue_id: VENUE_ID, data };
  const channel = await broker.confirmChannel();
  channel.publish('bp.events', type, Buffer.from(JSON.stringify(event)), { messageId: event.id });
  await channel.waitForConfirms();
  await channel.close();
  return event.id;
}
const recipeChanged = () => publish('recipe.updated', 'inventory', { product_id: 'p1' });
const dishChanged = () => publish('product.updated', 'catalog', { product_id: 'p1', fields: ['price_cents'] });

async function waitForInbox(ids: string[], timeout: number): Promise<void> {
  await vi.waitFor(async () => {
    const [rows] = await db.pool.query('SELECT message_id FROM inbox WHERE message_id IN (?)', [ids]);
    expect(rows).toHaveLength(ids.length);
  }, timeout);
}

async function openConnections(): Promise<number> {
  const [rows] = await db.pool.query<RowDataPacket[]>(
    'SELECT COUNT(*) AS total FROM information_schema.processlist WHERE db = DATABASE()',
  );
  return Number(rows[0]?.['total']);
}

describe('menu changes', () => {
  it('recalculates the costs when a recipe or a dish changes', async () => {
    await recipeChanged();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1), 10_000);
    await dishChanged();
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

  it('closes its own connection when it stops', async () => {
    await waitForInbox([await recipeChanged()], 10_000);
    const before = await openConnections();
    await consumer.stop();
    try {
      await vi.waitFor(async () => expect(await openConnections()).toBe(before - 1), 10_000);
    } finally {
      consumer = await startConsumer();
    }
  });

  it('handles a burst of changes one at a time and leaves the service pool free', async () => {
    const servicePool = createPool(db.settings);
    let running = 0;
    let mostAtOnce = 0;
    refresh.mockImplementation(async () => {
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      await withTransaction(servicePool, (tx) => tx.query('SELECT 1'));
      running -= 1;
      return { dishes: 0, changed: 0 };
    });
    try {
      const ids = await Promise.all(Array.from({ length: 20 }, dishChanged));
      await waitForInbox(ids, 30_000);
      expect(mostAtOnce).toBe(1);
      const [rows] = await servicePool.query('SELECT 1 AS answer');
      expect(rows).toEqual([{ answer: 1 }]);
    } finally {
      await servicePool.end();
    }
  });
});
