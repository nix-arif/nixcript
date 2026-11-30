-- A supplier PO line made from a requisition keeps that line's number beside its own (PO 1, 2, 3 …; "PR #6").
-- Run BEFORE the release that uses it: that code reads and writes this column; older code ignores it.
-- Only adds a nullable column; safe to run again.
ALTER TABLE "purchase_order_item" ADD COLUMN IF NOT EXISTS "pr_row_no" integer;
