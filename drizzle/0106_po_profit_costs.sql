-- Profit on a supplier PO: its miscellaneous expenses (freight, duty …, in MYR) and the exchange rate its
-- foreign-currency prices are converted at ({"USD":"4.70"}: 1 USD = RM 4.70).
-- Run BEFORE the release that uses it: that code reads and writes these columns; older code ignores them.
-- Only adds nullable columns; safe to run again.
ALTER TABLE "purchase_order" ADD COLUMN IF NOT EXISTS "misc_expenses" json;
ALTER TABLE "purchase_order" ADD COLUMN IF NOT EXISTS "exchange_rates" json;
