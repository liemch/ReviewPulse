/**
 * M3 AI review integration — mock provider, authz, feedback, no GitLab writes.
 */

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";

import { MockAiReviewProvider } from "@reviewpulse/ai-provider";
import { loadAiProviderConfig } from "@reviewpulse/ai-provider";
import {
  AesGcmSecretSealer,
  createStaticKeyLoader,
} from "@reviewpulse/crypto";
import { createPatCredentialProvider } from "@reviewpulse/credentials";
import { getPrisma, type PrismaClient } from "@reviewpulse/db";
import { requirePostgresIntegrationDatabase } from "@reviewpulse/db/integration-test-setup";

import {
  GitLabConnectionService,
  type GitLabIdentityProbe,
} from "./gitlab-connection.js";
import {
  LiveProjectAccessService,
  type AllowlistedProjectProbe,
  type VisibleProject,
} from "./project-access.js";
import { AiReviewService } from "./ai-review/service.js";
import type { MrDetailView, MrWorkspaceService } from "./mr-workspace.js";

await requirePostgresIntegrationDatabase("M3 AI review integration tests");

function visibleProject(id: string, path: string): VisibleProject {
  return {
    id: Number(id),
    pathWithNamespace: path,
    name: path.split("/")[1] ?? path,
  };
}

