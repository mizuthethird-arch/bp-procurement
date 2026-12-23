CREATE TABLE supplier_invoices (
  id              CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id        CHAR(36)     NOT NULL,
  status          ENUM('draft', 'confirmed') NOT NULL DEFAULT 'draft',
  ocr             ENUM('pending', 'done', 'failed') NOT NULL DEFAULT 'pending',
  content_type    VARCHAR(20)  NOT NULL,
  supplier_name   VARCHAR(120) NULL,
  invoice_number  VARCHAR(60)  NULL,
  issue_date      CHAR(10)     NULL,
  total_cents     INT UNSIGNED NULL,
  created_by_name VARCHAR(120) NOT NULL,
  created_at      DATETIME(3)  NOT NULL,
  confirmed_at    DATETIME(3)  NULL,
  KEY idx_supplier_invoices_created (venue_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE supplier_invoice_lines (
  id                  CHAR(36)          NOT NULL PRIMARY KEY,
  invoice_id          CHAR(36)          NOT NULL,
  position            SMALLINT UNSIGNED NOT NULL,
  description         VARCHAR(200)      NOT NULL,
  stock_item_id       CHAR(36)          NULL,
  quantity_milli      INT UNSIGNED      NOT NULL,
  unit_price_cents    INT UNSIGNED      NOT NULL,
  pack_quantity_milli INT UNSIGNED      NULL,
  KEY idx_supplier_invoice_lines_invoice (invoice_id, position),
  CONSTRAINT fk_supplier_invoice_lines_invoice FOREIGN KEY (invoice_id) REFERENCES supplier_invoices (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
