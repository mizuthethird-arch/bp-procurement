import { expectMatchesOpenApi } from '@barpraza/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Refusal } from '../src/domain/refusal.js';
import { published, startDatabase, type Database } from './database.js';
import { inventory, PULPO, SAL, startIdentity, staffHeaders, testApp, type Fakes, type Identity } from './helpers.js';

const RACION = { variant_id: 'v1', name: 'Pulpo · Ración', price_cents: 1800, vat_rate_bp: 1000 };
const CANA = { variant_id: 'v2', name: 'Caña', price_cents: 250, vat_rate_bp: 1000 };
const KILO = { price_cents: 1200, pack_quantity_milli: 1_000_000 };

let db: Database;
let identity: Identity;

beforeAll(async () => {
  db = await startDatabase();
  identity = await startIdentity();
});
afterAll(async () => {
  await identity.close();
  await db.stop();
});
beforeEach(async () => {
  for (const table of ['supplier_prices', 'cost_snapshots', 'outbox']) await db.pool.query(`DELETE FROM ${table}`);
});

const recipes = () => Promise.resolve([{ variant_id: 'v1', stock_item_id: PULPO.id, quantity_milli: 250_000 }]);
const app = (fakes: Fakes = {}) =>
  testApp(identity.auth, db.pool, {
    inventory: { ...inventory, recipes },
    readMenu: () => Promise.resolve([RACION, CANA]),
    ...fakes,
  });
const headers = () => staffHeaders(identity, ['procurement.manage']);
const putPrice = async (id: string, body: object = KILO, fakes?: Fakes) =>
  request(app(fakes))
    .put(`/api/v1/supplier-prices/${id}`)
    .set(await headers())
    .send(body);
const runJob = async (fakes?: Fakes) =>
  request(app(fakes))
    .post('/internal/jobs/cost-refresh')
    .set('Authorization', `Bearer ${await identity.signService('jobs.run')}`);

const events = () => published(db.pool, 'cost.snapshot_updated');

describe('supplier prices', () => {
  it('saves a price, recalculates the dish that uses it and leaves the one without a recipe without a cost', async () => {
    const answer = await putPrice(PULPO.id);
    expect(answer.status).toBe(200);
    expectMatchesOpenApi(answer, 'procurement', 'putSupplierPricesByStockItemId');
    expect(answer.body).toMatchObject({ name: 'Pulpo fresco', supplier_name: 'Pescados Dev', ...KILO });
    expect(await events()).toEqual(
      expect.arrayContaining([
        { ...RACION, cost_cents: 300, on_menu: true },
        { ...CANA, cost_cents: null, on_menu: true },
      ]),
    );
  });

  it('publishes only the dish whose cost changes with a new price', async () => {
    await putPrice(PULPO.id);
    await db.pool.query('DELETE FROM outbox');
    await putPrice(PULPO.id, { ...KILO, price_cents: 1600 });
    expect(await events()).toEqual([{ ...RACION, cost_cents: 400, on_menu: true }]);
  });

  it('lists every stock item, with or without a price', async () => {
    await putPrice(PULPO.id);
    const answer = await request(app())
      .get('/api/v1/supplier-prices')
      .set(await headers());
    expectMatchesOpenApi(answer, 'procurement', 'getSupplierPrices');
    expect(answer.body.items).toHaveLength(3);
    expect(answer.body.items[2]).toEqual({
      stock_item_id: SAL.id,
      name: 'Sal',
      unit: 'g',
      supplier_id: null,
      supplier_name: null,
      price_cents: null,
      pack_quantity_milli: null,
      updated_at: null,
    });
  });

  it('saves the price of an item without a supplier', async () => {
    expect((await putPrice(SAL.id)).body).toMatchObject({ supplier_id: null, price_cents: 1200 });
  });

  it('keeps the price when the costs cannot be recalculated, and the job does it later', async () => {
    const down = () => Promise.reject(new Refusal(502, 'catalog_unavailable', 'down'));
    expect((await putPrice(PULPO.id, KILO, { readMenu: down })).status).toBe(200);
    expect(await events()).toEqual([]);
    expect((await runJob()).body).toEqual({ job: 'cost-refresh', dishes: 2, changed: 2 });
  });

  it('refuses an unknown item, a wrong body, a missing token and a flag that is off', async () => {
    expect((await putPrice('nope')).status).toBe(404);
    for (const body of [{}, { ...KILO, price_cents: -1 }, { ...KILO, pack_quantity_milli: 0 }, { ...KILO, x: 1 }]) {
      expect((await putPrice(PULPO.id, body)).status).toBe(422);
    }
    const { Cookie } = await headers();
    expect((await request(app()).put(`/api/v1/supplier-prices/${PULPO.id}`).set({ Cookie }).send(KILO)).status).toBe(
      403,
    );
    const off = await putPrice(PULPO.id, KILO, { isEnabled: () => Promise.resolve(false) });
    expect([off.status, off.body.error.code]).toEqual([409, 'feature_disabled']);
  });
});

describe('cost refresh job', () => {
  it('changes nothing the second time', async () => {
    await runJob();
    expect((await runJob()).body).toEqual({ job: 'cost-refresh', dishes: 2, changed: 0 });
  });

  it('publishes a new price, a new name, a new VAT and a dish that leaves the menu once', async () => {
    await runJob();
    await db.pool.query('DELETE FROM outbox');
    for (const change of [{ price_cents: 2000 }, { name: 'Pulpo' }, { vat_rate_bp: 400 }]) {
      expect((await runJob({ readMenu: () => Promise.resolve([{ ...RACION, ...change }, CANA]) })).body.changed).toBe(
        1,
      );
    }
    const onlyCana = { readMenu: () => Promise.resolve([CANA]) };
    expect((await runJob(onlyCana)).body).toMatchObject({ dishes: 1, changed: 1 });
    expect((await runJob(onlyCana)).body).toMatchObject({ changed: 0 });
    expect((await events()).at(-1)).toMatchObject({ variant_id: 'v1', on_menu: false });
  });

  it('runs one at a time, so two at once publish each dish once', async () => {
    const sameApp = app();
    const authorization = `Bearer ${await identity.signService('jobs.run')}`;
    const run = () => request(sameApp).post('/internal/jobs/cost-refresh').set('Authorization', authorization);
    const answers = await Promise.all([run(), run()]);
    expect(answers.map((answer) => answer.body.changed).sort()).toEqual([0, 2]);
  });

  it('answers 502 when another service is down and 500 on an unexpected error', async () => {
    const down = await runJob({ readMenu: () => Promise.reject(new Refusal(502, 'catalog_unavailable', 'down')) });
    expect([down.status, down.body.error.code]).toEqual([502, 'catalog_unavailable']);
    expect((await runJob({ readMenu: () => Promise.reject(new Error('bug')) })).status).toBe(500);
  });

  it('refuses a browser', async () => {
    const answer = await request(app()).post('/internal/jobs/cost-refresh').set('Cookie', 'a=1');
    expect(answer.status).toBe(403);
  });
});
