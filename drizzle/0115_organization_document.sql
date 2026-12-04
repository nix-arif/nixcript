-- Company documents (own uploads) and the ones a quotation attaches.
CREATE TABLE IF NOT EXISTS "organization_document" (
  "id" text PRIMARY KEY NOT NULL,
  "organization_id" text NOT NULL REFERENCES "organization"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "file_key" text NOT NULL,
  "file_name" text NOT NULL,
  "file_size" integer DEFAULT 0 NOT NULL,
  "created_by" text REFERENCES "user"("id"),
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "organization_document_org_idx" ON "organization_document" ("organization_id");
ALTER TABLE "quotation" ADD COLUMN IF NOT EXISTS "custom_doc_ids" json DEFAULT '[]'::json NOT NULL;
