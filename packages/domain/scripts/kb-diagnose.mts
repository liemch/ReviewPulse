/**
 * KB grounding diagnostic — re-indexes the linked KB repo for one MR and prints
 * which knowledge chunks the retriever would send to the model.
 *
 * Usage (from repo root):
 *   KB_PROJECT_ID=11168 KB_MR_IID=613 node --import tsx packages/domain/scripts/kb-diagnose.mts
 *
 * Without env vars it uses the most recent AI review run.
 */
import { loadMonorepoEnv } from "@reviewpulse/db/load-env";

loadMonorepoEnv();

import { loadAiProviderConfig } from "@reviewpulse/ai-provider";
import { getPrisma } from "@reviewpulse/db";
import {
  createGitLabAllowlist,
  createGitLabReadClient,
  createPatAuthAdapter,
  createSsrfGuard,
} from "@reviewpulse/gitlab-client";
import {
  AllowlistAdminService,
  createDefaultCredentialProvider,
  LiveProjectAccessService,
  MrWorkspaceService,
  ProjectKnowledgeIndexer,
  ProjectKnowledgeRetriever,
} from "@reviewpulse/domain";

async function main(): Promise<void> {
  const prisma = getPrisma();
  const config = loadAiProviderConfig(process.env);

  const latestRun = await prisma.aiReviewRun.findFirst({
    orderBy: { createdAt: "desc" },
  });
  const gitlabProjectId = process.env.KB_PROJECT_ID ?? latestRun?.gitlabProjectId;
  const mrIid = Number(process.env.KB_MR_IID ?? latestRun?.mrIid ?? 0);
  const gitlabInstanceId =
    process.env.KB_INSTANCE_ID ?? latestRun?.gitlabInstanceId;
  const userId = process.env.KB_USER_ID ?? latestRun?.actorUserId;

  if (!gitlabProjectId || !gitlabInstanceId || !userId || mrIid <= 0) {
    throw new Error(
      "Need KB_PROJECT_ID / KB_MR_IID / KB_INSTANCE_ID / KB_USER_ID or at least one prior AI review run",
    );
  }

  const knowledgeProjectId = await new AllowlistAdminService(
    prisma,
  ).resolveKnowledgeProjectId(gitlabInstanceId, gitlabProjectId);

  console.log("=== TARGET ===");
  console.log(`codeProject=${gitlabProjectId} mrIid=!${mrIid}`);
  console.log(
    `knowledgeProject=${knowledgeProjectId} (${knowledgeProjectId === gitlabProjectId ? "own docs" : "linked KB repo"})`,
  );

  const connection = await prisma.gitLabConnection.findFirstOrThrow({
    where: { userId, gitlabInstanceId, status: "active" },
    include: { instance: true },
  });
  const credentials = createDefaultCredentialProvider(prisma);
  const pat = await credentials.getAccessToken(connection.id);
  const client = createGitLabReadClient({
    instance: {
      instanceId: connection.gitlabInstanceId,
      baseUrlNormalized: connection.instance.baseUrlNormalized,
    },
    auth: createPatAuthAdapter(() => pat),
    ssrf: createSsrfGuard({
      allowlist: createGitLabAllowlist([
        {
          url: connection.instance.baseUrlNormalized,
          internal: connection.instance.internal,
        },
      ]),
    }),
  });

  const indexed = await new ProjectKnowledgeIndexer(
    prisma,
    config.kbPerChunkChars,
  ).ensureIndexed({ client, gitlabInstanceId, gitlabProjectId: knowledgeProjectId });

  console.log("=== INDEX ===");
  console.log(
    `revision=${indexed.revisionSha.slice(0, 12)} chunks=${indexed.chunkCount} refreshed=${indexed.refreshed}`,
  );
  const overRedacted = await prisma.projectKnowledgeChunk.count({
    where: {
      gitlabInstanceId,
      gitlabProjectId: knowledgeProjectId,
      content: { contains: "[REDACTED_ENTROPY]" },
    },
  });
  console.log(`chunks_with_redacted_entropy=${overRedacted}`);

  const workspace = new MrWorkspaceService(
    prisma,
    new LiveProjectAccessService(prisma, credentials),
    credentials,
  );
  const detail = await workspace.getDetail(userId, {
    gitlabInstanceId,
    gitlabProjectId,
    iid: mrIid,
  });
  if ("kind" in detail) {
    throw new Error(`MR not readable: ${detail.kind}`);
  }

  const changedPaths = detail.diffs.map(
    (diff) => diff.newPath ?? diff.oldPath ?? "(unknown)",
  );
  const knowledge = await new ProjectKnowledgeRetriever(
    prisma,
    config.kbMaxChunks,
    config.kbMaxChars,
    config.kbPerChunkChars,
  ).retrieve({
    gitlabInstanceId,
    gitlabProjectId: knowledgeProjectId,
    changedPaths,
    mrTitle: detail.mr.title,
    mrDescription: detail.mr.description,
  });

  console.log("=== RETRIEVED FOR THIS MR ===");
  console.log(`mr_title=${detail.mr.title.slice(0, 120)}`);
  console.log(`changed_paths=${changedPaths.length}`);
  for (const path of changedPaths.slice(0, 10)) {
    console.log(`  - ${path}`);
  }
  console.log(`knowledge_chunks=${knowledge.length}`);
  for (const chunk of knowledge) {
    console.log(
      `  [${chunk.knowledgeType}] ${chunk.sourcePath} — ${chunk.title.slice(0, 80)} (${chunk.content.length} chars)`,
    );
  }

  await prisma.$disconnect();
}

main().catch(async (error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("KB_DIAGNOSE_FAILED:", message.replace(/glpat-[A-Za-z0-9_-]+/gi, "[REDACTED_PAT]"));
  try {
    const { getPrisma } = await import("@reviewpulse/db");
    await getPrisma().$disconnect();
  } catch {
    // ignore
  }
  process.exit(1);
});
