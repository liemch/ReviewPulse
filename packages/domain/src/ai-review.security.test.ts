/**
 * M3 AI security suite — payload scrubber, kill-switch, no GitLab writes, audit hygiene.
 */

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  filterDiffFiles,
  redactSecretContent,
  sanitizeFindingText,
} from "./ai-review/filter.js";
import { buildRawNormalizedResult } from "./ai-review/service.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const AI_REVIEW_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "ai-review",
);

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkTs(full));
    } else if (/\.ts$/.test(entry.name) && !entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("M3 AI security suite", () => {
  it("excludes secret-like paths from provider-bound diffs", () => {
    const filtered = filterDiffFiles([
      { path: "src/ok.ts", diff: "+const x = 1\n" },
      { path: ".env", diff: "+SECRET=value\n" },
      { path: "certs/server.key", diff: "+-----BEGIN PRIVATE KEY-----\n" },
      { path: "config/secrets.yml", diff: "+token: abc\n" },
    ]);
    const included = filtered.filter((f) => !f.excluded).map((f) => f.path);
    assert.deepEqual(included, ["src/ok.ts"]);
    assert.ok(filtered.some((f) => f.path === ".env" && f.excluded));
  });

  it("redacts credential-shaped content before persistence", () => {
    const text =
      "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz0123456789";
    const sanitized = sanitizeFindingText(text);
    assert.equal(sanitized.includes("sk-abcdefghijklmnopqrstuvwxyz"), false);
    assert.match(redactSecretContent("glpat-ABCDEFGHIJKLMNOP"), /REDACTED/);
  });

  it("rawNormalizedResult never embeds prompts or API keys", () => {
    const raw = buildRawNormalizedResult({
      provider: "mock",
      model: "mock-review-v1",
      ok: true,
      findings: [
        {
          severity: "medium",
          category: "bug",
          file: "a.ts",
          lineStart: 1,
          lineEnd: 1,
          evidence: "glpat-ABCDEFGHIJKLMNOPQR",
          explanation: "x",
          suggestion: "y",
          confidence: 0.8,
          grounded: false,
          knowledgeSource: null,
          knowledgeTitle: null,
          groundingSummary: null,
        },
      ],
    });
    const serialized = JSON.stringify(raw);
    assert.equal(serialized.includes("systemPrompt"), false);
    assert.equal(serialized.includes("userPrompt"), false);
    assert.equal(serialized.includes("AI_API_KEY"), false);
    assert.equal(serialized.includes("glpat-ABCDEFGHIJKLMNOPQR"), false);
    assert.equal(raw.ok, true);
  });

  it("ai-review domain sources never import GitLab write client or mutation verbs", () => {
    for (const file of walkTs(AI_REVIEW_DIR)) {
      const source = readFileSync(file, "utf8");
      assert.equal(
        source.includes("createGitLabWriteClient"),
        false,
        file,
      );
      assert.equal(source.includes("createMergeRequestNote"), false, file);
      assert.equal(
        /\b(approveMergeRequest|acceptMergeRequest|mergeMergeRequest)\b/.test(
          source,
        ),
        false,
        file,
      );
    }
  });

  it("AI HTTP routes require CSRF/Origin and never call write client", () => {
    for (const rel of [
      "apps/web/src/app/api/merge-requests/ai/run/route.ts",
      "apps/web/src/app/api/merge-requests/ai/finding-feedback/route.ts",
    ]) {
      const source = readFileSync(join(ROOT, rel), "utf8");
      assert.match(source, /assertCsrf/);
      assert.match(source, /assertOrigin/);
      assert.equal(source.includes("createGitLabWriteClient"), false, rel);
      assert.equal(source.includes("createMergeRequestNote"), false, rel);
    }
  });
});
