-- Whether a leave type is scaled down by months worked in the year someone joins.
-- Employment Act 1955: only annual leave is pro rata; sick, hospitalisation, maternity
-- and the rest are not. Existing annual leave types keep scaling; everything else stops.
ALTER TABLE "leave_type" ADD COLUMN IF NOT EXISTS "prorate_for_new_joiners" boolean NOT NULL DEFAULT false;
UPDATE "leave_type" SET "prorate_for_new_joiners" = true WHERE "code" = 'AL';
