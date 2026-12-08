-- Cancellation of approved leave goes through an approver.
ALTER TABLE "leave_application" ADD COLUMN IF NOT EXISTS "cancel_request_status" text;
ALTER TABLE "leave_application" ADD COLUMN IF NOT EXISTS "cancel_requested_at" timestamp;
ALTER TABLE "leave_application" ADD COLUMN IF NOT EXISTS "cancel_reviewed_by" text REFERENCES "user"("id");
ALTER TABLE "leave_application" ADD COLUMN IF NOT EXISTS "cancel_reviewed_at" timestamp;
ALTER TABLE "leave_application" ADD COLUMN IF NOT EXISTS "cancel_review_comment" text;
