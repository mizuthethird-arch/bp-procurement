import { describe, expect, it } from 'vitest';
import { dishCosts } from '../../src/domain/dish-cost.js';
import { matchesType } from '../../src/domain/invoice-file.js';
import { orderText, quantityText } from '../../src/domain/order-text.js';

describe('dishCosts', () => {
  const prices = new Map([
    ['pulpo', { price_cents: 1200, pack_quantity_milli: 1_000_000 }],
    ['pan', { price_cents: 50, pack_quantity_milli: 3000 }],
    ['agua', { price_cents: 0, pack_quantity_milli: 1000 }],
  ]);
  const line = (variant_id: string, stock_item_id: string, quantity_milli: number) => ({
    variant_id,
    stock_item_id,
    quantity_milli,
  });

  it('adds the lines and rounds once at the end', () => {
    const recipes = [line('racion', 'pulpo', 250_000), line('racion', 'pan', 1000), line('racion', 'pan', 1000)];
    expect(dishCosts(recipes, prices).get('racion')).toBe(333);
  });

  it('is null when any ingredient has no price, wherever it is in the recipe', () => {
    expect(dishCosts([line('a', 'nada', 1), line('a', 'pan', 1)], prices).get('a')).toBeNull();
    expect(dishCosts([line('a', 'pan', 1), line('a', 'nada', 1)], prices).get('a')).toBeNull();
  });

  it('is zero when the ingredient is free, and has no entry without a recipe', () => {
    const costs = dishCosts([line('a', 'agua', 1000)], prices);
    expect(costs.get('a')).toBe(0);
    expect(costs.has('b')).toBe(false);
  });
});

describe('order text', () => {
  it.each([
    [1_500_000, 'g', '1,5 kg'],
    [999_000, 'g', '999 g'],
    [2_000_000, 'ml', '2 l'],
    [250_000, 'ml', '250 ml'],
    [6000, 'unit', '6 ud.'],
  ] as const)('writes %d %s as %s', (quantity, unit, text) => {
    expect(quantityText(quantity, unit)).toBe(text);
  });

  it('lists what is ordered, without prices', () => {
    const lines = [{ name: 'Pulpo', quantity_milli: 5_000_000, unit: 'g' as const }];
    expect(orderText({ number: 12, lines })).toBe('Pedido n.º 12 de Bar Praza\n\n- Pulpo: 5 kg\n\nGracias.');
  });
});

describe('matchesType', () => {
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]);
  it.each([
    ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0])],
    ['image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    ['image/webp', webp],
    ['application/pdf', Buffer.from('%PDF-1.7')],
  ] as const)('knows a file of %s and refuses others', (type, bytes) => {
    expect(matchesType(type, bytes)).toBe(true);
    expect(matchesType(type, Buffer.from('<html>'))).toBe(false);
  });

  it('refuses a RIFF file that is not WebP', () => {
    expect(matchesType('image/webp', Buffer.from('RIFF0000WAVE'))).toBe(false);
  });
});
