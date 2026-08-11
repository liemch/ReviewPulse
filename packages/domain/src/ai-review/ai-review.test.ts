import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  containsSecretLikeValue,
  filterDiffFiles,
  redactSecretContent,
  shouldExcludePath,
} from "./filter.js";
import { chunkFilteredDiffs } from "./chunk.js";
import { fingerprintFinding, dedupeFindings } from "./fingerprint.js";
import {
  buildDiffLineMap,
  filterValidLineFindings,
} from "./line-map.js";
import {
  filterHighValueFindings,
  filterSelfContradictingFindings,
  isSelfContradictingFinding,
  resolveCitedKnowledge,
  validateProviderFinding,
  validateProviderFindings,
} from "./schema.js";
import { buildUserPrompt } from "./prompt.js";
import {
  classifyKnowledgeType,
  isKnowledgeCandidatePath,
} from "./knowledge-source.js";
import {
  buildSearchTerms,
  scoreKnowledgeChunkForTests,
} from "./knowledge-retriever.js";
import { findingsLookVietnamese, isLikelyVietnamese } from "./language.js";
import {
  applyVerificationVerdicts,
  buildVerificationUserPrompt,
} from "./verify.js";
import {
  buildReviewGuidance,
  prioritizeDiffFiles,
} from "./review-guidance.js";

const DIR = dirname(fileURLToPath(import.meta.url));

describe("secret/file filter", () => {
  it("excludes secret-like paths", () => {
    assert.ok(shouldExcludePath(".env"));
    assert.ok(shouldExcludePath("config/.env.local"));
    assert.ok(shouldExcludePath("certs/server.pem"));
    assert.ok(shouldExcludePath("id_rsa"));
    assert.ok(shouldExcludePath(".npmrc"));
    assert.ok(shouldExcludePath("terraform.tfvars"));
    assert.equal(shouldExcludePath("src/app.ts"), null);
  });

  it("redacts secret assignments and high-entropy tokens", () => {
    const redacted = redactSecretContent(
      'const api_key = "sk-abcdefghijklmnopqrstuvwxyz012345";\npassword: hunter2\n',
    );
    assert.match(redacted, /REDACTED/);
    assert.equal(redacted.includes("hunter2"), false);
  });

  it("redacts credential formats without touching code and doc text", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    assert.equal(redactSecretContent(jwt), "[REDACTED_JWT]");
    assert.equal(
      redactSecretContent("id=AKIAIOSFODNN7EXAMPLE"),
      "id=[REDACTED_KEY]",
    );
    assert.equal(
      redactSecretContent("Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3A9PQ=="),
      "[REDACTED_ENTROPY]",
    );

    for (const kept of [
      'import { X } from "@/pages/admin/ticket/document/components/DocumentEditor";',
      "- Related requirement: `docs/requirements/functional/{{slug}}.md`",
      "const ERROR_TICKET_NOT_FOUND_IN_AGREEMENT_SCOPE = 1;",
      "sha: 165d1b214eab9f0e5c2a3d4b6e7f8a9b0c1d2e3f",
      "export const AssignProfessionalUnitActionContainerComponent = 1;",
    ]) {
      assert.equal(redactSecretContent(kept), kept);
    }
  });

  it("filters diffs so excluded files never reach provider input", () => {
    const filtered = filterDiffFiles([
      { path: ".env", diff: "SECRET=glpat-ABCDEFGHIJKLMNOPQRST" },
      { path: "src/ok.ts", diff: "@@ -1 +1 @@\n+export const x = 1\n" },
    ]);
    assert.equal(filtered[0]?.excluded, true);
    assert.equal(filtered[0]?.diff, "");
    assert.equal(filtered[1]?.excluded, false);
    assert.equal(
      containsSecretLikeValue(filtered[1]?.diff ?? ""),
      false,
    );
  });
});

