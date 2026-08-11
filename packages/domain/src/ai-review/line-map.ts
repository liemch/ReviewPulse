/** Build line maps from unified diffs and drop invalid finding positions. */

import type { DiffLineMap } from "./types.js";
import type { ValidatedFinding } from "./schema.js";

/**
 * Parse unified diff hunks and collect only added new-file line numbers.
 * Context lines are deliberately excluded: the model may read them to
 * understand a change, but must never report a finding against unchanged code.
 */
export function buildDiffLineMap(
  files: readonly { path: string; diff: string }[],
): DiffLineMap {
  const map: DiffLineMap = new Map();
  for (const file of files) {
    const lines = new Set<number>();
    let newLine = 0;
    for (const raw of file.diff.split(/\r?\n/)) {
      if (raw.startsWith("@@")) {
        const match = /@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(raw);
        if (match?.[1]) {
          newLine = Number.parseInt(match[1], 10);
        }
        continue;
      }
      if (raw.startsWith("---") || raw.startsWith("+++") || raw.startsWith("\\")) {
        continue;
      }
      if (raw.startsWith("-")) {
        continue;
      }
      if (raw.startsWith("+")) {
        if (newLine > 0) {
          lines.add(newLine);
          newLine += 1;
        }
        continue;
      }
      if (raw.startsWith(" ")) {
        if (newLine > 0) {
          newLine += 1;
        }
      }
    }
    if (lines.size > 0) {
      map.set(file.path, lines);
    }
  }
  return map;
}

/**
 * Keep only findings that touch a line added by this MR, and clamp the reported
 * range to those lines. Requiring every line in the range to be added would
 * throw away valid findings whose range spans a context line.
 */
export function filterValidLineFindings(
  findings: readonly ValidatedFinding[],
  lineMap: DiffLineMap,
  allowedPaths: ReadonlySet<string>,
): ValidatedFinding[] {
  const kept: ValidatedFinding[] = [];
  for (const finding of findings) {
    if (!allowedPaths.has(finding.file)) {
      continue;
    }
    const lines = lineMap.get(finding.file);
    if (!lines) {
      continue;
    }
    let start: number | null = null;
    let end: number | null = null;
    for (const line of lines) {
      if (line < finding.lineStart || line > finding.lineEnd) {
        continue;
      }
      if (start === null || line < start) {
        start = line;
      }
      if (end === null || line > end) {
        end = line;
      }
    }
    if (start === null || end === null) {
      continue;
    }
    kept.push(
      start === finding.lineStart && end === finding.lineEnd
        ? finding
        : { ...finding, lineStart: start, lineEnd: end },
    );
  }
  return kept;
}
