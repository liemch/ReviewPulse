/** Admin instance/project allowlist management. */

import type { PrismaClient } from "@reviewpulse/db";
import { normalizeGitLabBaseUrl } from "@reviewpulse/gitlab-client";

export type InstanceAllowlistRow = {
  id: string;
  baseUrlNormalized: string;
  label: string | null;
  internal: boolean;
};

export type ProjectAllowlistRow = {
  id: string;
  gitlabInstanceId: string;
  gitlabProjectId: string;
  pathWithNamespace: string | null;
  aiEnabled: boolean;
  knowledgeGitlabProjectId: string | null;
  knowledgePathWithNamespace: string | null;
};

const PROJECT_SELECT = {
  id: true,
  gitlabInstanceId: true,
  gitlabProjectId: true,
  pathWithNamespace: true,
  aiEnabled: true,
  knowledgeGitlabProjectId: true,
  knowledgePathWithNamespace: true,
} as const;

function normalizeOptionalPath(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

function toProjectRow(row: {
  id: string;
  gitlabInstanceId: string;
  gitlabProjectId: string;
  pathWithNamespace: string | null;
  aiEnabled: boolean;
  knowledgeGitlabProjectId: string | null;
  knowledgePathWithNamespace: string | null;
}): ProjectAllowlistRow {
  return {
    ...row,
    pathWithNamespace: normalizeOptionalPath(row.pathWithNamespace),
    knowledgeGitlabProjectId: normalizeOptionalPath(row.knowledgeGitlabProjectId),
    knowledgePathWithNamespace: normalizeOptionalPath(
      row.knowledgePathWithNamespace,
    ),
  };
}

export class AllowlistAdminService {
  constructor(private readonly prisma: PrismaClient) {}

  async listInstances(): Promise<InstanceAllowlistRow[]> {
    return await this.prisma.gitLabInstanceAllowlist.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        baseUrlNormalized: true,
        label: true,
        internal: true,
      },
    });
  }

  async addInstance(input: {
    baseUrl: string;
    label?: string | null;
    internal?: boolean;
    requireHttps?: boolean;
  }): Promise<InstanceAllowlistRow> {
    const baseUrlNormalized = normalizeGitLabBaseUrl(input.baseUrl, {
      requireHttps: input.requireHttps ?? true,
    });
    return await this.prisma.gitLabInstanceAllowlist.create({
      data: {
        baseUrlNormalized,
        label: input.label ?? null,
        internal: input.internal ?? false,
      },
      select: {
        id: true,
        baseUrlNormalized: true,
        label: true,
        internal: true,
      },
    });
  }

  async removeInstance(instanceId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.membershipCache.deleteMany({
        where: { gitlabInstanceId: instanceId },
      });
      await tx.userProjectEnable.deleteMany({
        where: { gitlabInstanceId: instanceId },
      });
      await tx.syncJob.updateMany({
        where: {
          jobType: "project_sync",
          gitlabInstanceId: instanceId,
          status: { in: ["pending", "running"] },
        },
        data: {
          status: "sync_blocked",
          claimedBy: null,
          claimedAt: null,
          lastError: "GitLab instance removed from allowlist",
        },
      });
      await tx.gitLabInstanceAllowlist.delete({
        where: { id: instanceId },
      });
    });
  }

  async listProjects(instanceId?: string): Promise<ProjectAllowlistRow[]> {
    const rows = await this.prisma.reviewPulseProjectAllowlist.findMany({
      ...(instanceId ? { where: { gitlabInstanceId: instanceId } } : {}),
      orderBy: { createdAt: "asc" },
      select: PROJECT_SELECT,
    });
    // Rows added before paths were normalized can hold "", which reads as a
    // present-but-empty label at every render site.
    return rows.map(toProjectRow);
  }

  async addProject(input: {
    gitlabInstanceId: string;
    gitlabProjectId: string;
    pathWithNamespace?: string | null;
  }): Promise<ProjectAllowlistRow> {
    const gitlabProjectId = String(input.gitlabProjectId).trim();
    if (!/^\d+$/.test(gitlabProjectId)) {
      throw new Error("gitlab_project_id must be numeric");
    }
    // An HTML form always submits the optional path field, so an omitted path
    // arrives as "" and would otherwise be stored as a displayable value.
    const pathWithNamespace = normalizeOptionalPath(input.pathWithNamespace);
    const row = await this.prisma.reviewPulseProjectAllowlist.create({
      data: {
        gitlabInstanceId: input.gitlabInstanceId,
        gitlabProjectId,
        pathWithNamespace,
      },
      select: PROJECT_SELECT,
    });
    return toProjectRow(row);
  }

  async setProjectAiEnabled(
    allowlistId: string,
    aiEnabled: boolean,
  ): Promise<ProjectAllowlistRow | null> {
    try {
      const row = await this.prisma.reviewPulseProjectAllowlist.update({
        where: { id: allowlistId },
        data: { aiEnabled },
        select: PROJECT_SELECT,
      });
      return toProjectRow(row);
    } catch {
      return null;
    }
  }

  /**
   * Link a code project allowlist row to a KB GitLab project on the same instance.
   * Pass null/empty to clear (AI falls back to the code project itself).
   * The KB project is added to the allowlist when missing, so ReviewPulse only
   * ever reads projects an admin explicitly named.
   */
  async setProjectKnowledgeSource(
    allowlistId: string,
    knowledgeGitlabProjectId: string | null,
  ): Promise<{ row: ProjectAllowlistRow; knowledgeProjectAllowlisted: boolean }> {
    const code = await this.prisma.reviewPulseProjectAllowlist.findUnique({
      where: { id: allowlistId },
      select: { id: true, gitlabInstanceId: true, gitlabProjectId: true },
    });
    if (!code) {
      throw new Error("project_allowlist_not_found");
    }

    const raw = knowledgeGitlabProjectId?.trim() ?? "";
    if (raw.length === 0) {
      const cleared = await this.prisma.reviewPulseProjectAllowlist.update({
        where: { id: allowlistId },
        data: {
          knowledgeGitlabProjectId: null,
          knowledgePathWithNamespace: null,
        },
        select: PROJECT_SELECT,
      });
      return { row: toProjectRow(cleared), knowledgeProjectAllowlisted: false };
    }

    if (!/^\d+$/.test(raw)) {
      throw new Error("knowledge_gitlab_project_id must be numeric");
    }
    if (raw === code.gitlabProjectId) {
      throw new Error("knowledge_project_same_as_code");
    }

    let kb = await this.prisma.reviewPulseProjectAllowlist.findUnique({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: code.gitlabInstanceId,
          gitlabProjectId: raw,
        },
      },
      select: {
        gitlabProjectId: true,
        pathWithNamespace: true,
      },
    });
    let added = false;
    if (!kb) {
      kb = await this.prisma.reviewPulseProjectAllowlist.create({
        data: {
          gitlabInstanceId: code.gitlabInstanceId,
          gitlabProjectId: raw,
        },
        select: {
          gitlabProjectId: true,
          pathWithNamespace: true,
        },
      });
      added = true;
    }

    const updated = await this.prisma.reviewPulseProjectAllowlist.update({
      where: { id: allowlistId },
      data: {
        knowledgeGitlabProjectId: kb.gitlabProjectId,
        knowledgePathWithNamespace: normalizeOptionalPath(kb.pathWithNamespace),
      },
      select: PROJECT_SELECT,
    });
    return { row: toProjectRow(updated), knowledgeProjectAllowlisted: added };
  }

  /**
   * Resolve which GitLab project id to index/retrieve knowledge from.
   * Falls back to the code project when unset or allowlist row missing.
   */
  async resolveKnowledgeProjectId(
    gitlabInstanceId: string,
    codeGitlabProjectId: string,
  ): Promise<string> {
    const row = await this.prisma.reviewPulseProjectAllowlist.findUnique({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId,
          gitlabProjectId: codeGitlabProjectId,
        },
      },
      select: { knowledgeGitlabProjectId: true },
    });
    const linked = normalizeOptionalPath(row?.knowledgeGitlabProjectId);
    return linked ?? codeGitlabProjectId;
  }

  async removeProject(allowlistId: string): Promise<void> {
    const row = await this.prisma.reviewPulseProjectAllowlist.findUnique({
      where: { id: allowlistId },
      select: { gitlabInstanceId: true, gitlabProjectId: true },
    });
    if (!row) {
      return;
    }

    const project = {
      gitlabInstanceId: row.gitlabInstanceId,
      gitlabProjectId: row.gitlabProjectId,
    };
    await this.prisma.$transaction(async (tx) => {
      // Clear inbound KB links that pointed at this project.
      await tx.reviewPulseProjectAllowlist.updateMany({
        where: {
          gitlabInstanceId: row.gitlabInstanceId,
          knowledgeGitlabProjectId: row.gitlabProjectId,
        },
        data: {
          knowledgeGitlabProjectId: null,
          knowledgePathWithNamespace: null,
        },
      });
      await tx.membershipCache.deleteMany({ where: project });
      await tx.userProjectEnable.deleteMany({ where: project });
      await tx.syncJob.updateMany({
        where: {
          jobType: "project_sync",
          ...project,
          status: { in: ["pending", "running"] },
        },
        data: {
          status: "sync_blocked",
          claimedBy: null,
          claimedAt: null,
          lastError: "Project removed from allowlist",
        },
      });
      await tx.reviewPulseProjectAllowlist.delete({
        where: { id: allowlistId },
      });
    });
  }
}