describe("prompt redaction", () => {
  it("redacts secrets in MR description and knowledge before prompt build", () => {
    const built = buildUserPrompt({
      mrTitle: "Fix",
      mrDescription: "use token glpat-ABCDEFGHIJKLMNOPQRSTUV",
      headSha: "deadbeef",
      chunks: [{ path: "a.ts", language: "typescript", diff: "+x" }],
      knowledge: [
        {
          sourcePath: "docs/rules.md",
          title: "Rules",
          knowledgeType: "authoritative",
          content: 'api_key = "supersecretvalue012345678901234567"',
        },
      ],
    });
    assert.equal(built.userPrompt.includes("glpat-ABCDEFGHIJKLMNOPQRSTUV"), false);
    assert.equal(built.userPrompt.includes("supersecretvalue012345678901234567"), false);
  });
});
describe("chunking", () => {
  it("respects max input bytes", () => {
    const files = filterDiffFiles([
      {
        path: "a.ts",
        diff: "line with spaces and words ".repeat(40),
      },
      {
        path: "b.ts",
        diff: "another file with plain words ".repeat(40),
      },
    ]);
    const { chunks, truncated } = chunkFilteredDiffs(files, 200);
    assert.ok(chunks.length >= 1);
    assert.equal(truncated, true);
  });
});

describe("schema + grounding", () => {
  it("validates schema and strips fake grounding", () => {
    const ok = validateProviderFinding(
      {
        severity: "high",
        category: "security",
        file: "a.ts",
        line_start: 1,
        line_end: 2,
        evidence: "e",
        explanation: "x",
        suggestion: "y",
        confidence: 0.9,
        grounded: true,
        knowledge_source: "docs/missing.md",
      },
      [
        {
          sourcePath: "docs/rules.md",
          title: "Rules",
          knowledgeType: "authoritative",
          content: "rule",
        },
      ],
    );
    assert.ok(ok);
    assert.equal(ok?.grounded, false);
    assert.equal(ok?.knowledgeSource, null);
  });

  it("keeps only lead-level findings", () => {
    const base = {
      file: "a.ts",
      lineStart: 1,
      lineEnd: 1,
      evidence: "e",
      explanation: "x",
      suggestion: "y",
      confidence: 0.8,
      grounded: false,
      knowledgeSource: null,
      knowledgeTitle: null,
      groundingSummary: null,
    };
    const kept = filterHighValueFindings([
      { ...base, severity: "low", category: "bug" },
      { ...base, severity: "high", category: "style" },
      { ...base, severity: "medium", category: "bug" },
      { ...base, severity: "high", category: "architecture" },
    ]);

    assert.deepEqual(
      kept.map((finding) => [finding.severity, finding.category]),
      [
        ["medium", "bug"],
        ["high", "architecture"],
      ],
    );
  });

  it("drops false positives that claim missing null checks already present", () => {
    const finding = {
      severity: "medium" as const,
      category: "bug" as const,
      file: "index.tsx",
      lineStart: 18,
      lineEnd: 18,
      evidence:
        "const currentFile = filesQuery.data?.find((file) => file.id === Number(attachmentId));",
      explanation:
        "Không có kiểm tra null cho filesQuery.data trước khi gọi .find(), có thể gây lỗi runtime nếu query trả về undefined.",
      suggestion:
        "Thêm kiểm tra null cho filesQuery.data trước khi gọi .find(), ví dụ: const currentFile = filesQuery.data?.find((file) => file.id === Number(attachmentId));",
      confidence: 0.9,
      grounded: false,
      knowledgeSource: null,
      knowledgeTitle: null,
      groundingSummary: null,
    };

    assert.equal(isSelfContradictingFinding(finding), true);
    assert.equal(filterSelfContradictingFindings([finding]).length, 0);
  });
});