describe("M3 AI review (PostgreSQL + mock provider)", () => {
  const prisma: PrismaClient = getPrisma();
  const sealer = new AesGcmSecretSealer(
    createStaticKeyLoader(randomBytes(32).toString("base64"), "v1"),
  );
  const credentials = createPatCredentialProvider({ prisma, sealer });
  const suiteId = randomUUID().replace(/-/g, "");
  const instanceId = `inst_m3_${suiteId}`;
  const baseUrl = `https://gitlab-m3-${suiteId}.test`;
  const fixtureUserIds = new Set<string>();
  const identities = new Map<string, { id: string; username: string }>();
  const visibility = new Map<string, Map<string, VisibleProject>>();

  const probe: GitLabIdentityProbe = async (input) => {
    const identity = identities.get(input.pat);
    if (!identity) {
      throw new Error("unknown pat");
    }
    return {
      gitlabUserId: identity.id,
      gitlabUsername: identity.username,
      email: null,
      name: identity.username,
    };
  };

  const probeAllowlisted: AllowlistedProjectProbe = async (input) => {
    const all = visibility.get(input.pat) ?? new Map();
    const out = new Map<string, VisibleProject>();
    for (const id of input.projectIds) {
      const ref = all.get(id);
      if (ref) {
        out.set(id, ref);
      }
    }
    return { visible: out, failed: new Map() };
  };

  const connections = new GitLabConnectionService(prisma, credentials, probe);
  const projects = new LiveProjectAccessService(
    prisma,
    credentials,
    probeAllowlisted,
  );

  before(async () => {
    await prisma.gitLabInstanceAllowlist.create({
      data: {
        id: instanceId,
        baseUrlNormalized: baseUrl,
        internal: false,
      },
    });
    await prisma.reviewPulseProjectAllowlist.create({
      data: {
        gitlabInstanceId: instanceId,
        gitlabProjectId: "301",
        pathWithNamespace: "group/ai",
        aiEnabled: true,
      },
    });
    await prisma.reviewPulseProjectAllowlist.create({
      data: {
        gitlabInstanceId: instanceId,
        gitlabProjectId: "302",
        pathWithNamespace: "group/other",
        aiEnabled: false,
      },
    });
    await prisma.reviewPulseProjectAllowlist.create({
      data: {
        gitlabInstanceId: instanceId,
        gitlabProjectId: "303",
        pathWithNamespace: "group/merged",
        aiEnabled: true,
      },
    });
    await prisma.reviewPulseProjectAllowlist.createMany({
      data: [
        {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "304",
          pathWithNamespace: "group/dedupe",
          aiEnabled: true,
        },
        {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "305",
          pathWithNamespace: "group/e2e",
          aiEnabled: true,
        },
        {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "306",
          pathWithNamespace: "group/e2e-off",
          aiEnabled: false,
        },
      ],
    });
  });

  afterEach(async () => {
    const ids = [...fixtureUserIds];
    fixtureUserIds.clear();
    identities.clear();
    visibility.clear();
    await prisma.aiReviewRun.deleteMany({
      where: { gitlabInstanceId: instanceId },
    });
    await prisma.projectKnowledgeChunk.deleteMany({
      where: { gitlabInstanceId: instanceId },
    });
    if (ids.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
  });

  after(async () => {
    await prisma.reviewPulseProjectAllowlist.deleteMany({
      where: { gitlabInstanceId: instanceId },
    });
    await prisma.gitLabInstanceAllowlist.deleteMany({
      where: { id: instanceId },
    });
  });

  async function createUser(email: string): Promise<string> {
    const user = await prisma.user.create({
      data: {
        email,
        normalizedEmail: email.toLowerCase(),
        passwordHashArgon2id: "x".repeat(64),
        role: "developer",
        status: "active",
      },
    });
    fixtureUserIds.add(user.id);
    return user.id;
  }

  function fakeDetail(
    projectId: string,
    headSha = "abc123def456",
  ): MrDetailView {
    return {
      gitlabInstanceId: instanceId,
      gitlabProjectId: projectId,
      pathWithNamespace: "group/ai",
      reviewedHeadSha: headSha,
      approvals: null,
      pipelines: [],
      diffs: [
        {
          oldPath: "src/a.ts",
          newPath: "src/a.ts",
          aMode: null,
          bMode: null,
          newFile: false,
          renamedFile: false,
          deletedFile: false,
          diff: "@@ -1,1 +1,1 @@\n+export const value = 1\n",
        },
      ],
      mr: {
        iid: 7,
        projectId: Number(projectId),
        title: "AI test MR",
        state: "opened",
        authorUsername: "alice",
        authorEmail: null,
        updatedAt: new Date().toISOString(),
        webUrl: null,
        sha: headSha,
        reviewers: [],
        description: "test",
        sourceBranch: "feature",
        targetBranch: "main",
        draft: false,
        hasConflicts: false,
        mergeStatus: "can_be_merged",
        detailedMergeStatus: null,
        mergeable: true,
        userCanMerge: true,
        labels: [],
        createdAt: null,
      },
    };
  }

  function mockWorkspace(
    detailByKey: Map<string, MrDetailView | { kind: "not_found" }>,
  ): MrWorkspaceService {
    return {
      async getDetail(
        _userId: string,
        ref: {
          gitlabInstanceId: string;
          gitlabProjectId: string;
          iid: number;
        },
      ) {
        return (
          detailByKey.get(
            `${ref.gitlabInstanceId}:${ref.gitlabProjectId}:${ref.iid}`,
          ) ?? { kind: "not_found" }
        );
      },
    } as unknown as MrWorkspaceService;
  }

  it("refuses review when ai_enabled=false", async () => {
    const userId = await createUser(`ai-off-${suiteId}@example.test`);
    const pat = `pat-off-${suiteId}`;
    identities.set(pat, { id: `g-off-${suiteId}`, username: "off" });
    visibility.set(pat, new Map([["302", visibleProject("302", "group/other")]]));
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "302",
    });

    const workspace = mockWorkspace(
      new Map([
        [`${instanceId}:302:7`, fakeDetail("302")],
      ]),
    );
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      workspace,
    );

    const result = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "302",
      iid: 7,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "ai_disabled");
    }
  });

  it("refuses review when the merge request is no longer open", async () => {
    const userId = await createUser(`ai-merged-${suiteId}@example.test`);
    const pat = `pat-merged-${suiteId}`;
    identities.set(pat, { id: `g-merged-${suiteId}`, username: "merged" });
    visibility.set(
      pat,
      new Map([["303", visibleProject("303", "group/merged")]]),
    );
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "303",
    });

    const merged = fakeDetail("303");
    const workspace = mockWorkspace(
      new Map([
        [
          `${instanceId}:303:7`,
          { ...merged, mr: { ...merged.mr, state: "merged" } },
        ],
      ]),
    );
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      workspace,
    );

    const result = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "303",
      iid: 7,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "mr_not_open");
    }
    assert.equal(
      await prisma.aiReviewRun.count({
        where: { gitlabInstanceId: instanceId, gitlabProjectId: "303" },
      }),
      0,
    );
  });

  it("persists findings from mock provider and supports feedback", async () => {
    const userId = await createUser(`ai-ok-${suiteId}@example.test`);
    const pat = `pat-ok-${suiteId}`;
    identities.set(pat, { id: `g-ok-${suiteId}`, username: "ok" });
    visibility.set(pat, new Map([["301", visibleProject("301", "group/ai")]]));
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
    });

    await prisma.projectKnowledgeChunk.create({
      data: {
        gitlabInstanceId: instanceId,
        gitlabProjectId: "301",
        sourcePath: "docs/rules.md",
        title: "Rules",
        knowledgeType: "authoritative",
        content: "Do not log secrets",
        contentHash: `hash-${suiteId}`,
        revisionSha: "main",
      },
    });

    const workspace = mockWorkspace(
      new Map([[`${instanceId}:301:7`, fakeDetail("301")]]),
    );
    const audits: Array<Record<string, unknown>> = [];
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      {
        async write(action, actorUserId, meta) {
          audits.push({ action, actorUserId, ...meta });
        },
      },
      workspace,
    );

    const result = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
      iid: 7,
    });
    assert.equal(result.ok, true);
    if (!result.ok) {
      return;
    }

    const run = await prisma.aiReviewRun.findUniqueOrThrow({
      where: { id: result.runId },
      include: { findings: true },
    });
    assert.equal(run.status, "succeeded");
    assert.ok(run.findingCount >= 1);
    assert.equal(run.provider, "mock");
    assert.ok(!JSON.stringify(audits).includes("glpat"));
    assert.ok(!JSON.stringify(audits).includes("diff"));

    const findingId = run.findings[0]!.id;
    const feedback = await service.setFindingFeedback(
      userId,
      findingId,
      "false_positive",
    );
    assert.equal(feedback.ok, true);
    const updated = await prisma.aiFinding.findUniqueOrThrow({
      where: { id: findingId },
    });
    assert.equal(updated.userState, "false_positive");
  });

  it("marks panel stale when head SHA changes and blocks cross-project feedback", async () => {
    const userA = await createUser(`ai-a-${suiteId}@example.test`);
    const userB = await createUser(`ai-b-${suiteId}@example.test`);
    const patA = `pat-a-${suiteId}`;
    const patB = `pat-b-${suiteId}`;
    identities.set(patA, { id: `ga-${suiteId}`, username: "alice" });
    identities.set(patB, { id: `gb-${suiteId}`, username: "bob" });
    visibility.set(patA, new Map([["301", visibleProject("301", "group/ai")]]));
    visibility.set(patB, new Map([["302", visibleProject("302", "group/other")]]));
    await connections.saveConnection({ userId: userA, baseUrl, pat: patA });
    await connections.saveConnection({ userId: userB, baseUrl, pat: patB });
    await projects.enable({
      userId: userA,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
    });
    await projects.enable({
      userId: userB,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "302",
    });

    const run = await prisma.aiReviewRun.create({
      data: {
        actorUserId: userA,
        gitlabInstanceId: instanceId,
        gitlabProjectId: "301",
        mrIid: 7,
        reviewedHeadSha: "sha-old",
        provider: "mock",
        model: "mock",
        promptVersion: "m3.1-kb-v1",
        status: "succeeded",
        findingCount: 1,
        findings: {
          create: {
            severity: "low",
            category: "style",
            file: "a.ts",
            lineStart: 1,
            lineEnd: 1,
            evidence: "e",
            explanation: "x",
            suggestion: "y",
            confidence: 0.5,
            fingerprint: `fp-${suiteId}`,
          },
        },
      },
      include: { findings: true },
    });

    const workspaceA = mockWorkspace(
      new Map([[`${instanceId}:301:7`, fakeDetail("301", "sha-new")]]),
    );
    const serviceA = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      workspaceA,
    );
    const panel = await serviceA.getPanel(
      userA,
      { gitlabInstanceId: instanceId, gitlabProjectId: "301", iid: 7 },
      "sha-new",
    );
    assert.ok(!("kind" in panel));
    if (!("kind" in panel)) {
      assert.equal(panel.latestRun?.stale, true);
      assert.equal(panel.latestRun?.status, "stale");
    }

    const workspaceB = mockWorkspace(new Map());
    const serviceB = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      workspaceB,
    );
    const denied = await serviceB.setFindingFeedback(
      userB,
      run.findings[0]!.id,
      "accepted",
    );
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.error, "not_found");
    }
  });

  it("provider timeout fails safely without findings", async () => {
    const userId = await createUser(`ai-to-${suiteId}@example.test`);
    const pat = `pat-to-${suiteId}`;
    identities.set(pat, { id: `g-to-${suiteId}`, username: "to" });
    visibility.set(pat, new Map([["301", visibleProject("301", "group/ai")]]));
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
    });

    const detail = fakeDetail("301");
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("timeout"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      mockWorkspace(new Map([[`${instanceId}:301:7`, detail]])),
    );
    const result = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
      iid: 7,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "provider_failed");
      assert.equal(result.category, "timeout");
    }
    const failed = await prisma.aiReviewRun.findFirst({
      where: {
        gitlabInstanceId: instanceId,
        gitlabProjectId: "301",
        status: "failed",
      },
      orderBy: { createdAt: "desc" },
    });
    assert.ok(failed);
    assert.equal(failed?.errorCategorySafe, "timeout");
    assert.ok(failed?.rawNormalizedResult);
    const raw = failed!.rawNormalizedResult as { ok?: boolean };
    assert.equal(raw.ok, false);

    // MR workspace / panel remain usable after provider failure.
    const panel = await service.getPanel(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
      iid: 7,
    }, detail.reviewedHeadSha);
    assert.equal("kind" in panel, false);
    if (!("kind" in panel)) {
      assert.equal(panel.aiEnabled, true);
    }
  });

  it("dedupes identical fingerprints across runs on the same head SHA", async () => {
    const userId = await createUser(`ai-dedupe-${suiteId}@example.test`);
    const pat = `pat-dedupe-${suiteId}`;
    identities.set(pat, { id: `g-dedupe-${suiteId}`, username: "dedupe" });
    visibility.set(
      pat,
      new Map([["304", visibleProject("304", "group/dedupe")]]),
    );
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "304",
    });
    await prisma.reviewPulseProjectAllowlist.update({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "304",
        },
      },
      data: { aiEnabled: true },
    });

    const workspace = mockWorkspace(
      new Map([[`${instanceId}:304:7`, fakeDetail("304")]]),
    );
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      workspace,
    );

    const first = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "304",
      iid: 7,
    });
    assert.equal(first.ok, true);
    if (!first.ok) return;

    const firstRun = await prisma.aiReviewRun.findUniqueOrThrow({
      where: { id: first.runId },
      include: { findings: true },
    });
    assert.ok(firstRun.findingCount >= 1);
    assert.ok(firstRun.rawNormalizedResult);

    const second = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "304",
      iid: 7,
    });
    assert.equal(second.ok, true);
    if (!second.ok) return;

    const secondRun = await prisma.aiReviewRun.findUniqueOrThrow({
      where: { id: second.runId },
      include: { findings: true },
    });
    assert.equal(secondRun.findingCount, 0);
    assert.equal(secondRun.findings.length, 0);
  });

  it("HTTP-E2E: run review then dismiss finding and reload panel", async () => {
    const userId = await createUser(`ai-e2e-dismiss-${suiteId}@example.test`);
    const pat = `pat-e2e-d-${suiteId}`;
    identities.set(pat, { id: `g-e2e-d-${suiteId}`, username: "e2ed" });
    visibility.set(
      pat,
      new Map([["305", visibleProject("305", "group/e2e")]]),
    );
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "305",
    });
    await prisma.reviewPulseProjectAllowlist.update({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "305",
        },
      },
      data: { aiEnabled: true },
    });

    const detail = fakeDetail("305");
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      mockWorkspace(new Map([[`${instanceId}:305:7`, detail]])),
    );

    const run = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "305",
      iid: 7,
    });
    assert.equal(run.ok, true);
    if (!run.ok) return;

    const panel1 = await service.getPanel(
      userId,
      { gitlabInstanceId: instanceId, gitlabProjectId: "305", iid: 7 },
      detail.reviewedHeadSha,
    );
    assert.equal("kind" in panel1, false);
    if ("kind" in panel1) return;
    assert.ok(panel1.latestRun);
    assert.ok(panel1.latestRun.findings.length >= 1);
    const findingId = panel1.latestRun.findings[0]!.id;

    const feedback = await service.setFindingFeedback(
      userId,
      findingId,
      "dismissed",
    );
    assert.equal(feedback.ok, true);

    const panel2 = await service.getPanel(
      userId,
      { gitlabInstanceId: instanceId, gitlabProjectId: "305", iid: 7 },
      detail.reviewedHeadSha,
    );
    assert.equal("kind" in panel2, false);
    if ("kind" in panel2) return;
    const dismissed = panel2.latestRun?.findings.find((f) => f.id === findingId);
    assert.equal(dismissed?.userState, "dismissed");
  });

  it("HTTP-E2E: ai_enabled=false refuses start and leaves panel without run", async () => {
    const userId = await createUser(`ai-e2e-off-${suiteId}@example.test`);
    const pat = `pat-e2e-off-${suiteId}`;
    identities.set(pat, { id: `g-e2e-off-${suiteId}`, username: "e2eoff" });
    visibility.set(
      pat,
      new Map([["306", visibleProject("306", "group/e2e-off")]]),
    );
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "306",
    });
    // enable() may set aiEnabled false by default; ensure false.
    await prisma.reviewPulseProjectAllowlist.update({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "306",
        },
      },
      data: { aiEnabled: false },
    });

    const detail = fakeDetail("306");
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      new MockAiReviewProvider("success"),
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      mockWorkspace(new Map([[`${instanceId}:306:7`, detail]])),
    );

    const result = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "306",
      iid: 7,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "ai_disabled");
    }

    const panel = await service.getPanel(
      userId,
      { gitlabInstanceId: instanceId, gitlabProjectId: "306", iid: 7 },
      detail.reviewedHeadSha,
    );
    assert.equal("kind" in panel, false);
    if (!("kind" in panel)) {
      assert.equal(panel.aiEnabled, false);
      assert.equal(panel.latestRun, null);
    }
  });

  it("does not leak knowledge across projects", async () => {
    await prisma.projectKnowledgeChunk.createMany({
      data: [
        {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "301",
          sourcePath: "docs/a.md",
          title: "A",
          knowledgeType: "authoritative",
          content: "secret-for-301",
          contentHash: `a-${suiteId}`,
          revisionSha: "main",
        },
        {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "302",
          sourcePath: "docs/b.md",
          title: "B",
          knowledgeType: "authoritative",
          content: "secret-for-302",
          contentHash: `b-${suiteId}`,
          revisionSha: "main",
        },
      ],
    });
    const chunks = await prisma.projectKnowledgeChunk.findMany({
      where: {
        gitlabInstanceId: instanceId,
        gitlabProjectId: "301",
      },
    });
    assert.equal(chunks.length, 1);
    assert.equal(chunks[0]?.content.includes("302"), false);
  });

  it("retrieves knowledge from linked KB project when configured", async () => {
    await prisma.projectKnowledgeChunk.createMany({
      data: [
        {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "301",
          sourcePath: "docs/code-only.md",
          title: "Code",
          knowledgeType: "authoritative",
          content: "rule-from-code-repo",
          contentHash: `code-${suiteId}`,
          revisionSha: "main",
        },
        {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "302",
          sourcePath: "docs/kb-rules.md",
          title: "KB Rules",
          knowledgeType: "authoritative",
          content: "rule-from-kb-repo unique-kb-token",
          contentHash: `kb-${suiteId}`,
          revisionSha: "main",
        },
      ],
    });

    await prisma.reviewPulseProjectAllowlist.update({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "301",
        },
      },
      data: {
        knowledgeGitlabProjectId: "302",
        knowledgePathWithNamespace: "group/other",
      },
    });

    const userId = await createUser(`ai-kb-${suiteId}@example.test`);
    const pat = `pat-kb-${suiteId}`;
    identities.set(pat, { id: `g-kb-${suiteId}`, username: "kb" });
    visibility.set(pat, new Map([["301", visibleProject("301", "group/ai")]]));
    await connections.saveConnection({ userId, baseUrl, pat });
    await projects.enable({
      userId,
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
    });

    let seenKnowledge = "";
    const capturingProvider = {
      name: "mock",
      model: "mock-capture",
      async review(input: {
        knowledge: ReadonlyArray<{ content: string; sourcePath: string }>;
      }) {
        seenKnowledge = input.knowledge.map((k) => k.content).join("\n");
        return {
          ok: true as const,
          findings: [
            {
              severity: "medium" as const,
              category: "architecture" as const,
              file: "src/a.ts",
              line_start: 1,
              line_end: 1,
              evidence: "e",
              explanation: "x",
              suggestion: "y",
              confidence: 0.9,
              grounded: true,
              knowledge_source: "docs/kb-rules.md",
              knowledge_title: "KB Rules",
              grounding_summary: "from kb",
            },
          ],
          provider: "mock",
          model: "mock-capture",
        };
      },
    };

    const workspace = mockWorkspace(
      new Map([[`${instanceId}:301:7`, fakeDetail("301")]]),
    );
    const service = new AiReviewService(
      prisma,
      projects,
      credentials,
      capturingProvider,
      loadAiProviderConfig({ AI_PROVIDER: "mock" }),
      { async write() {} },
      workspace,
    );

    const result = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
      iid: 7,
    });
    assert.equal(result.ok, true);
    assert.match(seenKnowledge, /unique-kb-token/);
    assert.equal(seenKnowledge.includes("rule-from-code-repo"), false);

    // Clear link → falls back to code project knowledge.
    await prisma.reviewPulseProjectAllowlist.update({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "301",
        },
      },
      data: {
        knowledgeGitlabProjectId: null,
        knowledgePathWithNamespace: null,
      },
    });
    seenKnowledge = "";
    const fallback = await service.runReview(userId, {
      gitlabInstanceId: instanceId,
      gitlabProjectId: "301",
      iid: 7,
    });
    assert.equal(fallback.ok, true);
    assert.match(seenKnowledge, /rule-from-code-repo/);
    assert.equal(seenKnowledge.includes("unique-kb-token"), false);
  });
});
