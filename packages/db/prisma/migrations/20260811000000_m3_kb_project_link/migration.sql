-- Per-project KB repo link on allowlist (nullable = use code project itself).
ALTER TABLE "reviewpulse_project_allowlist"
  ADD COLUMN "knowledge_gitlab_project_id" TEXT,
  ADD COLUMN "knowledge_path_with_namespace" TEXT;
