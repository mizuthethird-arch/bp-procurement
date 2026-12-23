import { createService, pingBroker, pingDb, type Broker } from '@barpraza/service-kit';
import type { Express } from 'express';
import type { Logger } from 'pino';
import { registerRoutes, type RouteDeps } from './http/routes.js';

export interface AppDeps extends RouteDeps {
  serviceName: string;
  logger: Logger;
  broker: Broker;
}

/** Builds bp-procurement: the health routes of service-kit (/readyz checks MySQL and RabbitMQ) and its own routes. */
export function buildApp(deps: AppDeps): Express {
  return createService({
    serviceName: deps.serviceName,
    logger: deps.logger,
    ping: () => pingDb(deps.pool),
    pingBroker: () => pingBroker(deps.broker),
    routes: (app) => {
      registerRoutes(app, deps);
    },
  });
}
