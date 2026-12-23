export interface RecipeLine {
  variant_id: string;
  stock_item_id: string;
  quantity_milli: number;
}

export interface PackPrice {
  price_cents: number;
  pack_quantity_milli: number;
}

/** The cost in cents of each dish that has a recipe. Null when an ingredient has no price. */
export function dishCosts(recipes: RecipeLine[], prices: Map<string, PackPrice>): Map<string, number | null> {
  const costs = new Map<string, number | null>();
  for (const { variant_id, stock_item_id, quantity_milli } of recipes) {
    const price = prices.get(stock_item_id);
    const before = costs.get(variant_id) ?? 0;
    const known = price !== undefined && costs.get(variant_id) !== null;
    costs.set(variant_id, known ? before + (quantity_milli * price.price_cents) / price.pack_quantity_milli : null);
  }
  for (const [variantId, cost] of costs) costs.set(variantId, cost === null ? null : Math.round(cost));
  return costs;
}