describe("finding verification pass", () => {
  const finding = (file: string, explanation: string) => ({
    severity: "medium" as const,
    category: "bug" as const,
    file,
    lineStart: 18,
    lineEnd: 18,
    evidence: "const currentFile = filesQuery.data?.find((f) => f.id === 1);",
    explanation,
    suggestion: "Thêm kiểm tra null.",
    confidence: 0.9,
    grounded: false,
    knowledgeSource: null,
    knowledgeTitle: null,
    groundingSummary: null,
  });

  it("drops findings the verifier rejects and keeps unjudged ones", () => {
    const findings = [
      finding("a.tsx", "Thiếu kiểm tra null."),
      finding("b.tsx", "Thiếu kiểm tra quyền."),
      finding("c.tsx", "Thiếu xử lý lỗi."),
    ];

    const kept = applyVerificationVerdicts(findings, [
      {
        id: 1,
        valid: false,
        reason: "already_handled: line already uses optional chaining",
      },
      { id: 2, valid: true },
    ]);

    assert.deepEqual(
      kept.map((item) => item.file),
      ["b.tsx", "c.tsx"],
    );
  });

  it("keeps findings rejected without a recognized reject code", () => {
    const findings = [
      finding("a.tsx", "Thiếu kiểm tra null."),
      finding("b.tsx", "Thiếu kiểm tra quyền."),
    ];

    const kept = applyVerificationVerdicts(findings, [
      { id: 1, valid: false, reason: "not sure, cannot confirm from diff" },
      { id: 2, valid: false },
    ]);

    assert.deepEqual(
      kept.map((item) => item.file),
      ["a.tsx", "b.tsx"],
    );
  });

  it("only shows the verifier diffs for files a finding cites", () => {
    const prompt = buildVerificationUserPrompt({
      findings: [finding("a.tsx", "Thiếu kiểm tra null.")],
      chunks: [
        { path: "a.tsx", language: "tsx", diff: "+ cited line" },
        { path: "unrelated.ts", language: "ts", diff: "+ unrelated line" },
      ],
    });

    assert.ok(prompt.includes("cited line"));
    assert.ok(!prompt.includes("unrelated line"));
    assert.ok(prompt.includes("[1] file=a.tsx lines=18-18"));
  });
});

