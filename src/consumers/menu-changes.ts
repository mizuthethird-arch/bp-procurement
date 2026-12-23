import { consume, type Broker, type Consumer, type DbPool } from '@barpraza/service-kit';
import type { CostsService } from '../application/costs.service.js';
import type { IsEnabled } from '../infrastructure/flags.js';

export interface MenuChangesDeps {
  broker: Broker;
  pool: DbPool;
  costs: Pick<CostsService, 'refresh'>;
  isEnabled: IsEnabled;
  retryDelaysMs?: number[];
  onError?: (error: unknown) => void;
}

/** Recalculates the costs when a recipe or a dish changes. */
export function startMenuChangesConsumer({ costs, isEnabled, ...settings }: MenuChangesDeps): Promise<Consumer> {
  return consume({
    ...settings,
    queue: 'procurement.events',
    bindings: ['recipe.updated', 'product.updated'],
    handler: async () => {
      if (await isEnabled('procurement.margins')) await costs.refresh();
    },
  });
}
