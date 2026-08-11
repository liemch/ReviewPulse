/**
 * Index project knowledge docs via acting-user GitLab reads into Postgres.
 */

import { createHash } from "node:crypto";

import type { PrismaClient } from "@reviewpulse/db";
import type { GitLabReadClient } from "@reviewpulse/gitlab-client";
import { drainPages } from "@reviewpulse/gitlab-client";

import { redactSecretContent } from "./filter.js";
import {
  chunkMarkdownByHeading,
  classifyKnowledgeType,
  isKnowledgeCandidatePath,
} from "./knowledge-source.js";

/**
 * Bump when indexing/redaction logic changes so cached chunks built by older
 * logic are rebuilt even though the KB repo revision is unchanged.
 */
export const KNOWLEDGE_INDEX_VERSION = 2;

/** Max KB files read per repo — bounded to keep indexing predictable. */
const MAX_KNOWLEDGE_FILES = 200;

export type KnowledgeIndexResult = {
  readonly revisionSha: string;
  readonly chunkCount: number;
  readonly refreshed: boolean;
};

/** Cache key stored in `revisionSha`: repo revision plus indexer version. */
export function knowledgeIndexKey(revisionSha: string): string {
  return `${revisionSha}~kb${KNOWLEDGE_INDEX_VERSION}`;
}

export class ProjectKnowledgeIndexer {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly perChunkChars: number,
  ) {}

  async ensureIndexed(input: {
    readonly client: GitLabReadClient;
    readonly gitlabInstanceId: string;
    readonly gitlabProjectId: string;
  }): Promise<KnowledgeIndexResult> {
    const project = await input.client.getProject(input.gitlabProjectId);
    const ref = project.defaultBranch ?? "HEAD";
    let revisionSha = ref;
    try {
      const branch = await input.client.getBranch(input.gitlabProjectId, ref);
      if (branch.commitId) {
        revisionSha = branch.commitId;
      }
    } catch {
      // Fall back to branch name if tip SHA cannot be resolved.
    }

    const indexKey = knowledgeIndexKey(revisionSha);
    const existing = await this.prisma.projectKnowledgeChunk.count({
      where: {
        gitlabInstanceId: input.gitlabInstanceId,
        gitlabProjectId: input.gitlabProjectId,
        revisionSha: indexKey,
      },
    });
    if (existing > 0) {
      return { revisionSha, chunkCount: existing, refreshed: false };
    }

    const tree = await drainPages(
      (page) =>
        input.client.listRepositoryTree(input.gitlabProjectId, {
          recursive: true,
          ref,
          page,
        }),
      { maxPages: 20, maxItems: 2_000, perPage: 100 },
    );

    const candidates = tree
      .filter((entry) => entry.type === "blob")
      .map((entry) => entry.path)
      .filter(isKnowledgeCandidatePath)
      .slice(0, MAX_KNOWLEDGE_FILES);

    const rows: {
      gitlabInstanceId: string;
      gitlabProjectId: string;
      sourcePath: string;
      title: string;
      knowledgeType: "authoritative" | "repository_context";
      content: string;
      contentHash: string;
      revisionSha: string;
    }[] = [];

    for (const path of candidates) {
      try {
        const file = await input.client.getRepositoryFile(
          input.gitlabProjectId,
          path,
          { ref },
        );
        if (file.size !== null && file.size > 200_000) {
          continue;
        }
        const knowledgeType = classifyKnowledgeType(path);
        const chunks = chunkMarkdownByHeading(
          redactSecretContent(file.content),
          path,
          this.perChunkChars,
        );
        for (const chunk of chunks) {
          const safeTitle = redactSecretContent(chunk.title).slice(0, 500);
          const safeContent = redactSecretContent(chunk.content);
          const contentHash = createHash("sha256")
            .update(`${path}\u0000${safeTitle}\u0000${safeContent}`)
            .digest("hex");
          rows.push({
            gitlabInstanceId: input.gitlabInstanceId,
            gitlabProjectId: input.gitlabProjectId,
            sourcePath: path,
            title: safeTitle,
            knowledgeType,
            content: safeContent,
            contentHash,
            revisionSha: indexKey,
          });
        }
      } catch {
        // Skip unreadable paths (permissions / binary) without failing the run.
      }
    }

    await this.prisma.projectKnowledgeChunk.deleteMany({
      where: {
        gitlabInstanceId: input.gitlabInstanceId,
        gitlabProjectId: input.gitlabProjectId,
      },
    });

    if (rows.length > 0) {
      await this.prisma.projectKnowledgeChunk.createMany({
        data: rows,
        skipDuplicates: true,
      });
    }

    return {
      revisionSha,
      chunkCount: rows.length,
      refreshed: true,
    };
  }
}