describe("fingerprint + lines", () => {
  it("dedupes identical fingerprints in a run", () => {
    const finding = {
      severity: "low" as const,
      category: "style" as const,
      file: "a.ts",
      lineStart: 1,
      lineEnd: 1,
      evidence: "e",
      explanation: "same",
      suggestion: "s",
      confidence: 0.5,
      grounded: false,
      knowledgeSource: null,
      knowledgeTitle: null,
      groundingSummary: null,
    };
    const fp = fingerprintFinding({
      gitlabInstanceId: "i",
      gitlabProjectId: "1",
      mrIid: 2,
      reviewedHeadSha: "abc",
      finding,
    });
    const deduped = dedupeFindings([
      { ...finding, fingerprint: fp },
      { ...finding, fingerprint: fp },
    ]);
    assert.equal(deduped.length, 1);
  });

  it("collapses one remark repeated across consecutive lines", () => {
    const base = {
      severity: "low" as const,
      category: "style" as const,
      file: "a.tsx",
      evidence: "import",
      explanation: "Thiếu khoảng trống sau dấu phẩy trong câu lệnh import.",
      suggestion: "Thêm khoảng trống sau dấu phẩy.",
      confidence: 0.4,
      grounded: false,
      knowledgeSource: null,
      knowledgeTitle: null,
      groundingSummary: null,
    };
    const repeated = [1, 2, 3, 4, 5].map((line) => {
      const finding = { ...base, lineStart: line, lineEnd: line };
      return {
        ...finding,
        fingerprint: fingerprintFinding({
          gitlabInstanceId: "i",
          gitlabProjectId: "1",
          mrIid: 2,
          reviewedHeadSha: "abc",
          finding,
        }),
      };
    });

    const deduped = dedupeFindings(repeated);
    assert.equal(deduped.length, 1);
    assert.equal(deduped[0]?.lineStart, 1);
  });

  it("keeps distinct issues reported on the same file", () => {
    const base = {
      severity: "medium" as const,
      category: "bug" as const,
      file: "a.tsx",
      lineStart: 4,
      lineEnd: 4,
      evidence: "e",
      suggestion: "s",
      confidence: 0.7,
      grounded: false,
      knowledgeSource: null,
      knowledgeTitle: null,
      groundingSummary: null,
    };
    const findings = [
      { ...base, explanation: "Thiếu kiểm tra undefined." },
      { ...base, lineStart: 9, lineEnd: 9, explanation: "Sai kiểu tham số." },
    ].map((finding) => ({
      ...finding,
      fingerprint: fingerprintFinding({
        gitlabInstanceId: "i",
        gitlabProjectId: "1",
        mrIid: 2,
        reviewedHeadSha: "abc",
        finding,
      }),
    }));

    assert.equal(dedupeFindings(findings).length, 2);
  });

  it("drops findings with invalid line positions", () => {
    const map = buildDiffLineMap([
      {
        path: "a.ts",
        diff: "@@ -1,1 +1,1 @@\n+hello\n",
      },
    ]);
    const kept = filterValidLineFindings(
      [
        {
          severity: "low",
          category: "bug",
          file: "a.ts",
          lineStart: 1,
          lineEnd: 1,
          evidence: "e",
          explanation: "x",
          suggestion: "y",
          confidence: 0.5,
          grounded: false,
          knowledgeSource: null,
          knowledgeTitle: null,
          groundingSummary: null,
        },
        {
          severity: "low",
          category: "bug",
          file: "a.ts",
          lineStart: 99,
          lineEnd: 99,
          evidence: "e",
          explanation: "x",
          suggestion: "y",
          confidence: 0.5,
          grounded: false,
          knowledgeSource: null,
          knowledgeTitle: null,
          groundingSummary: null,
        },
      ],
      map,
      new Set(["a.ts"]),
    );
    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.lineStart, 1);
  });

  it("keeps a finding overlapping added lines and clamps it to them", () => {
    const map = buildDiffLineMap([
      {
        path: "a.ts",
        diff: [
          "@@ -10,3 +10,5 @@",
          " unchangedBefore",
          "+firstAdded",
          " unchangedMiddle",
          "+secondAdded",
        ].join("\n"),
      },
    ]);
    const base = {
      severity: "medium" as const,
      category: "bug" as const,
      file: "a.ts",
      evidence: "e",
      explanation: "x",
      suggestion: "y",
      confidence: 0.8,
      grounded: false,
      knowledgeSource: null,
      knowledgeTitle: null,
      groundingSummary: null,
    };
    const kept = filterValidLineFindings(
      [
        { ...base, lineStart: 10, lineEnd: 14 },
        { ...base, lineStart: 10, lineEnd: 10 },
      ],
      map,
      new Set(["a.ts"]),
    );

    assert.equal(kept.length, 1);
    assert.equal(kept[0]?.lineStart, 11);
    assert.equal(kept[0]?.lineEnd, 13);
  });

  it("allows findings only on added lines, never diff context", () => {
    const map = buildDiffLineMap([
      {
        path: "a.ts",
        diff: [
          "@@ -10,3 +10,5 @@",
          " unchangedBefore",
          "+firstAdded",
          " unchangedMiddle",
          "+secondAdded",
          "+thirdAdded",
        ].join("\n"),
      },
    ]);

    assert.deepEqual([...(map.get("a.ts") ?? [])], [11, 13, 14]);
    assert.equal(map.get("a.ts")?.has(10), false);
    assert.equal(map.get("a.ts")?.has(12), false);
  });
});

describe("knowledge retrieval ranking", () => {
  it("classifies authoritative docs and ranks them higher", () => {
    assert.equal(isKnowledgeCandidatePath("docs/SPEC.md"), true);
    assert.equal(classifyKnowledgeType("docs/SPEC.md"), "authoritative");
    const auth = scoreKnowledgeChunkForTests({
      chunk: {
        sourcePath: "docs/module.md",
        title: "module",
        content: "rules for src/module",
        knowledgeType: "authoritative",
      },
      changedPaths: ["src/module/a.ts"],
      queryTokens: ["module"],
    });
    const repo = scoreKnowledgeChunkForTests({
      chunk: {
        sourcePath: "notes/random.md",
        title: "misc",
        content: "unrelated",
        knowledgeType: "repository_context",
      },
      changedPaths: ["src/module/a.ts"],
      queryTokens: ["module"],
    });
    assert.ok(auth > repo);
  });

  it("prefers rule sections over changelogs and document headers", () => {
    const score = (title: string, content: string): number =>
      scoreKnowledgeChunkForTests({
        chunk: {
          sourcePath: "docs/features/professional-units-management.md",
          title,
          content,
          knowledgeType: "authoritative",
        },
        changedPaths: ["src/admin/ProfessionalUnitAction.tsx"],
        queryTokens: ["professional", "unit"],
      });

    const rules = score("Actors / Roles", "Quyền phân công ĐVCM");
    assert.ok(rules > score("Changelog", "bump 2026-08-04"));
    assert.ok(
      rules >
        score(
          "Professional Units — Management",
          "<!-- BEGIN: feature -->\n> Source Commit: `am-api@b10f525b`",
        ),
    );
  });

  it("derives search terms from feature path segments and title", () => {
    const terms = buildSearchTerms({
      changedPaths: ["src/pages/admin/ticket/document/DocumentEditor.tsx"],
      mrTitle: "Sửa phân quyền ticket",
      mrDescription: null,
    });
    assert.ok(terms.includes("ticket"));
    assert.ok(terms.includes("document"));
    assert.ok(terms.includes("editor"));
    assert.ok(terms.includes("phân"));
    assert.equal(terms.includes("src"), false);
    assert.equal(terms.includes("pages"), false);
    assert.ok(terms.length <= 12);
  });
});

