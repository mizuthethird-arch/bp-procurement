import {
  createAuth,
  createBroker,
  createLogger,
  createPool,
  createRelay,
  createSessionDenylist,
  listenForShutdown,
} from '@barpraza/service-kit';
import { Redis } from 'ioredis';
import { createOcr } from './adapters/ocr-http.js';
import { createS3Storage } from './adapters/s3.js';
import { cleanPhoto } from './adapters/sharp-photo.js';
import { buildApp } from './app.js';
import { createCostsService } from './application/costs.service.js';
import { createPurchaseOrdersService } from './application/purchase-orders.service.js';
import { createSupplierInvoicesService } from './application/supplier-invoices.service.js';
import { loadProcurementConfig } from './config.js';
import { startMenuChangesConsumer } from './consumers/menu-changes.js';
import { createFlags } from './infrastructure/flags.js';
import { createInternalApi } from './infrastructure/internal-api.js';
import { createInventoryClient, createMenuReader, createMessageSender } from './infrastructure/platform-clients.js';

const config = loadProcurementConfig();
const logger = createLogger(config.LOG_LEVEL);
const pool = createPool(config);
const broker = createBroker(config.RABBITMQ_URL);
const valkey = new Redis(config.VALKEY_URL, { maxRetriesPerRequest: 1 });
valkey.on('error', (error) => logger.error({ err: error }, 'valkey failed'));
const auth = createAuth({
  jwksUrl: config.JWKS_URL,
  issuer: config.JWT_ISSUER,
  staffCookie: config.STAFF_COOKIE,
  denylist: createSessionDenylist(valkey),
  identityUrl: config.IDENTITY_URL,
  clientId: 'procurement',
  clientSecret: config.SERVICE_CLIENT_SECRET,
});
const relay = createRelay({ pool, broker, onError: (error) => logger.error({ err: error }, 'outbox relay failed') });
relay.start();

const apiOf = (baseUrl: string) => createInternalApi({ baseUrl, getServiceToken: auth.getServiceToken });
const now = () => new Date();
const isEnabled = createFlags(apiOf(config.OPS_URL));
const inventory = createInventoryClient(apiOf(config.INVENTORY_URL));
const costs = createCostsService({
  pool,
  logger,
  now,
  inventory,
  venueId: config.VENUE_ID,
  readMenu: createMenuReader(config.CATALOG_URL),
});

const consumer = await startMenuChangesConsumer({
  broker,
  db: config,
  costs,
  isEnabled,
  onError: (error) => logger.error({ err: error }, 'event consumer failed'),
});

const server = buildApp({
  serviceName: config.SERVICE_NAME,
  pool,
  logger,
  broker,
  auth,
  staffCookie: config.STAFF_COOKIE,
  csrf: { allowedOrigins: config.CSRF_ALLOWED_ORIGINS, cookieName: config.CSRF_COOKIE },
  isEnabled,
  costs,
  orders: createPurchaseOrdersService({
    pool,
    now,
    inventory,
    sendMessage: createMessageSender(apiOf(config.NOTIFY_URL)),
  }),
  invoices: createSupplierInvoicesService({
    pool,
    logger,
    now,
    inventory,
    cleanPhoto,
    storage: createS3Storage({
      endpoint: config.S3_ENDPOINT,
      publicEndpoint: config.S3_PUBLIC_ENDPOINT,
      bucket: config.S3_BUCKET,
      accessKeyId: config.S3_ACCESS_KEY,
      secretAccessKey: config.S3_SECRET_KEY,
    }),
    ocr: createOcr(config.OCR_URL),
    onPricesSaved: costs.refreshAfterSaving,
  }),
}).listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'listening');
});
listenForShutdown({
  server,
  pool,
  logger,
  consumers: [consumer, relay, { stop: () => broker.close() }, { stop: async () => valkey.disconnect() }],
});
