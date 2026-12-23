ALTER TABLE supplier_invoice_lines DROP COLUMN confidence;

DELETE supplier_invoice_lines FROM supplier_invoice_lines
  JOIN supplier_invoices ON supplier_invoices.id = supplier_invoice_lines.invoice_id
 WHERE supplier_invoices.status = 'rejected';
DELETE FROM supplier_invoices WHERE status = 'rejected';

ALTER TABLE supplier_invoices
  DROP FOREIGN KEY fk_supplier_invoices_order,
  DROP COLUMN purchase_order_id,
  DROP COLUMN confidence,
  DROP COLUMN file_name,
  MODIFY COLUMN status ENUM('draft', 'confirmed') NOT NULL DEFAULT 'draft';

ALTER TABLE purchase_orders DROP COLUMN delivery_date;
