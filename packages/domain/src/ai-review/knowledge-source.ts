/**
 * Knowledge source path policies — authoritative docs only for MVP index.
 */

export type KnowledgeType = "authoritative" | "repository_context";

const AUTHORITATIVE_PREFIXES = [
  "docs/",
  "doc/",
  "adr/",
  "architecture/",
  ".reviewpulse/",
] as const;

const AUTHORITATIVE_EXACT = new Set([
  "readme.md",
  "agents.md",
  "claude.md",
  "security.md",
  "contributing.md",
  "architecture.md",
  "api.md",
  "coding-standards.md",
  "conventions.md",
]);

const AUTHORITATIVE_NAME_HINTS = [
  /architecture/i,
  /security/i,
  /adr/i,
  /api.?contract/i,
  /coding.?standard/i,
  /convention/i,
  /guideline/i,
  /spec/i,
];

export function isKnowledgeCandidatePath(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  const lower = normalized.toLowerCase();
  if (!/\.(md|txt|rst|adoc)$/i.test(lower)) {
    return false;
  }
  if (shouldExcludeKnowledgePath(lower)) {
    return false;
  }
  const base = lower.split("/").pop() ?? lower;
  if (AUTHORITATIVE_EXACT.has(base)) {
    return true;
  }
  if (AUTHORITATIVE_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return true;
  }
  return AUTHORITATIVE_NAME_HINTS.some((hint) => hint.test(lower));
}

export function classifyKnowledgeType(path: string): KnowledgeType {
  const lower = path.replace(/\\/g, "/").toLowerCase();
  const base = lower.split("/").pop() ?? lower;
  if (
    AUTHORITATIVE_EXACT.has(base) ||
    lower.startsWith("docs/") ||
    lower.startsWith("doc/") ||
    lower.startsWith("adr/") ||
    lower.startsWith("architecture/") ||
    /security|adr|spec|contract|standard|convention|guideline/.test(lower)
  ) {
    return "authoritative";
  }
  return "repository_context";
}

function shouldExcludeKnowledgePath(lower: string): boolean {
  return (
    lower.includes("node_modules/") ||
    lower.includes("/vendor/") ||
    lower.includes("/dist/") ||
    lower.includes("/.git/") ||
    lower.includes("/secrets/") ||
    lower.includes("/.secrets/")
  );
}

export function chunkMarkdownByHeading(
  content: string,
  sourcePath: string,
  maxChunkChars: number,
): { title: string; content: string }[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const sections: { title: string; body: string[] }[] = [];
  let currentTitle = sourcePath.split("/").pop() ?? sourcePath;
  let currentBody: string[] = [];

  const flush = (): void => {
    const text = currentBody.join("\n").trim();
    if (text.length > 0) {
      sections.push({ title: currentTitle, body: currentBody });
    }
    currentBody = [];
  };

  for (const line of lines) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      currentTitle = heading[2]!.trim();
      currentBody = [line];
      continue;
    }
    currentBody.push(line);
  }
  flush();

  const chunks: { title: string; content: string }[] = [];
  for (const section of sections) {
    const full = section.body.join("\n").trim();
    if (full.length <= maxChunkChars) {
      chunks.push({ title: section.title, content: full });
      continue;
    }
    for (let offset = 0; offset < full.length; offset += maxChunkChars) {
      chunks.push({
        title: section.title,
        content: full.slice(offset, offset + maxChunkChars),
      });
    }
  }
  return chunks;
}
