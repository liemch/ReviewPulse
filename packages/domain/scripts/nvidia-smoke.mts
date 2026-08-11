/**
 * Local NVIDIA smoke for M3 — never prints API keys or full provider payloads.
 *
 * Usage (from repo root):
 *   node --import tsx packages/domain/scripts/nvidia-smoke.mts
 */
import { loadMonorepoEnv } from "@reviewpulse/db/load-env";

loadMonorepoEnv();

import {
  createAiReviewProvider,
  loadAiProviderConfig,
  maskProxyUrlForLog,
  resolveAiHttpsProxyUrl,
} from "@reviewpulse/ai-provider";
import { getPrisma } from "@reviewpulse/db";
import {
  AiReviewService,
  createDefaultCredentialProvider,
  LiveProjectAccessService,
  MrWorkspaceService,
} from "@reviewpulse/domain";

function mask(value: string | undefined): string {
  if (!value) return "(missing)";
  if (value.length <= 8) return "[set]";
  return `${value.slice(0, 4)}…(${value.length} chars)`;
}

async function main(): Promise<void> {
  const env = process.env;
  const config = loadAiProviderConfig(env);
  const proxyUrl = resolveAiHttpsProxyUrl(env);
  console.log("=== NVIDIA SMOKE CONFIG (safe) ===");
  console.log(`provider=${config.provider}`);
  console.log(`baseUrl=${config.baseUrl}`);
  console.log(`model=${config.model}`);
  console.log(`apiKey=${mask(config.apiKey ?? undefined)}`);
  console.log(`timeoutMs=${config.timeoutMs}`);
  console.log(
    `proxy=${proxyUrl ? maskProxyUrlForLog(proxyUrl) : "(none — set AI_HTTPS_PROXY if corporate network)"}`,
  );

  if (config.provider !== "nvidia") {
    throw new Error(`Expected AI_PROVIDER=nvidia, got ${config.provider}`);
  }

  const prisma = getPrisma();
  const credentials = createDefaultCredentialProvider(prisma);
  const projects = new LiveProjectAccessService(prisma, credentials);
  const workspace = new MrWorkspaceService(prisma, projects, credentials);
  const provider = createAiReviewProvider(env, config);
  const audits: Array<Record<string, unknown>> = [];
  const ai = new AiReviewService(
    prisma,
    projects,
    credentials,
    provider,
    config,
    {
      async write(action, actorUserId, meta) {
        audits.push({ action, actorUserId, ...meta });
      },
    },
  );

  const enables = await prisma.userProjectEnable.findMany({
    take: 50,
    orderBy: { enabledAt: "desc" },
  });
  if (enables.length === 0) {
    throw new Error("No user_project_enables rows — enable a project in Settings first");
  }

  let connection = null as Awaited<
    ReturnType<typeof prisma.gitLabConnection.findFirst>
  >;
  let target = enables[0]!;
  for (const row of enables) {
    const conn = await prisma.gitLabConnection.findFirst({
      where: {
        userId: row.userId,
        gitlabInstanceId: row.gitlabInstanceId,
        status: "active",
      },
    });
    if (conn) {
      connection = conn;
      target = row;
      break;
    }
  }
  if (!connection) {
    throw new Error("No active GitLab connection for an enabled project");
  }

  // Prefer already-enabled AI project for same user/instance when available.
  for (const row of enables) {
    if (row.userId !== connection.userId) continue;
    if (row.gitlabInstanceId !== connection.gitlabInstanceId) continue;
    const allow = await prisma.reviewPulseProjectAllowlist.findUnique({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: row.gitlabInstanceId,
          gitlabProjectId: row.gitlabProjectId,
        },
      },
    });
    if (allow?.aiEnabled) {
      target = row;
      break;
    }
  }

  const allowlist = await prisma.reviewPulseProjectAllowlist.findUniqueOrThrow({
    where: {
      gitlabInstanceId_gitlabProjectId: {
        gitlabInstanceId: target.gitlabInstanceId,
        gitlabProjectId: target.gitlabProjectId,
      },
    },
  });

  if (!allowlist.aiEnabled) {
    await prisma.reviewPulseProjectAllowlist.update({
      where: { id: allowlist.id },
      data: { aiEnabled: true },
    });
    console.log(
      `Enabled ai_enabled for project ${allowlist.pathWithNamespace ?? allowlist.gitlabProjectId}`,
    );
  }

  const mrsOpened = await workspace.list(connection.userId, {
    gitlabInstanceId: target.gitlabInstanceId,
    gitlabProjectId: target.gitlabProjectId,
    state: "opened",
    maxProjects: 1,
    perProjectPageSize: 10,
  });
  let mrs = mrsOpened;
  if (mrs.length === 0) {
    // Fall back to recently updated MRs of any state for smoke.
    mrs = await workspace.list(connection.userId, {
      gitlabInstanceId: target.gitlabInstanceId,
      gitlabProjectId: target.gitlabProjectId,
      state: "all",
      maxProjects: 1,
      perProjectPageSize: 10,
    });
  }

  // If still empty, try other enabled projects for this user/instance.
  if (mrs.length === 0) {
    const siblings = await prisma.userProjectEnable.findMany({
      where: {
        userId: connection.userId,
        gitlabInstanceId: connection.gitlabInstanceId,
      },
    });
    for (const sibling of siblings) {
      if (sibling.gitlabProjectId === target.gitlabProjectId) continue;
      await prisma.reviewPulseProjectAllowlist.updateMany({
        where: {
          gitlabInstanceId: sibling.gitlabInstanceId,
          gitlabProjectId: sibling.gitlabProjectId,
        },
        data: { aiEnabled: true },
      });
      const candidate = await workspace.list(connection.userId, {
        gitlabInstanceId: sibling.gitlabInstanceId,
        gitlabProjectId: sibling.gitlabProjectId,
        state: "all",
        maxProjects: 1,
        perProjectPageSize: 10,
      });
      if (candidate.length > 0) {
        target = sibling;
        mrs = candidate;
        break;
      }
    }
  }

  if (mrs.length === 0) {
    throw new Error(
      `No MRs found in enabled projects for user — open or pick an MR on git.fpt.net`,
    );
  }

  const allowlistForMr = await prisma.reviewPulseProjectAllowlist.findUniqueOrThrow({
    where: {
      gitlabInstanceId_gitlabProjectId: {
        gitlabInstanceId: target.gitlabInstanceId,
        gitlabProjectId: target.gitlabProjectId,
      },
    },
  });

  const mr = mrs[0]!;
  console.log("=== TARGET ===");
  console.log(
    `project=${allowlistForMr.pathWithNamespace ?? target.gitlabProjectId} id=${target.gitlabProjectId}`,
  );
  console.log(`mrIid=!${mr.iid} state=${mr.state} title=${mr.title.slice(0, 120)}`);
  console.log(`sha=${mr.sha ?? "(unknown)"}`);

  const beforeNotesProbe = Date.now();
  const started = Date.now();
  const result = await ai.runReview(connection.userId, {
    gitlabInstanceId: target.gitlabInstanceId,
    gitlabProjectId: target.gitlabProjectId,
    iid: mr.iid,
  });
  const latencyMs = Date.now() - started;

  console.log("=== RESULT ===");
  console.log(`ok=${result.ok}`);
  if (!result.ok) {
    console.log(`error=${result.error} category=${result.category ?? ""}`);
    await prisma.$disconnect();
    process.exitCode = 1;
    return;
  }

  const run = await prisma.aiReviewRun.findUniqueOrThrow({
    where: { id: result.runId },
    include: { findings: true },
  });

  const grounded = run.findings.filter((f) => f.grounded).length;
  console.log(`runId=${run.id}`);
  console.log(`status=${run.status}`);
  console.log(`provider=${run.provider} model=${run.model}`);
  console.log(`reviewedHeadSha=${run.reviewedHeadSha}`);
  console.log(`chunkCount=${run.chunkCount}`);
  console.log(`knowledgeChunkCount=${run.knowledgeChunkCount}`);
  console.log(`findingCount=${run.findingCount}`);
  console.log(`groundedFindingCount=${grounded}`);
  console.log(`latencyMs_run=${run.latencyMs ?? "n/a"} wallMs=${latencyMs}`);
  console.log(`warning=${run.warningSafe ?? "(none)"}`);
  console.log(`errorCategory=${run.errorCategorySafe ?? "(none)"}`);

  if (run.findings[0]) {
    const f = run.findings[0];
    const feedback = await ai.setFindingFeedback(
      connection.userId,
      f.id,
      "accepted",
    );
    console.log(`feedback_accept_ok=${feedback.ok} findingId=${f.id}`);
  }

  console.log("=== SAFETY CHECKS ===");
  const auditJson = JSON.stringify(audits);
  console.log(`audit_events=${audits.length}`);
  console.log(`audit_contains_nvapi=${/nvapi-/i.test(auditJson)}`);
  console.log(`audit_contains_diff_key=${/"diff"/i.test(auditJson)}`);
  console.log(
    "note: M3 paths do not call GitLab write APIs; no AI note/approve/merge expected.",
  );
  console.log(`smoke_started_at_ms=${beforeNotesProbe}`);

  await prisma.$disconnect();
}

main().catch(async (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const safe = message.replace(/nvapi-[A-Za-z0-9_-]+/gi, "[REDACTED_KEY]");
  console.error("SMOKE_FAILED:", safe);
  try {
    const { getPrisma } = await import("@reviewpulse/db");
    await getPrisma().$disconnect();
  } catch {
    // ignore
  }
  process.exit(1);
});
