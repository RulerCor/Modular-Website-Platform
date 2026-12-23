-- Private, stable ownership; neither a byline nor the latest reviewer can change it.
-- Keep it separate from documents, which are included in portable content packages.
CREATE TABLE post_owners (
  doc_id uuid PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES users(id)
);
CREATE INDEX post_owners_owner ON post_owners(owner_id);

-- A pruned or anonymous original revision is not evidence of ownership.
INSERT INTO post_owners(doc_id, owner_id)
SELECT d.id, r.author_id FROM documents d
JOIN revisions r ON r.doc_id=d.id AND r.rev=1
WHERE d.kind='post' AND r.author_id IS NOT NULL;
