-- Company calendar: events that are not leave/travel/holidays, and a per-company switch for sharing
-- the calendar with the other companies under the same owner (no row = shared).
CREATE TABLE IF NOT EXISTS "calendar_setting" (
  "organization_id" text PRIMARY KEY NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "share_with_group" boolean NOT NULL DEFAULT true,
  "updated_by" text REFERENCES "user"("id"),
  "updated_at" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "calendar_event" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "user_id" text REFERENCES "user"("id") ON DELETE CASCADE,
  "kind" text NOT NULL DEFAULT 'other',
  "title" text NOT NULL,
  "start_date" text NOT NULL,
  "end_date" text NOT NULL,
  "start_time" text,
  "end_time" text,
  "location" text,
  "notes" text,
  "created_by" text REFERENCES "user"("id"),
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "calendar_event_org_date_idx" ON "calendar_event" ("organization_id", "start_date");
CREATE INDEX IF NOT EXISTS "calendar_event_user_idx" ON "calendar_event" ("user_id");
