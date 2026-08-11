/**
 * Allowlist KB project link — unit tests (no GitLab).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { getPrisma, type PrismaClient } from "@reviewpulse/db";
import { requirePostgresIntegrationDatabase } from "@reviewpulse/db/integration-test-setup";

import { AllowlistAdminService } from "./allowlist-admin.js";

await requirePostgresIntegrationDatabase("Allowlist KB link tests");

describe("AllowlistAdminService knowledge source", () => {
  const prisma: PrismaClient = getPrisma();
  const allowlist = new AllowlistAdminService(prisma);
  const suiteId = randomUUID().replace(/-/g, "");
  const instanceId = `inst_kb_${suiteId}`;
  let codeId = "";
  let kbId = "";

  before(async () => {
    await prisma.gitLabInstanceAllowlist.create({
      data: {
        id: instanceId,
        baseUrlNormalized: `https://gitlab-kb-${suiteId}.test`,
        internal: false,
      },
    });
    const code = await allowlist.addProject({
      gitlabInstanceId: instanceId,
      gitlabProjectId: "9001",
      pathWithNamespace: "group/code-api",
    });
    const kb = await allowlist.addProject({
      gitlabInstanceId: instanceId,
      gitlabProjectId: "9002",
      pathWithNamespace: "group/code-api-kb",
    });
    codeId = code.id;
    kbId = kb.id;
  });

  after(async () => {
    await prisma.reviewPulseProjectAllowlist.deleteMany({
      where: { gitlabInstanceId: instanceId },
    });
    await prisma.gitLabInstanceAllowlist.delete({ where: { id: instanceId } });
  });

  it("links KB when target is allowlisted and resolves for AI", async () => {
    const linked = await allowlist.setProjectKnowledgeSource(codeId, "9002");
    assert.equal(linked.row.knowledgeGitlabProjectId, "9002");
    assert.equal(linked.row.knowledgePathWithNamespace, "group/code-api-kb");
    assert.equal(linked.knowledgeProjectAllowlisted, false);

    const resolved = await allowlist.resolveKnowledgeProjectId(
      instanceId,
      "9001",
    );
    assert.equal(resolved, "9002");
  });

  it("allowlists the KB project when admin links an unknown id", async () => {
    const linked = await allowlist.setProjectKnowledgeSource(codeId, "9003");
    assert.equal(linked.row.knowledgeGitlabProjectId, "9003");
    assert.equal(linked.knowledgeProjectAllowlisted, true);

    const created = await prisma.reviewPulseProjectAllowlist.findUnique({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: instanceId,
          gitlabProjectId: "9003",
        },
      },
    });
    assert.ok(created);
    assert.equal(created?.aiEnabled, false);

    await allowlist.setProjectKnowledgeSource(codeId, "9002");
  });

  it("rejects linking a project to itself", async () => {
    await assert.rejects(
      () => allowlist.setProjectKnowledgeSource(codeId, "9001"),
      /knowledge_project_same_as_code/,
    );
  });

  it("rejects non-numeric KB id", async () => {
    await assert.rejects(
      () => allowlist.setProjectKnowledgeSource(codeId, "abc"),
      /must be numeric/,
    );
  });

  it("clears link and falls back to code project", async () => {
    await allowlist.setProjectKnowledgeSource(codeId, "9002");
    const cleared = await allowlist.setProjectKnowledgeSource(codeId, null);
    assert.equal(cleared.row.knowledgeGitlabProjectId, null);
    assert.equal(cleared.row.knowledgePathWithNamespace, null);

    const resolved = await allowlist.resolveKnowledgeProjectId(
      instanceId,
      "9001",
    );
    assert.equal(resolved, "9001");
  });

  it("clears inbound links when KB project is removed", async () => {
    await allowlist.setProjectKnowledgeSource(codeId, "9002");
    await allowlist.removeProject(kbId);
    const code = await prisma.reviewPulseProjectAllowlist.findUniqueOrThrow({
      where: { id: codeId },
    });
    assert.equal(code.knowledgeGitlabProjectId, null);

    // Recreate KB for later tests / cleanup consistency.
    const kb = await allowlist.addProject({
      gitlabInstanceId: instanceId,
      gitlabProjectId: "9002",
      pathWithNamespace: "group/code-api-kb",
    });
    kbId = kb.id;
  });
});
