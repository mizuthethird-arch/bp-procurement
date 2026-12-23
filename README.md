# bp-procurement

What the bar buys: supplier prices, the cost of each dish, purchase orders and supplier invoices.

## Prices and costs

- `GET /api/v1/supplier-prices` and `PUT /api/v1/supplier-prices/{stockItemId}` keep the price of one pack of each stock item, without VAT.
- The cost of a dish is the sum of its recipe lines. It is null without a recipe or when an ingredient has no price, so no dish shows a false margin.
- Costs are recalculated after a price change, on `recipe.updated` and `product.updated`, and every night with `POST /internal/jobs/cost-refresh`. Each change publishes `cost.snapshot_updated`, which bp-reports turns into margins.

## Purchase orders

- `POST /api/v1/purchase-orders` drafts an order for one supplier from the shopping list.
- `POST /api/v1/purchase-orders/{id}/send` sends it by email or WhatsApp through bp-notify, or marks it as sent by hand. When sending fails, `message_text` is copied and sent by hand.
- `POST /api/v1/purchase-orders/{id}/receive` receives all or part and publishes `goods.received`, which raises the stock in bp-inventory. More units than ordered and another price are flagged for the owner.

## Supplier invoices

- `POST /api/v1/supplier-invoices` answers a signed upload URL for a photo or a PDF of up to 8 MB.
- `POST /api/v1/supplier-invoices/{id}/read` checks the file, drops the metadata of a photo and reads it with the OCR provider. When the provider fails the lines are typed by hand.
- `POST /api/v1/supplier-invoices/{id}/confirm` saves the checked lines and updates the supplier prices. It never moves stock: goods come in with the purchase order.

The OCR provider is a mock in Part 1 (`PROVIDER_OCR=mock`, WireMock in bp-platform).

## Run the checks

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm format:check && pnpm test:ci
```

The contract is `openapi/procurement.yaml` in `@barpraza/contracts`.
