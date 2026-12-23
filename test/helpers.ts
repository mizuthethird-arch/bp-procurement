import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createAuth, createLogger, type Broker, type DbPool } from '@barpraza/service-kit';
import { BAR_PRAZA_VENUE_ID } from '@barpraza/testing';
import type { Express } from 'express';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { buildApp } from '../src/app.js';
import { createCostsService, type CostsDeps } from '../src/application/costs.service.js';
import { createPurchaseOrdersService, type PurchaseOrdersDeps } from '../src/application/purchase-orders.service.js';
import {
  createSupplierInvoicesService,
  type SupplierInvoicesDeps,
} from '../src/application/supplier-invoices.service.js';
import { cleanPhoto } from '../src/adapters/sharp-photo.js';
import type { StockItem } from '../src/infrastructure/platform-clients.js';
import type { FileStorage } from '../src/ports/invoice-files.js';

export const VENUE_ID = BAR_PRAZA_VENUE_ID;
export const ORIGIN = 'https://bp.localhost';
export const CSRF = 'csrf-token';
export const STAFF_ID = '22222222-2222-4222-8222-222222222222';
const ISSUER = 'https://identity.test';

export const broker = {
  channel: () => Promise.resolve({ close: () => Promise.resolve() }),
} as unknown as Broker;

/** A local JWKS server that signs staff, customer and service tokens shaped like the ones identity issues. */
export async function startIdentity() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ keys: [jwk] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const sign = (audience: string, sub: string, claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'ES256', kid: 'k1' })
      .setIssuer(ISSUER)
      .setAudience(audience)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(privateKey);
  return {
    auth: createAuth({
      jwksUrl: url,
      issuer: ISSUER,
      staffCookie: '__Host-bp_s_at',
      denylist: { has: () => Promise.resolve(false) },
    }),
    signStaff: (permissions: string[], extra: Record<string, unknown> = {}) =>
      sign('staff', STAFF_ID, { venue_id: VENUE_ID, role: 'staff', permissions, ...extra }),
    signCustomer: (sub: string) => sign('customer', sub, {}),
    signService: (scope: string) => sign('service', 'scheduler', { scope }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type Identity = Awaited<ReturnType<typeof startIdentity>>;

export const SUPPLIER = {
  id: 'aaaaaaaa-0000-4000-8000-000000000001',
  name: 'Pescados Dev',
  email: 'pedidos@proveedor.test',
  phone: '+34 600 000 001',
};
export const PULPO: StockItem = {
  id: 'bbbbbbbb-0000-4000-8000-000000000001',
  name: 'Pulpo fresco',
  unit: 'g',
  supplier: SUPPLIER,
};
export const PAN: StockItem = {
  id: 'bbbbbbbb-0000-4000-8000-000000000002',
  name: 'Pan',
  unit: 'unit',
  supplier: SUPPLIER,
};
export const SAL: StockItem = { id: 'bbbbbbbb-0000-4000-8000-000000000003', name: 'Sal', unit: 'g', supplier: null };

const notUsed = () => Promise.reject(new Error('not used in this test'));

export const inventory = {
  stockItems: () => Promise.resolve([PULPO, PAN, SAL]),
  recipes: () => Promise.resolve([]),
};

/** A bucket in memory. The signed URL names the file. */
export function createMemoryStorage(): FileStorage & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    signUpload: (key, _type, _bytes, seconds) =>
      Promise.resolve(`https://media.test/${key}?expires=${String(seconds)}`),
    signDownload: (key, seconds) => Promise.resolve(`https://media.test/${key}?expires=${String(seconds)}`),
    read: (key) => Promise.resolve(files.get(key) ?? null),
    write(key, bytes) {
      files.set(key, bytes);
      return Promise.resolve();
    },
    remove(keys) {
      for (const key of keys) files.delete(key);
      return Promise.resolve();
    },
  };
}

export type Fakes = Partial<Omit<CostsDeps & PurchaseOrdersDeps & SupplierInvoicesDeps, 'pool'>> & {
  isEnabled?: (key: string) => Promise<boolean>;
};

/** The app under test, wired like main.ts, with fakes for the providers and the other services. */
export function testApp(auth: Identity['auth'], pool: DbPool, fakes: Fakes = {}): Express {
  const logger = createLogger('silent');
  const shared = { pool, logger, inventory, now: () => new Date() };
  const costs = createCostsService({ ...shared, venueId: VENUE_ID, readMenu: () => Promise.resolve([]), ...fakes });
  return buildApp({
    serviceName: 'bp-procurement',
    pool,
    logger,
    broker,
    auth,
    staffCookie: '__Host-bp_s_at',
    csrf: { allowedOrigins: [ORIGIN], cookieName: '__Host-bp_csrf' },
    isEnabled: fakes.isEnabled ?? (() => Promise.resolve(true)),
    costs,
    orders: createPurchaseOrdersService({ ...shared, sendMessage: notUsed, ...fakes }),
    invoices: createSupplierInvoicesService({
      ...shared,
      cleanPhoto,
      storage: createMemoryStorage(),
      ocr: { read: notUsed },
      onPricesSaved: costs.refreshAfterSaving,
      ...fakes,
    }),
  });
}

/** The headers of a signed in staff member that sends a change from the panel. */
export async function staffHeaders(identity: Identity, permissions: string[], extra: Record<string, unknown> = {}) {
  const token = await identity.signStaff(permissions, { stf: STAFF_ID, name: 'Uxía Test', ...extra });
  return {
    Cookie: `__Host-bp_s_at=${token}; __Host-bp_csrf=${CSRF}`,
    'X-CSRF-Token': CSRF,
    Origin: ORIGIN,
  };
}
