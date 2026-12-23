CREATE TABLE supplier_prices (
  venue_id            CHAR(36)     NOT NULL,
  stock_item_id       CHAR(36)     NOT NULL,
  supplier_id         CHAR(36)     NULL,
  price_cents         INT UNSIGNED NOT NULL,
  pack_quantity_milli INT UNSIGNED NOT NULL,
  updated_at          DATETIME(3)  NOT NULL,
  PRIMARY KEY (venue_id, stock_item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE cost_snapshots (
  venue_id    CHAR(36)     NOT NULL,
  variant_id  VARCHAR(36)  NOT NULL,
  name        VARCHAR(140) NOT NULL,
  price_cents INT UNSIGNED NOT NULL,
  vat_rate_bp INT UNSIGNED NOT NULL,
  cost_cents  INT UNSIGNED NULL,
  on_menu     BOOLEAN      NOT NULL,
  updated_at  DATETIME(3)  NOT NULL,
  PRIMARY KEY (venue_id, variant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
