-- Per-company switch for intercompany transactions (a PO to a sister company). On for every existing company.
ALTER TABLE "organization_profile" ADD COLUMN IF NOT EXISTS "allow_intercompany" boolean DEFAULT true NOT NULL;
