-- Performance review: HR decides per review period whether its reviewers can see each other's scores and
-- comments about the employee. Off (the default, existing periods too): each reviewer sees only their own.
-- Run BEFORE the release that uses it: that code reads and writes this column; older code ignores it.
-- Only adds a column with a default; safe to run again.
ALTER TABLE "review_period" ADD COLUMN IF NOT EXISTS "reviewers_see_each_other" boolean NOT NULL DEFAULT false;
