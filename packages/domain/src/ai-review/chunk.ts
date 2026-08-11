/** Chunk filtered diffs under a hard byte budget. */

import type { AiDiffChunk } from "@reviewpulse/ai-provider";

import type { FilteredDiffFile } from "./types.js";

export function chunkFilteredDiffs(
  files: readonly FilteredDiffFile[],
  maxInputBytes: number,
): { chunks: AiDiffChunk[]; truncated: boolean } {
  const chunks: AiDiffChunk[] = [];
  let used = 0;
  let truncated = false;

  for (const file of files) {
    if (file.excluded || file.diff.trim().length === 0) {
      continue;
    }
    const overhead = Buffer.byteLength(file.path, "utf8") + 16;
    const available = maxInputBytes - used - overhead;
    if (available <= 0) {
      truncated = true;
      break;
    }
    const bytes = Buffer.from(file.diff, "utf8");
    if (bytes.length <= available) {
      chunks.push({
        path: file.path,
        language: file.language,
        diff: file.diff,
      });
      used += overhead + bytes.length;
      continue;
    }
    truncated = true;
    const sliced = bytes.subarray(0, available).toString("utf8");
    if (sliced.trim().length > 0) {
      chunks.push({
        path: file.path,
        language: file.language,
        diff: `${sliced}\n…[truncated]`,
      });
      used = maxInputBytes;
    }
    break;
  }

  return { chunks, truncated };
}
