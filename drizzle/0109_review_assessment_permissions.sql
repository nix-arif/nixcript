-- Permissions for the All Assessments page, until now the owner's alone. Viewing shows every score and comment of a
-- company, unsubmitted drafts included; changing reviewers is separate. Nobody is granted either here: owners already
-- have every permission, and everyone else gets them only when an owner assigns them.
INSERT INTO "permission" ("id", "key", "label")
VALUES
  (gen_random_uuid()::text, 'review:assessments:read', 'View All Assessments of the Company (every score and comment, unsubmitted drafts included)'),
  (gen_random_uuid()::text, 'review:assessments:reviewers', 'Change Reviewers on All Assessments (exchange or remove; also needs View All Assessments)')
ON CONFLICT ("key") DO NOTHING;
