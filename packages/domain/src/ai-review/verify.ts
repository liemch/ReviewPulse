/**
 * Generic second-pass verification of candidate findings.
 *
 * Instead of encoding one heuristic per false-positive class, we re-ask the
 * model to fact-check each finding against the code it cites. The bar is
 * deliberately keep-biased: a rejection must name one of a fixed set of
 * reasons, so an uncertain or lazy verifier cannot silently empty the panel.
 * Failures fail open: an unavailable or malformed verification removes nothing.
 */

import type { AiDiffChunk, AiVerificationVerdict } from "@reviewpulse/ai-provider";

import type { ValidatedFinding } from "./schema.js";

/** Findings beyond this are kept unverified; bounds prompt size and latency. */
export const MAX_VERIFIED_FINDINGS = 25;

const MAX_DIFF_CHARS_PER_FILE = 6_000;

/**
 * A rejection counts only when tagged with one of these. Free-text doubt
 * ("might be fine", "cannot confirm") is not grounds to drop a finding.
 */
export const VERIFICATION_REJECT_CODES = [
  "already_handled",
  "fix_already_present",
  "wrong_claim",
  "duplicate",
  "cosmetic",
  "not_in_diff",
] as const;

export type VerificationRejectCode =
  (typeof VERIFICATION_REJECT_CODES)[number];

export function buildVerificationSystemPrompt(): string {
  return [
    "You are a code-review fact-checker. Another model produced draft findings for a merge request.",
    "Your job is to remove demonstrably false findings — not to re-judge whether an issue is worth reporting.",
    "Judge from the diff provided. Keep the finding unless you can point to concrete evidence that it is wrong.",
    "",
    "Default answer is valid=true. If you are unsure, answer valid=true.",
    "",
    "Answer valid=false ONLY when one of these codes clearly applies, and put the code first in `reason`:",
    "- already_handled: the check, guard, validation, or error handling the finding says is missing is visibly present in the cited code.",
    "- fix_already_present: the suggested fix is already implemented in the cited code, or equals it apart from formatting.",
    "- wrong_claim: the cited code plainly does not do what the finding says it does.",
    "- duplicate: an earlier finding in this list already reports the same issue. Keep the first, reject the later one.",
    "- cosmetic: the issue is purely whitespace, indentation, quotes, semicolons, import order, or naming taste.",
    "- not_in_diff: the cited lines are not lines added by this merge request.",
    "",
    "Never reject because you lack surrounding context, cannot see the full file, or think the impact is small.",
    "A finding about a plausible runtime risk, missing test, or business-rule violation stays valid=true.",
    "",
    'Return ONLY JSON: {"verdicts":[{"id":1,"valid":true},{"id":2,"valid":false,"reason":"already_handled: line already uses ?."}]}',
    "Include exactly one verdict per finding id. reason must be under 200 characters.",
  ].join("\n");
}

export function buildVerificationUserPrompt(input: {
  readonly findings: readonly ValidatedFinding[];
  readonly chunks: readonly AiDiffChunk[];
}): string {
  const citedFiles = new Set(input.findings.map((finding) => finding.file));
  const diffBlock = input.chunks
    .filter((chunk) => citedFiles.has(chunk.path))
    .map(
      (chunk) =>
        `FILE: ${chunk.path}\n${chunk.diff.slice(0, MAX_DIFF_CHARS_PER_FILE)}`,
    )
    .join("\n\n====\n\n");

  const findingsBlock = input.findings
    .map((finding, index) =>
      [
        `[${index + 1}] file=${finding.file} lines=${finding.lineStart}-${finding.lineEnd} severity=${finding.severity} category=${finding.category}`,
        `evidence: ${finding.evidence}`,
        `claim: ${finding.explanation}`,
        `suggested_fix: ${finding.suggestion}`,
      ].join("\n"),
    )
    .join("\n\n");

  return [
    "DIFF:",
    diffBlock.length > 0 ? diffBlock : "(no diff available)",
    "",
    "FINDINGS TO VERIFY:",
    findingsBlock,
    "",
    "Return one verdict per finding id, JSON only.",
  ].join("\n");
}

/** A rejection is honoured only when it names a known reject code. */
export function isActionableRejection(verdict: AiVerificationVerdict): boolean {
  if (verdict.valid) {
    return false;
  }
  const reason = verdict.reason?.trim().toLowerCase() ?? "";
  return VERIFICATION_REJECT_CODES.some((code) => reason.startsWith(code));
}

/**
 * Keep a finding when the verifier says valid, returned no verdict for that id,
 * or rejected it without naming a reject code. Fail open rather than silently
 * emptying the review panel.
 */
export function applyVerificationVerdicts<T>(
  findings: readonly T[],
  verdicts: readonly AiVerificationVerdict[],
): T[] {
  const rejected = new Set(
    verdicts.filter(isActionableRejection).map((verdict) => verdict.id),
  );
  return findings.filter((_, index) => !rejected.has(index + 1));
}
