-- Record which KB docs were sent to the model in a run (paths only, no content).
ALTER TABLE "ai_review_runs"
  ADD COLUMN "knowledge_sources" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
