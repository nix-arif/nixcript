-- Entries are private to their owner until they ask to share them with everyone and an approver agrees.
-- Existing entries were visible to everyone, so they stay public.
ALTER TABLE "calendar_event" ADD COLUMN IF NOT EXISTS "visibility" text DEFAULT 'public' NOT NULL;
ALTER TABLE "calendar_event" ADD COLUMN IF NOT EXISTS "review_note" text;
ALTER TABLE "calendar_event" ADD COLUMN IF NOT EXISTS "reviewed_by" text REFERENCES "user"("id") ON DELETE SET NULL;
ALTER TABLE "calendar_event" ADD COLUMN IF NOT EXISTS "reviewed_at" timestamp;
