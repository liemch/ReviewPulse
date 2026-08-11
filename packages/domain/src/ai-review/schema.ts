/** Strict finding schema validation + grounding post-check. */

import type {
  AiFindingCategory,
  AiProviderFinding,
  AiSeverity,
} from "@reviewpulse/ai-provider";

import type { KnowledgeChunkView } from "./types.js";

const SEVERITIES = new Set<AiSeverity>([
  "low",
  "medium",
  "high",
  "critical",
]);

const CATEGORIES = new Set<AiFindingCategory>([
  "bug",
  "security",
  "test_gap",
  "architecture",
  "perf",
  "style",
  "other",
]);

export type ValidatedFinding = {
  readonly severity: AiSeverity;
  readonly category: AiFindingCategory;
  readonly file: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly confidence: number;
  readonly grounded: boolean;
  readonly knowledgeSource: string | null;
  readonly knowledgeTitle: string | null;
  readonly groundingSummary: string | null;
};

function asNonEmptyString(value: unknown, max = 8_000): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, max);
}

/**
 * Match a cited knowledge path against the chunks actually supplied. Models
 * often cite a doc correctly but with a different prefix, or cite its title,
 * so exact-only matching silently discards real grounding.
 */
export function resolveCitedKnowledge(
  cited: string,
  knowledge: readonly KnowledgeChunkView[],
): KnowledgeChunkView | null {
  const normalized = cited
    .replace(/\\/g, "/")
    .replace(/^\.?\//, "")
    .trim()
    .toLowerCase();
  if (normalized.length === 0) {
    return null;
  }

  const pathOf = (chunk: KnowledgeChunkView): string =>
    chunk.sourcePath.toLowerCase();

  const exact = knowledge.find((chunk) => pathOf(chunk) === normalized);
  if (exact !== undefined) {
    return exact;
  }

  const bySuffix = knowledge.filter(
    (chunk) =>
      pathOf(chunk).endsWith(`/${normalized}`) ||
      normalized.endsWith(`/${pathOf(chunk)}`),
  );
  if (bySuffix.length === 1) {
    return bySuffix[0] ?? null;
  }

  const citedBase = normalized.split("/").pop() ?? normalized;
  const byBasename = knowledge.filter(
    (chunk) => (pathOf(chunk).split("/").pop() ?? "") === citedBase,
  );
  if (byBasename.length === 1) {
    return byBasename[0] ?? null;
  }

  const byTitle = knowledge.filter(
    (chunk) => chunk.title.trim().toLowerCase() === normalized,
  );
  if (byTitle.length === 1) {
    return byTitle[0] ?? null;
  }

  return null;
}

function asPositiveInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  const n = Math.trunc(value);
  if (n < 1) {
    return null;
  }
  return n;
}

export function validateProviderFinding(
  raw: AiProviderFinding | Record<string, unknown>,
  knowledge: readonly KnowledgeChunkView[],
): ValidatedFinding | null {
  const severity = asNonEmptyString((raw as { severity?: unknown }).severity);
  const category = asNonEmptyString((raw as { category?: unknown }).category);
  const file = asNonEmptyString((raw as { file?: unknown }).file, 1_024);
  const lineStart = asPositiveInt(
    (raw as { line_start?: unknown }).line_start ??
      (raw as { lineStart?: unknown }).lineStart,
  );
  const lineEnd = asPositiveInt(
    (raw as { line_end?: unknown }).line_end ??
      (raw as { lineEnd?: unknown }).lineEnd,
  );
  const evidence = asNonEmptyString((raw as { evidence?: unknown }).evidence);
  const explanation = asNonEmptyString(
    (raw as { explanation?: unknown }).explanation,
  );
  const suggestion = asNonEmptyString(
    (raw as { suggestion?: unknown }).suggestion,
  );
  const confidenceRaw = (raw as { confidence?: unknown }).confidence;

  if (
    severity === null ||
    category === null ||
    file === null ||
    lineStart === null ||
    lineEnd === null ||
    evidence === null ||
    explanation === null ||
    suggestion === null ||
    typeof confidenceRaw !== "number" ||
    !Number.isFinite(confidenceRaw)
  ) {
    return null;
  }

  if (!SEVERITIES.has(severity as AiSeverity)) {
    return null;
  }
  if (!CATEGORIES.has(category as AiFindingCategory)) {
    return null;
  }
  if (lineEnd < lineStart) {
    return null;
  }

  const confidence = Math.min(1, Math.max(0, confidenceRaw));
  let grounded = (raw as { grounded?: unknown }).grounded === true;
  let knowledgeSource = asNonEmptyString(
    (raw as { knowledge_source?: unknown }).knowledge_source ??
      (raw as { knowledgeSource?: unknown }).knowledgeSource,
    1_024,
  );
  let knowledgeTitle = asNonEmptyString(
    (raw as { knowledge_title?: unknown }).knowledge_title ??
      (raw as { knowledgeTitle?: unknown }).knowledgeTitle,
    512,
  );
  let groundingSummary = asNonEmptyString(
    (raw as { grounding_summary?: unknown }).grounding_summary ??
      (raw as { groundingSummary?: unknown }).groundingSummary,
    2_000,
  );

  if (grounded) {
    const cited =
      knowledgeSource === null
        ? null
        : resolveCitedKnowledge(knowledgeSource, knowledge);
    if (cited === null) {
      grounded = false;
      knowledgeSource = null;
      knowledgeTitle = null;
      groundingSummary = null;
    } else {
      knowledgeSource = cited.sourcePath;
      knowledgeTitle = knowledgeTitle ?? cited.title;
    }
  } else {
    knowledgeSource = null;
    knowledgeTitle = null;
    groundingSummary = null;
  }

  return {
    severity: severity as AiSeverity,
    category: category as AiFindingCategory,
    file,
    lineStart,
    lineEnd,
    evidence,
    explanation,
    suggestion,
    confidence,
    grounded,
    knowledgeSource,
    knowledgeTitle,
    groundingSummary,
  };
}

