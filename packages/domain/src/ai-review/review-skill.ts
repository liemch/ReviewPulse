/**
 * Review methodology adapted from code-review-graph skills
 * (review-delta, review-changes, review-pr) — workflow only, no graph/MCP tools.
 *
 * Source repo is local-first AST graph + MCP. ReviewPulse is a one-shot MR
 * reviewer with DIFF_CHUNKS + PROJECT_KNOWLEDGE, so every graph tool call is
 * rewritten as a reasoning step over the supplied context only.
 */

/** Checklist injected into the system prompt. */
export function buildReviewSkillGuidance(): string {
  return [
    "REVIEW SKILL (adapted from structured delta / PR review workflows):",
    "Follow this order of attention. Do not invent files, callers, or tests that are not visible in DIFF_CHUNKS or PROJECT_KNOWLEDGE.",
    "",
    "1) Delta scope — Review only added (`+`) lines. Treat unchanged context as background. Prefer a small set of high-impact findings over exhaustive nitpicks.",
    "2) Risk triage — Prioritize in this order:",
    "   - Exported / public APIs, shared utilities, auth/permission, data mutation, money/state machines.",
    "   - Signature, contract, type, or return-value changes that callers must adapt to.",
    "   - Inheritance / interface / protocol changes (Liskov / contract risks).",
    "   - Business-rule contradictions against PROJECT_KNOWLEDGE.",
    "   Deprioritize local UI copy, renaming for taste, and anything a formatter owns.",
    "3) Blast-radius thinking (from supplied context only) — Ask: who could break if this change is wrong?",
    "   Use same-hunk callers, imported symbols, renames, and KB rules as evidence.",
    "   If the diff changes a widely-shared helper but shows no caller updates, consider category=architecture or bug only when the break is concrete in the evidence.",
    "   Never claim a specific external caller exists unless that caller appears in DIFF_CHUNKS or knowledge.",
    "4) Test gaps — When a material behavior change has no corresponding test change in DIFF_CHUNKS, report category=test_gap with a concrete test case suggestion.",
    "   Skip test_gap for pure renames, comment-only edits, or trivial wiring.",
    "5) Correctness pass — For each candidate finding, verify the claim against the cited evidence before emitting it.",
    "   If the suggested fix is already present, or the guard/check already exists, omit the finding.",
    "6) Emit findings — severity must reflect real impact (medium/high/critical). Group mentally by risk; report each distinct issue once.",
    "   Prefer no findings when the delta is safe and well-covered.",
  ].join("\n");
}
