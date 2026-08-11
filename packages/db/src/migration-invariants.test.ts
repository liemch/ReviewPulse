import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const migrationsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../prisma/migrations",
);

const migrationPath = join(migrationsDir, "20260805000000_init/migration.sql");
const wp1MigrationPath = join(
  migrationsDir,
  "20260805120000_wp1_credential_envelope/migration.sql",
);

describe("WP0 baseline migration invariants", () => {
  const sql = readFileSync(migrationPath, "utf8");

  it("does not use a full unique on gitlab identity that would block superseded history", () => {
    assert.equal(
      sql.includes(
        'CREATE UNIQUE INDEX "gitlab_connections_gitlab_instance_id_gitlab_user_id_key"',
      ),
      false,
    );
  });

  it("defines one-active-connection-per-user-instance partial unique", () => {
    assert.match(
      sql,
      /CREATE UNIQUE INDEX "gitlab_connections_one_active_per_user_instance"[\s\S]*WHERE "status" = 'active'/,
    );
  });

  it("defines one-live-identity partial unique for active|invalid", () => {
    assert.match(
      sql,
      /CREATE UNIQUE INDEX "gitlab_connections_one_live_identity"[\s\S]*WHERE "status" IN \('active', 'invalid'\)/,
    );
  });

  it("defines one-active-credential-per-connection partial unique", () => {
    assert.match(
      sql,
      /CREATE UNIQUE INDEX "user_credentials_one_active_per_connection"[\s\S]*WHERE "status" = 'active'/,
    );
  });

  it("migration SQL is non-destructive and has no embedded secrets", () => {
    assert.equal(/\bDROP\b/i.test(sql), false);
    assert.equal(/\bTRUNCATE\b/i.test(sql), false);
    assert.equal(/\bDELETE FROM\b/i.test(sql), false);
    assert.equal(/TOKEN_ENCRYPTION_KEY|SESSION_SECRET|BEGIN PRIVATE/i.test(sql), false);
  });

  it("baseline is untouched by WP1 — no envelope columns added retroactively", () => {
    assert.equal(/auth_tag|envelope_version|invalidation_reason/.test(sql), false);
  });
});

describe("WP1 credential envelope migration invariants", () => {
  const sql = readFileSync(wp1MigrationPath, "utf8");

  it("adds the envelope columns the sealer needs", () => {
    assert.match(
      sql,
      /ALTER TABLE "user_credentials" ADD COLUMN "auth_tag" BYTEA NOT NULL;/,
    );
    assert.match(
      sql,
      /ALTER TABLE "user_credentials" ADD COLUMN "envelope_version" INTEGER NOT NULL DEFAULT 1;/,
    );
    assert.match(
      sql,
      /ALTER TABLE "user_credentials" ADD COLUMN "invalidation_reason" "CredentialInvalidationReason";/,
    );
  });

  it("declares the locked invalidation reason enum", () => {
    assert.match(
      sql,
      /CREATE TYPE "CredentialInvalidationReason" AS ENUM \('gitlab_unauthorized', 'expired', 'user_revoked', 'user_deleted', 'connection_deleted'\);/,
    );
  });

  it("is additive: no drops, rewrites, or plaintext PAT column", () => {
    assert.equal(/\bDROP\b/i.test(sql), false);
    assert.equal(/\bTRUNCATE\b/i.test(sql), false);
    assert.equal(/\bDELETE FROM\b/i.test(sql), false);
    assert.equal(/\bALTER COLUMN\b/i.test(sql), false);
    assert.equal(/\bRENAME\b/i.test(sql), false);
    assert.equal(/\bUPDATE\b\s+"user_credentials"/i.test(sql), false);
    assert.equal(/pat_plaintext|plain_pat|"pat"/i.test(sql), false);
  });

  it("has no embedded secrets", () => {
    assert.equal(
      /TOKEN_ENCRYPTION_KEY|SESSION_SECRET|BEGIN PRIVATE|glpat-/i.test(sql),
      false,
    );
  });
});