describe("grounding citation matching", () => {
  const knowledge = [
    {
      sourcePath: "docs/features/agreement-ticket-management.md",
      title: "Phân quyền ticket",
      knowledgeType: "authoritative" as const,
      content: "rule",
    },
  ];

  it("accepts a cited path that differs only by prefix or basename", () => {
    for (const cited of [
      "docs/features/agreement-ticket-management.md",
      "./docs/features/agreement-ticket-management.md",
      "agreement-ticket-management.md",
      "repo/docs/features/agreement-ticket-management.md",
      "Phân quyền ticket",
    ]) {
      assert.equal(
        resolveCitedKnowledge(cited, knowledge)?.sourcePath,
        "docs/features/agreement-ticket-management.md",
        cited,
      );
    }
  });

  it("reports grounding dropped when the cited path is not supplied", () => {
    const base = {
      severity: "medium",
      category: "bug",
      file: "a.ts",
      line_start: 1,
      line_end: 1,
      evidence: "e",
      explanation: "x",
      suggestion: "y",
      confidence: 0.5,
      grounded: true,
      knowledge_title: null,
      grounding_summary: "vi phạm quy tắc",
    };
    const batch = validateProviderFindings(
      [
        { ...base, knowledge_source: "docs/does-not-exist.md" },
        { ...base, knowledge_source: "agreement-ticket-management.md" },
      ] as never,
      knowledge,
    );
    assert.equal(batch.groundingDropped, 1);
    assert.equal(batch.findings[0]?.grounded, false);
    assert.equal(batch.findings[1]?.grounded, true);
    assert.equal(
      batch.findings[1]?.knowledgeSource,
      "docs/features/agreement-ticket-management.md",
    );
    assert.equal(batch.findings[1]?.knowledgeTitle, "Phân quyền ticket");
  });
});

describe("deterministic review guidance", () => {
  it("ranks security paths ahead of UI copy and flags test gaps", () => {
    const files = [
      {
        path: "src/components/Badge.tsx",
        language: "tsx",
        diff: "+export function Badge() { return <span/> }",
        excluded: false,
        excludeReason: null,
      },
      {
        path: "src/auth/login.ts",
        language: "ts",
        diff: [
          "@@ -1,3 +1,5 @@",
          "+export function login(token: string) {",
          "+  if (!token) throw new Error('missing');",
          "+  return verify(token);",
          "+}",
        ].join("\n"),
        excluded: false,
        excludeReason: null,
      },
      {
        path: "src/utils/format.ts",
        language: "ts",
        diff: "+export const pad = (s: string) => s;",
        excluded: false,
        excludeReason: null,
      },
    ];

    const ordered = prioritizeDiffFiles(files);
    assert.equal(ordered[0]?.path, "src/auth/login.ts");

    const guidance = buildReviewGuidance(files);
    assert.equal(guidance.overallRisk, "high");
    assert.ok(guidance.securityHotspots.includes("src/auth/login.ts"));
    assert.ok(guidance.likelyTestGaps.includes("src/auth/login.ts"));
    assert.match(guidance.guidanceText, /Security\/auth hotspots/);
  });

  it("does not flag test gaps when a matching test file is in the MR", () => {
    const files = [
      {
        path: "src/auth/login.ts",
        language: "ts",
        diff: "+export function login() {\n+  if (true) return 1;\n+}",
        excluded: false,
        excludeReason: null,
      },
      {
        path: "src/auth/login.test.ts",
        language: "ts",
        diff: "+it('login', () => {})",
        excluded: false,
        excludeReason: null,
      },
    ];
    const guidance = buildReviewGuidance(files);
    assert.ok(!guidance.likelyTestGaps.includes("src/auth/login.ts"));
  });
});

