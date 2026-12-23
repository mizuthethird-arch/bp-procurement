ALTER TABLE purchase_orders ADD COLUMN delivery_date CHAR(10) NULL;

ALTER TABLE supplier_invoices
  MODIFY COLUMN status ENUM('draft', 'confirmed', 'rejected') NOT NULL DEFAULT 'draft',
  ADD COLUMN file_name VARCHAR(120) NULL,
  ADD COLUMN confidence JSON NULL,
  ADD COLUMN purchase_order_id CHAR(36) NULL,
  ADD CONSTRAINT fk_supplier_invoices_order FOREIGN KEY (purchase_order_id) REFERENCES purchase_orders (id);

ALTER TABLE supplier_invoice_lines ADD COLUMN confidence TINYINT UNSIGNED NULL;