export type ValidatedFindingBatch = {
  readonly findings: ValidatedFinding[];
  /** Findings the model claimed were grounded but cited an unusable source. */
  readonly groundingDropped: number;
};

/**
 * Product policy: the AI panel is for lead-level review, not formatter/linter
 * feedback. Enforce this after model output so prompt drift cannot reintroduce
 * cosmetic or explicitly low-impact findings.
 */
export function filterHighValueFindings(
  findings: readonly ValidatedFinding[],
): ValidatedFinding[] {
  return findings.filter(
    (finding) => finding.category !== "style" && finding.severity !== "low",
  );
}

function normalizeCodeSnippet(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

const MISSING_NULL_CLAIM =
  /(không|thiếu|missing|no)\s+(có\s+)?(kiểm\s*tra|check|guard).{0,40}(null|undefined)|null\s*(check|guard)|undefined\s*(check|guard)/i;

/**
 * Drop findings that contradict their own evidence — e.g. claim a missing null
 * check while the cited line already uses `?.` / `??`, or suggest a fix that is
 * already present in the evidence.
 */
export function isSelfContradictingFinding(
  finding: ValidatedFinding,
): boolean {
  const evidence = normalizeCodeSnippet(finding.evidence);
  const suggestion = normalizeCodeSnippet(finding.suggestion);
  const explanation = finding.explanation;

  if (evidence.length > 0 && suggestion.includes(evidence)) {
    return true;
  }
  if (
    evidence.length > 0 &&
    suggestion.length > 0 &&
    normalizeCodeSnippet(suggestion.replace(/^.*?ví dụ:\s*/i, "")) === evidence
  ) {
    return true;
  }

  const claimsMissingNull = MISSING_NULL_CLAIM.test(explanation);
  if (
    claimsMissingNull &&
    /(\?\.)|(\?\?)|\b(==|!=)\s*null\b|\b(==|!=)\s*undefined\b|\bif\s*\([^)]*\b(null|undefined)\b/.test(
      evidence,
    )
  ) {
    return true;
  }

  return false;
}

export function filterSelfContradictingFindings(
  findings: readonly ValidatedFinding[],
): ValidatedFinding[] {
  return findings.filter((finding) => !isSelfContradictingFinding(finding));
}

export function validateProviderFindings(
  findings: readonly AiProviderFinding[],
  knowledge: readonly KnowledgeChunkView[],
): ValidatedFindingBatch {
  const out: ValidatedFinding[] = [];
  let groundingDropped = 0;
  for (const finding of findings) {
    const validated = validateProviderFinding(finding, knowledge);
    if (validated === null) {
      continue;
    }
    if (
      (finding as { grounded?: unknown }).grounded === true &&
      !validated.grounded
    ) {
      groundingDropped += 1;
    }
    out.push(validated);
  }
  return { findings: out, groundingDropped };
}
