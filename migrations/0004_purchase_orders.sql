CREATE TABLE purchase_order_counters (
  venue_id    CHAR(36)     NOT NULL PRIMARY KEY,
  last_number INT UNSIGNED NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE purchase_orders (
  id              CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id        CHAR(36)     NOT NULL,
  number          INT UNSIGNED NOT NULL,
  status          ENUM('draft', 'sent', 'partially_received', 'received') NOT NULL DEFAULT 'draft',
  supplier_id     CHAR(36)     NOT NULL,
  supplier_name   VARCHAR(80)  NOT NULL,
  supplier_email  VARCHAR(254) NULL,
  supplier_phone  VARCHAR(20)  NULL,
  sent_channel    ENUM('email', 'whatsapp', 'manual') NULL,
  sent_at         DATETIME(3)  NULL,
  created_by_name VARCHAR(120) NOT NULL,
  created_at      DATETIME(3)  NOT NULL,
  UNIQUE KEY uq_purchase_orders_number (venue_id, number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE purchase_order_lines (
  id                   CHAR(36)          NOT NULL PRIMARY KEY,
  po_id                CHAR(36)          NOT NULL,
  position             SMALLINT UNSIGNED NOT NULL,
  stock_item_id        CHAR(36)          NOT NULL,
  name                 VARCHAR(120)      NOT NULL,
  unit                 ENUM('g', 'ml', 'unit') NOT NULL,
  quantity_milli       INT UNSIGNED      NOT NULL,
  received_milli       BIGINT UNSIGNED   NOT NULL DEFAULT 0,
  price_cents          INT UNSIGNED      NULL,
  received_price_cents INT UNSIGNED      NULL,
  pack_quantity_milli  INT UNSIGNED      NULL,
  UNIQUE KEY uq_purchase_order_lines_item (po_id, stock_item_id),
  CONSTRAINT fk_purchase_order_lines_order FOREIGN KEY (po_id) REFERENCES purchase_orders (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
