/**
 * Keyword / path-prefix knowledge retrieval with authoritative priority.
 */

import type { PrismaClient } from "@reviewpulse/db";

import type { KnowledgeChunkView } from "./types.js";

/** Path/word noise that matches almost every doc and would dilute the search. */
const GENERIC_TERMS = new Set([
  "src",
  "app",
  "apps",
  "lib",
  "libs",
  "index",
  "page",
  "pages",
  "component",
  "components",
  "util",
  "utils",
  "test",
  "tests",
  "type",
  "types",
  "const",
  "config",
  "style",
  "styles",
  "main",
  "packages",
  "server",
  "client",
  "http",
  "https",
  "json",
  "the",
  "and",
  "for",
  "with",
  "fix",
  "feat",
  "chore",
  "update",
]);

/** Split an identifier or path segment into searchable words. */
function splitWords(raw: string): string[] {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 0);
}

/**
 * Terms describing what the MR touches. File and directory names carry the
 * feature vocabulary (`AssignProfessionalUnitAction` → assign, professional,
 * unit), which is what links a diff to the KB doc that governs it.
 */
export function buildSearchTerms(
  input: {
    readonly changedPaths: readonly string[];
    readonly mrTitle: string;
    readonly mrDescription: string | null;
  },
  limit = 12,
): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string): void => {
    const term = raw.toLowerCase().trim();
    if (term.length < 4 || GENERIC_TERMS.has(term) || seen.has(term)) {
      return;
    }
    seen.add(term);
    ordered.push(term);
  };

  for (const path of input.changedPaths) {
    const segments = path.replace(/\\/g, "/").split("/");
    const file = (segments.pop() ?? "").replace(/\.[^.]+$/, "");
    for (const word of splitWords(file)) {
      push(word);
    }
    for (const segment of segments.reverse()) {
      for (const word of splitWords(segment)) {
        push(word);
      }
    }
  }
  for (const word of splitWords(
    `${input.mrTitle} ${input.mrDescription ?? ""}`,
  )) {
    push(word);
  }

  return ordered.slice(0, limit);
}

/** Sections that state rules the diff can actually violate. */
const RULE_SECTION =
  /(actor|role|quyền|phân quyền|permission|business rule|quy tắc|ràng buộc|validation|validate|constraint|policy|main flow|luồng|data schema|api|contract|security|edge case)/i;

/** Sections that carry no reviewable rule and only burn prompt budget. */
const BOILERPLATE_SECTION =
  /(changelog|dependencies|links|template|glossary|table of contents|mục lục|open question)/i;

/**
 * A document's own heading chunk is scan metadata (source commit, coverage),
 * not guidance, yet it matches every term in the document title.
 */
function isDocumentHeader(content: string): boolean {
  return /(^|\n)\s*(<!--\s*BEGIN|>\s*Source Commit:|>\s*Scan Coverage:)/i.test(
    content.slice(0, 400),
  );
}

function sectionPrior(title: string, content: string): number {
  let prior = 0;
  if (RULE_SECTION.test(title)) {
    prior += 18;
  }
  if (BOILERPLATE_SECTION.test(title)) {
    prior -= 25;
  }
  if (content.length > 0 && isDocumentHeader(content)) {
    prior -= 20;
  }
  return prior;
}

/**
 * Relevance dominates: the authoritative bonus only breaks ties between docs
 * that match the diff equally well, otherwise generic project docs outrank the
 * feature doc that actually governs the changed code.
 */
function scoreChunk(input: {
  readonly chunk: {
    sourcePath: string;
    title: string;
    content: string;
    knowledgeType: string;
  };
  readonly changedPaths: readonly string[];
  readonly queryTokens: readonly string[];
}): number {
  let score =
    (input.chunk.knowledgeType === "authoritative" ? 20 : 0) +
    sectionPrior(input.chunk.title, input.chunk.content);
  const pathLower = input.chunk.sourcePath.toLowerCase();
  const titleLower = input.chunk.title.toLowerCase();
  const contentLower = input.chunk.content.toLowerCase();

  for (const changed of input.changedPaths) {
    const parts = changed.toLowerCase().split("/");
    const modulePrefix = parts.slice(0, -1).join("/");
    if (modulePrefix.length > 0 && pathLower.includes(modulePrefix)) {
      score += 40;
    }
  }

  for (const token of input.queryTokens) {
    if (pathLower.includes(token)) {
      score += 12;
    }
    if (titleLower.includes(token)) {
      score += 8;
    }
    if (contentLower.includes(token)) {
      score += 3;
    }
  }

  return score;
}

