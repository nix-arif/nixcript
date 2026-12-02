-- Where a session signed in from ("Kuala Lumpur, Malaysia"), shown in the Active sessions card on My Profile.
-- Filled from Vercel's geo headers when the session is created; older sessions have none and show the IP only.
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "location" text;
