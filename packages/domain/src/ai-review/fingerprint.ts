/** Fingerprint + in-run dedupe. */

import { createHash } from "node:crypto";

import type { ValidatedFinding } from "./schema.js";

function normalizeSignature(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 400);
}

export function fingerprintFinding(input: {
  readonly gitlabInstanceId: string;
  readonly gitlabProjectId: string;
  readonly mrIid: number;
  readonly reviewedHeadSha: string;
  readonly finding: ValidatedFinding;
}): string {
  const payload = [
    input.gitlabInstanceId,
    input.gitlabProjectId,
    String(input.mrIid),
    input.reviewedHeadSha,
    input.finding.file,
    String(input.finding.lineStart),
    String(input.finding.lineEnd),
    input.finding.category,
    normalizeSignature(input.finding.explanation),
  ].join("\u0000");
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Identity of the *issue*, ignoring position. Models often repeat one remark
 * once per line, which the fingerprint cannot catch because it includes lines.
 */
function issueKey(finding: ValidatedFinding): string {
  return [
    finding.file,
    finding.category,
    normalizeSignature(finding.explanation),
    normalizeSignature(finding.suggestion),
  ].join("\u0000");
}

export function dedupeFindings(
  findings: readonly (ValidatedFinding & { fingerprint: string })[],
): (ValidatedFinding & { fingerprint: string })[] {
  const seen = new Set<string>();
  const issues = new Set<string>();
  const out: (ValidatedFinding & { fingerprint: string })[] = [];
  for (const finding of findings) {
    if (seen.has(finding.fingerprint)) {
      continue;
    }
    const key = issueKey(finding);
    if (issues.has(key)) {
      continue;
    }
    seen.add(finding.fingerprint);
    issues.add(key);
    out.push(finding);
  }
  return out;
}