describe("WP3/WP4 auth settings migration invariants", () => {
  const sql = readFileSync(
    join(migrationsDir, "20260805180000_wp3_wp4_auth_settings/migration.sql"),
    "utf8",
  );

  it("adds lockout columns and instance allowlist metadata", () => {
    assert.match(sql, /ADD COLUMN "failed_login_count"/);
    assert.match(sql, /ADD COLUMN "locked_until"/);
    assert.match(
      sql,
      /ALTER TABLE "gitlab_instance_allowlist" ADD COLUMN "label"/,
    );
    assert.match(
      sql,
      /ALTER TABLE "gitlab_instance_allowlist" ADD COLUMN "internal"/,
    );
  });

  it("is additive and stores no plaintext secrets", () => {
    assert.equal(/\bDROP\b/i.test(sql), false);
    assert.equal(/\bTRUNCATE\b/i.test(sql), false);
    assert.equal(/\bDELETE FROM\b/i.test(sql), false);
    assert.equal(/password|session_token|pat_plaintext|glpat-/i.test(sql), false);
    assert.equal(
      /TOKEN_ENCRYPTION_KEY|SESSION_SECRET|BEGIN PRIVATE/i.test(sql),
      false,
    );
  });
});

describe("M3 AI review knowledge migration invariants", () => {
  const sql = readFileSync(
    join(migrationsDir, "20260810000000_m3_ai_review_knowledge/migration.sql"),
    "utf8",
  );

  it("adds ai_enabled kill-switch and AI tables", () => {
    assert.match(sql, /ADD COLUMN "ai_enabled" BOOLEAN NOT NULL DEFAULT false/);
    assert.match(sql, /CREATE TABLE "ai_review_runs"/);
    assert.match(sql, /CREATE TABLE "ai_findings"/);
    assert.match(sql, /CREATE TABLE "project_knowledge_chunks"/);
  });

  it("is additive and stores no plaintext secrets or API keys", () => {
    assert.equal(/\bDROP\b/i.test(sql), false);
    assert.equal(/\bTRUNCATE\b/i.test(sql), false);
    assert.equal(/\bDELETE FROM\b/i.test(sql), false);
    assert.equal(
      /AI_API_KEY|nvidia|glpat-|TOKEN_ENCRYPTION_KEY|SESSION_SECRET|BEGIN PRIVATE/i.test(
        sql,
      ),
      false,
    );
  });
});

describe("M3 KB project link migration invariants", () => {
  const sql = readFileSync(
    join(migrationsDir, "20260811000000_m3_kb_project_link/migration.sql"),
    "utf8",
  );

  it("adds nullable knowledge project link columns", () => {
    assert.match(sql, /knowledge_gitlab_project_id/);
    assert.match(sql, /knowledge_path_with_namespace/);
  });

  it("is additive and stores no plaintext secrets", () => {
    assert.equal(/\bDROP\b/i.test(sql), false);
    assert.equal(/\bTRUNCATE\b/i.test(sql), false);
    assert.equal(/\bDELETE FROM\b/i.test(sql), false);
    assert.equal(
      /AI_API_KEY|nvidia|glpat-|TOKEN_ENCRYPTION_KEY|SESSION_SECRET|BEGIN PRIVATE/i.test(
        sql,
      ),
      false,
    );
  });
});

describe("M3 raw normalized result migration invariants", () => {
  const sql = readFileSync(
    join(
      migrationsDir,
      "20260811140000_m3_run_raw_normalized_result/migration.sql",
    ),
    "utf8",
  );

  it("adds nullable JSONB column on ai_review_runs", () => {
    assert.match(sql, /raw_normalized_result/);
    assert.match(sql, /JSONB/);
  });

  it("is additive", () => {
    assert.equal(/\bDROP\b/i.test(sql), false);
    assert.equal(/\bTRUNCATE\b/i.test(sql), false);
    assert.equal(/\bDELETE FROM\b/i.test(sql), false);
  });
});
