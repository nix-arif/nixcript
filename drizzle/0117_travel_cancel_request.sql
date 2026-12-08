-- Cancellation of an approved travel form goes through an approver.
ALTER TABLE "travel_form" ADD COLUMN IF NOT EXISTS "cancel_request_status" text;
ALTER TABLE "travel_form" ADD COLUMN IF NOT EXISTS "cancel_requested_at" timestamp;
ALTER TABLE "travel_form" ADD COLUMN IF NOT EXISTS "cancel_reviewed_by" text REFERENCES "user"("id");
ALTER TABLE "travel_form" ADD COLUMN IF NOT EXISTS "cancel_reviewed_at" timestamp;
ALTER TABLE "travel_form" ADD COLUMN IF NOT EXISTS "cancel_review_comment" text;