describe("prompt builder", () => {
  it("versions prompt and embeds knowledge + diff", () => {
    const built = buildUserPrompt({
      mrTitle: "Fix",
      mrDescription: "desc",
      headSha: "deadbeef",
      chunks: [{ path: "a.ts", language: "typescript", diff: "+x" }],
      knowledge: [
        {
          sourcePath: "docs/rules.md",
          title: "Rules",
          knowledgeType: "authoritative",
          content: "Do not invent rules",
        },
      ],
      reviewGuidance: buildReviewGuidance([
        {
          path: "src/auth/token.ts",
          language: "ts",
          diff: "+export function readToken() { return 1; }",
          excluded: false,
          excludeReason: null,
        },
      ]),
    });
    assert.equal(built.promptVersion, "m3.1-kb-v11");
    assert.match(built.systemPrompt, /LINE NUMBERING/);
    assert.match(built.systemPrompt, /line prefixed with `\+`/);
    assert.match(built.systemPrompt, /never report a finding against them/);
    assert.match(built.systemPrompt, /Tech Lead/);
    assert.match(built.systemPrompt, /REVIEW SKILL/);
    assert.match(built.systemPrompt, /Blast-radius thinking/);
    assert.match(built.systemPrompt, /Test gaps/);
    assert.match(built.userPrompt, /blast radius/);
    assert.match(built.userPrompt, /REVIEW_GUIDANCE/);
    assert.match(built.userPrompt, /src\/auth\/token\.ts/);
    assert.match(built.systemPrompt, /Solution Architect/);
    assert.match(built.systemPrompt, /Business Analyst/);
    assert.match(built.userPrompt, /docs\/rules\.md/);
    assert.match(built.userPrompt, /output_language: vi/);
    assert.match(built.userPrompt, /TIẾNG VIỆT/);
    assert.match(built.systemPrompt, /Do not invent rules/);
    assert.match(built.systemPrompt, /Tiếng Việt/);
    assert.match(built.systemPrompt, /JSON/);
  });
});

describe("output language check", () => {
  it("detects Vietnamese prose and flags English output", () => {
    assert.ok(
      isLikelyVietnamese(
        "Hàm này thiếu kiểm tra quyền trước khi cập nhật ticket.",
      ),
    );
    assert.equal(
      isLikelyVietnamese(
        "This function is missing a permission check before update.",
      ),
      false,
    );
  });

  it("passes empty batches and requires half the findings to be Vietnamese", () => {
    assert.ok(findingsLookVietnamese([]));
    assert.ok(
      findingsLookVietnamese([
        { explanation: "Thiếu kiểm tra quyền", suggestion: "Bổ sung guard" },
        { explanation: "Missing check", suggestion: "Add guard" },
      ]),
    );
    assert.equal(
      findingsLookVietnamese([
        { explanation: "Missing check", suggestion: "Add guard" },
        { explanation: "Wrong id passed", suggestion: "Use ticket id" },
      ]),
      false,
    );
  });
});

describe("M3 no GitLab mutation helpers", () => {
  it("ai-review sources never import write client or mutation verbs", () => {
    const files = readdirSync(DIR).filter(
      (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
    );
    for (const file of files) {
      const content = readFileSync(join(DIR, file), "utf8");
      assert.equal(
        content.includes("createGitLabWriteClient"),
        false,
        file,
      );
      assert.equal(content.includes("createMergeRequestNote"), false, file);
      assert.equal(content.includes("approveMergeRequest"), false, file);
      assert.equal(content.includes("mergeMergeRequest"), false, file);
      assert.equal(content.includes("nvidia"), false, file);
    }
  });
});
