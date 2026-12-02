-- A supplier's discount can be a fixed amount as well as a percentage (0111): on a line, the amount off that line (in
-- the line's currency); on the whole document, the amount off its total (in its currency). A document uses one or the
-- other at each level. 0 on everything that exists.
ALTER TABLE "purchase_requisition_item" ADD COLUMN IF NOT EXISTS "discount_amt" text DEFAULT '0';
ALTER TABLE "purchase_requisition" ADD COLUMN IF NOT EXISTS "discount_amt" text DEFAULT '0';
ALTER TABLE "purchase_order_item" ADD COLUMN IF NOT EXISTS "discount_amt" text DEFAULT '0';
ALTER TABLE "purchase_order" ADD COLUMN IF NOT EXISTS "discount_amt" text DEFAULT '0';
