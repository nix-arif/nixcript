-- The latest day of a month someone can start and still have that month count towards their
-- joining year's leave. 1 = only a month worked from the 1st (the behaviour until now).
ALTER TABLE "leave_type" ADD COLUMN IF NOT EXISTS "join_month_cutoff_day" integer NOT NULL DEFAULT 1;
