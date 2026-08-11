-- M3 AI review + knowledge base (additive only).

CREATE TYPE "AiReviewRunStatus" AS ENUM ('queued', 'running', 'succeeded', 'failed', 'stale');
CREATE TYPE "AiFindingUserState" AS ENUM ('open', 'accepted', 'dismissed', 'false_positive');
CREATE TYPE "AiKnowledgeType" AS ENUM ('authoritative', 'repository_context');

ALTER TABLE "reviewpulse_project_allowlist"
  ADD COLUMN "ai_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "ai_review_runs" (
    "id" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "gitlab_instance_id" TEXT NOT NULL,
    "gitlab_project_id" TEXT NOT NULL,
    "mr_iid" INTEGER NOT NULL,
    "reviewed_head_sha" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "status" "AiReviewRunStatus" NOT NULL DEFAULT 'queued',
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "latency_ms" INTEGER,
    "chunk_count" INTEGER NOT NULL DEFAULT 0,
    "finding_count" INTEGER NOT NULL DEFAULT 0,
    "knowledge_chunk_count" INTEGER NOT NULL DEFAULT 0,
    "warning_safe" TEXT,
    "error_category_safe" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_review_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ai_findings" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "file" TEXT NOT NULL,
    "line_start" INTEGER NOT NULL,
    "line_end" INTEGER NOT NULL,
    "evidence" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "suggestion" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "user_state" "AiFindingUserState" NOT NULL DEFAULT 'open',
    "grounded" BOOLEAN NOT NULL DEFAULT false,
    "knowledge_source" TEXT,
    "knowledge_title" TEXT,
    "grounding_summary" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_findings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "project_knowledge_chunks" (
    "id" TEXT NOT NULL,
    "gitlab_instance_id" TEXT NOT NULL,
    "gitlab_project_id" TEXT NOT NULL,
    "source_path" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "knowledge_type" "AiKnowledgeType" NOT NULL,
    "content" TEXT NOT NULL,
    "content_hash" TEXT NOT NULL,
    "revision_sha" TEXT NOT NULL,
    "indexed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_knowledge_chunks_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ai_review_runs_gitlab_instance_id_gitlab_project_id_mr_iid_cr_idx"
  ON "ai_review_runs"("gitlab_instance_id", "gitlab_project_id", "mr_iid", "created_at");

CREATE UNIQUE INDEX "ai_findings_run_id_fingerprint_key"
  ON "ai_findings"("run_id", "fingerprint");

CREATE INDEX "ai_findings_run_id_user_state_idx"
  ON "ai_findings"("run_id", "user_state");

CREATE UNIQUE INDEX "project_knowledge_chunks_gitlab_instance_id_gitlab_project_id_s_key"
  ON "project_knowledge_chunks"("gitlab_instance_id", "gitlab_project_id", "source_path", "content_hash");

CREATE INDEX "project_knowledge_chunks_gitlab_instance_id_gitlab_project_id_r_idx"
  ON "project_knowledge_chunks"("gitlab_instance_id", "gitlab_project_id", "revision_sha");

ALTER TABLE "ai_review_runs"
  ADD CONSTRAINT "ai_review_runs_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ai_findings"
  ADD CONSTRAINT "ai_findings_run_id_fkey"
  FOREIGN KEY ("run_id") REFERENCES "ai_review_runs"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
