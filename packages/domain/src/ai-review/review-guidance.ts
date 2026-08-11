/**
 * Deterministic pre-review signals adapted from code-review-graph's
 * risk/priority ideas — no AST graph required.
 *
 * Runs before the model call to:
 * 1) score/sort diff files so high-risk paths survive truncation first
 * 2) inject a compact REVIEW_GUIDANCE block into the user prompt
 */

import type { AiDiffChunk } from "@reviewpulse/ai-provider";

import type { FilteredDiffFile } from "./types.js";

/** Path / symbol keywords that raise security/auth review priority. */
export const SECURITY_KEYWORDS = [
  "auth",
  "login",
  "password",
  "token",
  "session",
  "crypt",
  "secret",
  "credential",
  "permission",
  "rbac",
  "oauth",
  "jwt",
  "sanitize",
  "encrypt",
  "decrypt",
  "privilege",
  "admin",
] as const;

const TEST_PATH =
  /(^|\/)(__tests__|tests?|spec)(\/|$)|[._-](test|spec)\.[^.]+$/i;

const CONTRACT_SIGNAL =
  /^\+.*\b(export\s+(default\s+)?(async\s+)?(function|class|const|type|interface|enum)\b|export\s*\{|extends\b|implements\b|@Controller|@RestController|@RequestMapping|public\s+(static\s+)?\w+\s+\w+\s*\()/m;

const ADDED_LOGIC =
  /^\+.*\b(if\s*\(|switch\s*\(|return\b|throw\b|await\b|catch\s*\(|\.map\(|\.filter\(|\.reduce\()/m;

export type ReviewGuidance = {
  readonly overallRisk: "low" | "medium" | "high";
  readonly securityHotspots: readonly string[];
  readonly likelyTestGaps: readonly string[];
  readonly contractChangeHints: readonly string[];
  readonly prioritizedPaths: readonly string[];
  /** Human-readable bullets for the model prompt. */
  readonly guidanceText: string;
};

export type ScoredDiffFile = FilteredDiffFile & {
  readonly riskScore: number;
  readonly securityHit: boolean;
  readonly looksLikeTest: boolean;
  readonly contractChange: boolean;
  readonly materialLogic: boolean;
};

function pathLooksLikeTest(path: string): boolean {
  return TEST_PATH.test(path.replace(/\\/g, "/"));
}

function pathSecurityHits(path: string): string[] {
  const lower = path.toLowerCase();
  return SECURITY_KEYWORDS.filter((kw) => lower.includes(kw));
}

function diffSecurityHits(diff: string): string[] {
  const lower = diff.toLowerCase();
  return SECURITY_KEYWORDS.filter((kw) => lower.includes(kw));
}

function addedLineCount(diff: string): number {
  let count = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      count += 1;
    }
  }
  return count;
}

export function scoreDiffFile(file: FilteredDiffFile): ScoredDiffFile {
  const looksLikeTest = pathLooksLikeTest(file.path);
  const pathHits = pathSecurityHits(file.path);
  const diffHits = looksLikeTest ? [] : diffSecurityHits(file.diff);
  const securityHit = pathHits.length > 0 || diffHits.length > 0;
  const contractChange = !looksLikeTest && CONTRACT_SIGNAL.test(file.diff);
  const materialLogic = !looksLikeTest && ADDED_LOGIC.test(file.diff);
  const additions = addedLineCount(file.diff);

  let riskScore = 0;
  if (securityHit) riskScore += 40;
  if (contractChange) riskScore += 25;
  if (materialLogic) riskScore += 15;
  if (looksLikeTest) riskScore -= 20;
  // Slight preference for larger meaningful diffs so truncation keeps them.
  riskScore += Math.min(10, Math.floor(additions / 20));

  return {
    ...file,
    riskScore,
    securityHit,
    looksLikeTest,
    contractChange,
    materialLogic,
  };
}

/** Highest-risk files first so chunk truncation keeps what matters. */
export function prioritizeDiffFiles(
  files: readonly FilteredDiffFile[],
): ScoredDiffFile[] {
  return files
    .map(scoreDiffFile)
    .sort((a, b) => {
      if (b.riskScore !== a.riskScore) {
        return b.riskScore - a.riskScore;
      }
      return a.path.localeCompare(b.path);
    });
}

function overallRiskFrom(scored: readonly ScoredDiffFile[]): ReviewGuidance["overallRisk"] {
  const max = scored.reduce((m, f) => Math.max(m, f.riskScore), 0);
  const hotspots = scored.filter((f) => f.securityHit).length;
  if (max >= 50 || hotspots >= 2) return "high";
  if (max >= 25 || hotspots >= 1) return "medium";
  return "low";
}

/**
 * Build deterministic review guidance from the MR's included diffs.
 * Only cites paths present in the input — never invents callers/tests.
 */
export function buildReviewGuidance(
  files: readonly FilteredDiffFile[],
): ReviewGuidance {
  const scored = prioritizeDiffFiles(files);
  const production = scored.filter((f) => !f.looksLikeTest);
  const testPaths = scored.filter((f) => f.looksLikeTest).map((f) => f.path);

  const securityHotspots = production
    .filter((f) => f.securityHit)
    .map((f) => f.path)
    .slice(0, 8);

  const likelyTestGaps = production
    .filter((f) => f.materialLogic || f.contractChange || f.securityHit)
    .filter((f) => {
      if (testPaths.length === 0) return true;
      const stem = f.path
        .replace(/\\/g, "/")
        .split("/")
        .pop()
        ?.replace(/\.[^.]+$/, "")
        .toLowerCase();
      if (!stem) return true;
      return !testPaths.some((t) => t.toLowerCase().includes(stem));
    })
    .map((f) => f.path)
    .slice(0, 8);

  const contractChangeHints = production
    .filter((f) => f.contractChange)
    .map((f) => f.path)
    .slice(0, 8);

  const prioritizedPaths = scored.map((f) => f.path).slice(0, 12);
  const overallRisk = overallRiskFrom(scored);

  const bullets: string[] = [
    `- Overall risk (heuristic): ${overallRisk}`,
    `- Changed files considered: ${scored.length} (tests: ${testPaths.length})`,
  ];
  if (securityHotspots.length > 0) {
    bullets.push(
      `- Security/auth hotspots — review first: ${securityHotspots.join(", ")}`,
    );
  }
  if (contractChangeHints.length > 0) {
    bullets.push(
      `- Possible public/contract changes (export/extends/implements/signature): ${contractChangeHints.join(", ")}`,
    );
  }
  if (likelyTestGaps.length > 0) {
    bullets.push(
      `- Likely test gaps (material change, no matching test path in this MR): ${likelyTestGaps.join(", ")}`,
    );
  }
  if (prioritizedPaths.length > 0) {
    bullets.push(
      `- Review order (highest risk first): ${prioritizedPaths.join(" → ")}`,
    );
  }
  if (
    securityHotspots.length === 0 &&
    contractChangeHints.length === 0 &&
    likelyTestGaps.length === 0
  ) {
    bullets.push(
      "- No strong heuristic hotspots; still review added lines for correctness and KB rule violations.",
    );
  }
  bullets.push(
    "- Use these hints only as priority signals. Every finding still needs evidence on a `+` line.",
  );

  return {
    overallRisk,
    securityHotspots,
    likelyTestGaps,
    contractChangeHints,
    prioritizedPaths,
    guidanceText: bullets.join("\n"),
  };
}

/** Format guidance for the user prompt (empty string when nothing useful). */
export function formatReviewGuidanceForPrompt(
  guidance: ReviewGuidance | null | undefined,
): string {
  if (guidance === null || guidance === undefined) {
    return "";
  }
  return guidance.guidanceText;
}

/** Re-score already-built chunks (e.g. after truncation) for display/tests. */
export function prioritizeChunks(
  chunks: readonly AiDiffChunk[],
): AiDiffChunk[] {
  const asFiles: FilteredDiffFile[] = chunks.map((chunk) => ({
    path: chunk.path,
    language: chunk.language,
    diff: chunk.diff,
    excluded: false,
    excludeReason: null,
  }));
  return prioritizeDiffFiles(asFiles).map((file) => ({
    path: file.path,
    language: file.language,
    diff: file.diff,
  }));
}
