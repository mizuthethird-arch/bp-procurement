import { consume, createPool, type Broker, type Consumer, type DbSettings } from '@barpraza/service-kit';
import type { CostsService } from '../application/costs.service.js';
import type { IsEnabled } from '../infrastructure/flags.js';

export interface MenuChangesDeps {
  broker: Broker;
  db: DbSettings;
  costs: Pick<CostsService, 'refresh'>;
  isEnabled: IsEnabled;
  retryDelaysMs?: number[];
  onError?: (error: unknown) => void;
}

/**
 * Recalculates the costs when a recipe or a dish changes. A message holds its connection while the costs use
 * another one, so the messages have a pool of their own and a burst of them cannot take every connection.
 */
export async function startMenuChangesConsumer({
  costs,
  isEnabled,
  db,
  ...settings
}: MenuChangesDeps): Promise<Consumer> {
  const pool = createPool({ ...db, DB_CONNECTION_LIMIT: 1 });
  const consumer = await consume({
    ...settings,
    pool,
    queue: 'procurement.events',
    bindings: ['recipe.updated', 'product.updated'],
    handler: async () => {
      if (await isEnabled('procurement.margins')) await costs.refresh();
    },
  });
  return {
    async stop() {
      await consumer.stop();
      await pool.end();
    },
  };
}
