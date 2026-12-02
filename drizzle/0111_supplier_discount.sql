-- A supplier's discount, on a purchase requisition and on a supplier PO: a percentage on each line, and an overall
-- percentage on the total. The line's unit cost / price stays the supplier's list price; the discounts are applied on
-- top of it (lib/procurement/supplier-discount.ts). 0 on everything that exists.
ALTER TABLE "purchase_requisition_item" ADD COLUMN IF NOT EXISTS "discount_pct" text DEFAULT '0';
ALTER TABLE "purchase_requisition" ADD COLUMN IF NOT EXISTS "discount_pct" text DEFAULT '0';
ALTER TABLE "purchase_order_item" ADD COLUMN IF NOT EXISTS "discount_pct" text DEFAULT '0';
ALTER TABLE "purchase_order" ADD COLUMN IF NOT EXISTS "discount_pct" text DEFAULT '0';