const HEAD_SCAN_TAKE = 5_000;
const HYDRATE_TAKE = 60;
const BODY_MATCH_BONUS = 15;
const SCORING_TERM_LIMIT = 20;
const MAX_CHUNKS_PER_FILE = 3;

const CANDIDATE_SELECT = {
  id: true,
  sourcePath: true,
  title: true,
  content: true,
  knowledgeType: true,
} as const;

type CandidateRow = {
  readonly id: string;
  readonly sourcePath: string;
  readonly title: string;
  readonly content: string;
  readonly knowledgeType: KnowledgeChunkView["knowledgeType"];
};

export class ProjectKnowledgeRetriever {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly maxChunks: number,
    private readonly maxChars: number,
    private readonly perChunkChars: number,
  ) {}

  async retrieve(input: {
    readonly gitlabInstanceId: string;
    readonly gitlabProjectId: string;
    readonly changedPaths: readonly string[];
    readonly mrTitle: string;
    readonly mrDescription: string | null;
  }): Promise<KnowledgeChunkView[]> {
    const rows = await this.loadCandidates(input);
    const queryTokens = buildSearchTerms(input, SCORING_TERM_LIMIT);

    const ranked = rows
      .map((row) => ({
        row,
        score: scoreChunk({
          chunk: row,
          changedPaths: input.changedPaths,
          queryTokens,
        }),
      }))
      .sort((a, b) => b.score - a.score);

    // Cover more documents before spending the budget on one long document.
    const preferred: typeof ranked = [];
    const overflow: typeof ranked = [];
    const perFile = new Map<string, number>();
    for (const item of ranked) {
      const used = perFile.get(item.row.sourcePath) ?? 0;
      if (used < MAX_CHUNKS_PER_FILE) {
        perFile.set(item.row.sourcePath, used + 1);
        preferred.push(item);
      } else {
        overflow.push(item);
      }
    }

    const selected: KnowledgeChunkView[] = [];
    let chars = 0;
    for (const item of [...preferred, ...overflow]) {
      if (selected.length >= this.maxChunks || chars >= this.maxChars) {
        break;
      }
      const content = item.row.content.slice(
        0,
        Math.min(this.perChunkChars, this.maxChars - chars),
      );
      if (content.length === 0) {
        break;
      }
      selected.push({
        sourcePath: item.row.sourcePath,
        title: item.row.title,
        knowledgeType: item.row.knowledgeType,
        content,
      });
      chars += content.length;
    }
    return selected;
  }

  /**
   * Rank cheaply over the whole KB before paying for content: a truncated
   * candidate query hides whole documents from ranking, which is how an MR ends
   * up reviewed against unrelated docs.
   */
  private async loadCandidates(input: {
    readonly gitlabInstanceId: string;
    readonly gitlabProjectId: string;
    readonly changedPaths: readonly string[];
    readonly mrTitle: string;
    readonly mrDescription: string | null;
  }): Promise<CandidateRow[]> {
    const scope = {
      gitlabInstanceId: input.gitlabInstanceId,
      gitlabProjectId: input.gitlabProjectId,
    };
    const terms = buildSearchTerms(input);

    const heads = await this.prisma.projectKnowledgeChunk.findMany({
      where: scope,
      select: { id: true, sourcePath: true, title: true, knowledgeType: true },
      take: HEAD_SCAN_TAKE,
      orderBy: { sourcePath: "asc" },
    });

    const bodyMatched = new Set(
      terms.length === 0
        ? []
        : (
            await this.prisma.projectKnowledgeChunk.findMany({
              where: {
                ...scope,
                OR: terms.map((term) => ({
                  content: { contains: term, mode: "insensitive" as const },
                })),
              },
              select: { id: true },
              take: HEAD_SCAN_TAKE,
            })
          ).map((row) => row.id),
    );

    const shortlist = heads
      .map((head) => ({
        head,
        score:
          scoreChunk({
            chunk: { ...head, content: "" },
            changedPaths: input.changedPaths,
            queryTokens: terms,
          }) + (bodyMatched.has(head.id) ? BODY_MATCH_BONUS : 0),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, HYDRATE_TAKE)
      .map((item) => item.head.id);

    return await this.prisma.projectKnowledgeChunk.findMany({
      where: { id: { in: shortlist } },
      select: CANDIDATE_SELECT,
    });
  }
}

export { scoreChunk as scoreKnowledgeChunkForTests };
