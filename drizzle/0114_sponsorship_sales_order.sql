-- A sponsorship can be for a sales order (and one product on it): its cost then counts in that order's profit (PR and supplier PO).
ALTER TABLE "sponsorship" ADD COLUMN IF NOT EXISTS "sales_order_id" text REFERENCES "sales_order"("id") ON DELETE SET NULL;
ALTER TABLE "sponsorship" ADD COLUMN IF NOT EXISTS "product_code" text;
CREATE INDEX IF NOT EXISTS "sponsorship_sales_order_idx" ON "sponsorship" ("sales_order_id");
