/**
 * M3 AI review service — draft findings only; never mutates GitLab.
 */

import type {
  AIReviewProvider,
  AiDiffChunk,
  AiProviderConfig,
} from "@reviewpulse/ai-provider";
import type { Prisma, PrismaClient } from "@reviewpulse/db";
import type { PatCredentialProvider } from "@reviewpulse/credentials";
import {
  createGitLabAllowlist,
  createGitLabReadClient,
  createPatAuthAdapter,
  createSsrfGuard,
  type GitLabReadClient,
} from "@reviewpulse/gitlab-client";

import { ConnectionPolicyError } from "../gitlab-connection.js";
import { AllowlistAdminService } from "../allowlist-admin.js";
import { MrWorkspaceService } from "../mr-workspace.js";
import type { LiveProjectAccessService } from "../project-access.js";
import { chunkFilteredDiffs } from "./chunk.js";
import { filterDiffFiles, sanitizeFindingText } from "./filter.js";
import { dedupeFindings, fingerprintFinding } from "./fingerprint.js";
import {
  findingsLookVietnamese,
  VIETNAMESE_RETRY_INSTRUCTION,
} from "./language.js";
import { ProjectKnowledgeIndexer } from "./knowledge-indexer.js";
import { ProjectKnowledgeRetriever } from "./knowledge-retriever.js";
import { buildDiffLineMap, filterValidLineFindings } from "./line-map.js";
import { buildUserPrompt } from "./prompt.js";
import {
  buildReviewGuidance,
  prioritizeDiffFiles,
} from "./review-guidance.js";
import {
  filterHighValueFindings,
  filterSelfContradictingFindings,
  validateProviderFindings,
  type ValidatedFinding,
} from "./schema.js";
import {
  applyVerificationVerdicts,
  buildVerificationSystemPrompt,
  buildVerificationUserPrompt,
  MAX_VERIFIED_FINDINGS,
} from "./verify.js";
import type {
  AiFindingFeedbackState,
  AiFindingView,
  AiReviewPanelView,
  AiReviewRef,
  AiReviewRunView,
} from "./types.js";
import { AI_PROMPT_VERSION } from "./types.js";

/** FR-A10: sanitized snapshot persisted on the run — never prompts or secrets. */
export function buildRawNormalizedResult(input: {
  readonly provider: string;
  readonly model: string;
  readonly ok: boolean;
  readonly category?: string;
  readonly findings?: readonly ValidatedFinding[];
}): Record<string, unknown> {
  return {
    provider: input.provider,
    model: input.model,
    ok: input.ok,
    ...(input.category !== undefined ? { category: input.category } : {}),
    findings: (input.findings ?? []).map((finding) => ({
      severity: finding.severity,
      category: finding.category,
      file: finding.file,
      line_start: finding.lineStart,
      line_end: finding.lineEnd,
      evidence: sanitizeFindingText(finding.evidence),
      explanation: sanitizeFindingText(finding.explanation),
      suggestion: sanitizeFindingText(finding.suggestion),
      confidence: finding.confidence,
      grounded: finding.grounded,
      knowledge_source: finding.knowledgeSource,
    })),
  };
}

function asInputJson(value: Record<string, unknown>): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

export type AiReviewAuditWriter = {
  write(
    action: "ai_review_requested" | "ai_finding_feedback",
    actorUserId: string | null,
    meta: Record<string, unknown>,
  ): Promise<void>;
};

export type AiReviewRunResult =
  | { readonly ok: true; readonly runId: string }
  | {
      readonly ok: false;
      readonly error:
        | "not_found"
        | "ai_disabled"
        | "mr_not_open"
        | "no_head_sha"
        | "provider_failed"
        | "upstream";
      readonly category?: string;
    };

export type AiFindingFeedbackResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly error: "not_found" | "invalid_state";
    };

export class AiReviewService {
  readonly workspace: MrWorkspaceService;
  private readonly indexer: ProjectKnowledgeIndexer;
  private readonly retriever: ProjectKnowledgeRetriever;

  constructor(
    private readonly prisma: PrismaClient,
    projects: LiveProjectAccessService,
    private readonly credentials: PatCredentialProvider,
    private readonly provider: AIReviewProvider,
    private readonly config: AiProviderConfig,
    private readonly audit: AiReviewAuditWriter,
    workspace?: MrWorkspaceService,
  ) {
    this.workspace =
      workspace ?? new MrWorkspaceService(prisma, projects, credentials);
    this.indexer = new ProjectKnowledgeIndexer(
      prisma,
      config.kbPerChunkChars,
    );
    this.retriever = new ProjectKnowledgeRetriever(
      prisma,
      config.kbMaxChunks,
      config.kbMaxChars,
      config.kbPerChunkChars,
    );
  }

  async getPanel(
    userId: string,
    ref: AiReviewRef,
    currentHeadSha: string | null,
  ): Promise<AiReviewPanelView | { kind: "not_found" }> {
    const detail = await this.workspace.getDetail(userId, ref);
    if ("kind" in detail) {
      return { kind: "not_found" };
    }

    const allowlist = await this.prisma.reviewPulseProjectAllowlist.findUnique({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: ref.gitlabInstanceId,
          gitlabProjectId: ref.gitlabProjectId,
        },
      },
      select: {
        aiEnabled: true,
        pathWithNamespace: true,
        knowledgeGitlabProjectId: true,
        knowledgePathWithNamespace: true,
      },
    });

    const linkedProjectId =
      allowlist?.knowledgeGitlabProjectId?.trim() ?? "";
    const knowledgeLinked = linkedProjectId.length > 0;
    const knowledgeProjectId = knowledgeLinked
      ? linkedProjectId
      : ref.gitlabProjectId;
    const knowledgeProjectPath = knowledgeLinked
      ? (allowlist?.knowledgePathWithNamespace ?? null)
      : (allowlist?.pathWithNamespace ?? null);
    const knowledgeChunksAvailable =
      await this.prisma.projectKnowledgeChunk.count({
        where: {
          gitlabInstanceId: ref.gitlabInstanceId,
          gitlabProjectId: knowledgeProjectId,
        },
      });

    const run = await this.prisma.aiReviewRun.findFirst({
      where: {
        gitlabInstanceId: ref.gitlabInstanceId,
        gitlabProjectId: ref.gitlabProjectId,
        mrIid: ref.iid,
      },
      orderBy: { createdAt: "desc" },
      include: { findings: { orderBy: { createdAt: "asc" } } },
    });

    if (run === null) {
      return {
        aiEnabled: allowlist?.aiEnabled === true,
        knowledgeProjectId,
        knowledgeProjectPath,
        knowledgeLinked,
        knowledgeChunksAvailable,
        latestRun: null,
      };
    }

    const stale =
      currentHeadSha !== null &&
      currentHeadSha.length > 0 &&
      run.reviewedHeadSha !== currentHeadSha;

    if (stale && run.status !== "stale") {
      await this.prisma.aiReviewRun.update({
        where: { id: run.id },
        data: { status: "stale" },
      });
    }

    return {
      aiEnabled: allowlist?.aiEnabled === true,
      knowledgeProjectId,
      knowledgeProjectPath,
      knowledgeLinked,
      knowledgeChunksAvailable,
      latestRun: this.toRunView(
        { ...run, status: stale ? "stale" : run.status },
        stale,
      ),
    };
  }

  async runReview(
    userId: string,
    ref: AiReviewRef,
  ): Promise<AiReviewRunResult> {
    const detail = await this.workspace.getDetail(userId, ref);
    if ("kind" in detail) {
      await this.safeAudit("ai_review_requested", userId, ref, {
        result: "failure",
        category: "not_found",
      });
      return { ok: false, error: "not_found" };
    }

    // Only merge requests still awaiting merge are worth reviewing; a merged or
    // closed MR can no longer act on the findings.
    if (detail.mr.state !== "opened") {
      await this.safeAudit("ai_review_requested", userId, ref, {
        result: "failure",
        category: "mr_not_open",
        mrState: detail.mr.state,
      });
      return { ok: false, error: "mr_not_open" };
    }

    const allowlist = await this.prisma.reviewPulseProjectAllowlist.findUnique({
      where: {
        gitlabInstanceId_gitlabProjectId: {
          gitlabInstanceId: ref.gitlabInstanceId,
          gitlabProjectId: ref.gitlabProjectId,
        },
      },
      select: { aiEnabled: true },
    });
    if (allowlist?.aiEnabled !== true) {
      await this.safeAudit("ai_review_requested", userId, ref, {
        result: "failure",
        category: "ai_disabled",
      });
      return { ok: false, error: "ai_disabled" };
    }

    const headSha = detail.reviewedHeadSha ?? detail.mr.sha;
    if (!headSha) {
      return { ok: false, error: "no_head_sha" };
    }

    const startedAt = new Date();
    const run = await this.prisma.aiReviewRun.create({
      data: {
        actorUserId: userId,
        gitlabInstanceId: ref.gitlabInstanceId,
        gitlabProjectId: ref.gitlabProjectId,
        mrIid: ref.iid,
        reviewedHeadSha: headSha,
        provider: this.provider.name,
        model: this.provider.model,
        promptVersion: AI_PROMPT_VERSION,
        status: "running",
        startedAt,
      },
    });

    try {
      const knowledgeProjectId = await this.resolveKnowledgeProjectId(
        ref.gitlabInstanceId,
        ref.gitlabProjectId,
      );

      try {
        const client = await this.actingReadClient(
          userId,
          ref.gitlabInstanceId,
        );
        await this.indexer.ensureIndexed({
          client,
          gitlabInstanceId: ref.gitlabInstanceId,
          gitlabProjectId: knowledgeProjectId,
        });
      } catch {
        // Knowledge is best-effort — review continues with diff-only context.
      }

      const filtered = filterDiffFiles(
        detail.diffs.map((d) => ({
          path: d.newPath ?? d.oldPath ?? "(unknown)",
          diff: d.diff,
        })),
      );
      const included = filtered.filter((f) => !f.excluded);
      // Risk-first order so truncation keeps auth/API/logic over low-value files.
      const prioritized = prioritizeDiffFiles(included);
      const reviewGuidance = buildReviewGuidance(prioritized);
      const { chunks, truncated } = chunkFilteredDiffs(
        prioritized,
        this.config.maxInputBytes,
      );

      const knowledge = await this.retriever.retrieve({
        gitlabInstanceId: ref.gitlabInstanceId,
        gitlabProjectId: knowledgeProjectId,
        changedPaths: prioritized.map((f) => f.path),
        mrTitle: detail.mr.title,
        mrDescription: detail.mr.description,
      });

      const prompts = buildUserPrompt({
        mrTitle: detail.mr.title,
        mrDescription: detail.mr.description,
        headSha,
        chunks,
        knowledge,
        reviewGuidance,
      });

      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        this.config.timeoutMs,
      );

      let providerResult;
      let nonVietnameseOutput = false;
      try {
        providerResult = await this.provider.review({
          mrTitle: detail.mr.title,
          mrDescription: detail.mr.description,
          headSha,
          promptVersion: prompts.promptVersion,
          systemPrompt: prompts.systemPrompt,
          userPrompt: prompts.userPrompt,
          chunks,
          knowledge,
          signal: controller.signal,
        });

        // One bounded retry when the model answered in English despite the prompt.
        if (
          providerResult.ok &&
          !findingsLookVietnamese(
            providerResult.findings.map((finding) => ({
              explanation: finding.explanation,
              suggestion: finding.suggestion,
            })),
          )
        ) {
          const retry = await this.provider.review({
            mrTitle: detail.mr.title,
            mrDescription: detail.mr.description,
            headSha,
            promptVersion: prompts.promptVersion,
            systemPrompt: prompts.systemPrompt,
            userPrompt: `${prompts.userPrompt}\n${VIETNAMESE_RETRY_INSTRUCTION}`,
            chunks,
            knowledge,
            signal: controller.signal,
          });
          if (retry.ok) {
            providerResult = retry;
          }
          nonVietnameseOutput = !(
            retry.ok &&
            findingsLookVietnamese(
              retry.findings.map((finding) => ({
                explanation: finding.explanation,
                suggestion: finding.suggestion,
              })),
            )
          );
        }
      } finally {
        clearTimeout(timer);
      }

      const completedAt = new Date();
      const latencyMs = completedAt.getTime() - startedAt.getTime();

      if (!providerResult.ok) {
        await this.prisma.aiReviewRun.update({
          where: { id: run.id },
          data: {
            status: "failed",
            completedAt,
            latencyMs,
            chunkCount: chunks.length,
            knowledgeChunkCount: knowledge.length,
            knowledgeSources: [
              ...new Set(knowledge.map((chunk) => chunk.sourcePath)),
            ],
            findingCount: 0,
            errorCategorySafe: providerResult.category,
            warningSafe: truncated ? "diff_truncated" : null,
            promptVersion: prompts.promptVersion,
            model: providerResult.model,
            provider: providerResult.provider,
            rawNormalizedResult: asInputJson(
              buildRawNormalizedResult({
                provider: providerResult.provider,
                model: providerResult.model,
                ok: false,
                category: providerResult.category,
              }),
            ),
          },
        });
        await this.safeAudit("ai_review_requested", userId, ref, {
          result: "failure",
          category: providerResult.category,
          runId: run.id,
          headSha,
        });
        return {
          ok: false,
          error: "provider_failed",
          category: providerResult.category,
        };
      }

      const { findings: validated, groundingDropped } =
        validateProviderFindings(providerResult.findings, knowledge);
      const highValue = filterHighValueFindings(validated);
      const actionable = filterSelfContradictingFindings(highValue);
      const lineMap = buildDiffLineMap(prioritized);
      const allowedPaths = new Set(prioritized.map((f) => f.path));
      const lineOk = filterValidLineFindings(actionable, lineMap, allowedPaths);
      const verified = await this.verifyFindings(lineOk, chunks);
      const fingerprinted = verified.map((finding) => ({
        ...finding,
        fingerprint: fingerprintFinding({
          gitlabInstanceId: ref.gitlabInstanceId,
          gitlabProjectId: ref.gitlabProjectId,
          mrIid: ref.iid,
          reviewedHeadSha: headSha,
          finding,
        }),
      }));
      const unique = dedupeFindings(fingerprinted);

      // Dedupe against prior successful run on same SHA.
      const priorFingerprints = new Set(
        (
          await this.prisma.aiFinding.findMany({
            where: {
              run: {
                gitlabInstanceId: ref.gitlabInstanceId,
                gitlabProjectId: ref.gitlabProjectId,
                mrIid: ref.iid,
                reviewedHeadSha: headSha,
                status: "succeeded",
                id: { not: run.id },
              },
            },
            select: { fingerprint: true },
          })
        ).map((row) => row.fingerprint),
      );
      const toPersist = unique.filter(
        (finding) => !priorFingerprints.has(finding.fingerprint),
      );

      if (toPersist.length > 0) {
        await this.prisma.aiFinding.createMany({
          data: toPersist.map((finding) => ({
            runId: run.id,
            severity: finding.severity,
            category: finding.category,
            file: finding.file,
            lineStart: finding.lineStart,
            lineEnd: finding.lineEnd,
            evidence: sanitizeFindingText(finding.evidence),
            explanation: sanitizeFindingText(finding.explanation),
            suggestion: sanitizeFindingText(finding.suggestion),
            confidence: finding.confidence,
            fingerprint: finding.fingerprint,
            grounded: finding.grounded,
            knowledgeSource: finding.knowledgeSource,
            knowledgeTitle: finding.knowledgeTitle,
            groundingSummary:
              finding.groundingSummary === null
                ? null
                : sanitizeFindingText(finding.groundingSummary),
          })),
        });
      }

      const warningParts: string[] = [];
      // Counts matter here: "0 findings" is only debuggable when the operator
      // can see how many the model produced and where they were filtered out.
      const dropped = (code: string, before: number, after: number): void => {
        if (before > after) {
          warningParts.push(`${code}:${before - after}`);
        }
      };
      if (truncated) {
        warningParts.push("diff_truncated");
      }
      dropped(
        "invalid_findings_dropped",
        providerResult.findings.length,
        validated.length,
      );
      dropped("low_value_findings_dropped", validated.length, highValue.length);
      dropped("false_positive_dropped", highValue.length, actionable.length);
      dropped("invalid_lines_dropped", actionable.length, lineOk.length);
      dropped("unverified_findings_dropped", lineOk.length, verified.length);
      if (groundingDropped > 0) {
        warningParts.push("grounding_dropped");
      }
      if (knowledge.length === 0) {
        warningParts.push("no_knowledge_retrieved");
      }
      if (nonVietnameseOutput) {
        warningParts.push("non_vietnamese_output");
      }

      await this.prisma.aiReviewRun.update({
        where: { id: run.id },
        data: {
          status: "succeeded",
          completedAt,
          latencyMs,
          chunkCount: chunks.length,
          knowledgeChunkCount: knowledge.length,
          knowledgeSources: [
            ...new Set(knowledge.map((chunk) => chunk.sourcePath)),
          ],
          findingCount: toPersist.length,
          warningSafe:
            warningParts.length > 0 ? warningParts.join(",") : null,
          promptVersion: prompts.promptVersion,
          model: providerResult.model,
          provider: providerResult.provider,
          rawNormalizedResult: asInputJson(
            buildRawNormalizedResult({
              provider: providerResult.provider,
              model: providerResult.model,
              ok: true,
              findings: unique,
            }),
          ),
        },
      });

      await this.safeAudit("ai_review_requested", userId, ref, {
        result: "success",
        runId: run.id,
        headSha,
        findingCount: toPersist.length,
      });

      return { ok: true, runId: run.id };
    } catch {
      const completedAt = new Date();
      await this.prisma.aiReviewRun.update({
        where: { id: run.id },
        data: {
          status: "failed",
          completedAt,
          latencyMs: completedAt.getTime() - startedAt.getTime(),
          errorCategorySafe: "upstream",
        },
      });
      await this.safeAudit("ai_review_requested", userId, ref, {
        result: "failure",
        category: "upstream",
        runId: run.id,
        headSha,
      });
      return { ok: false, error: "upstream" };
    }
  }

  async setFindingFeedback(
    userId: string,
    findingId: string,
    state: AiFindingFeedbackState,
  ): Promise<AiFindingFeedbackResult> {
    const finding = await this.prisma.aiFinding.findUnique({
      where: { id: findingId },
      include: { run: true },
    });
    if (finding === null) {
      return { ok: false, error: "not_found" };
    }

    const detail = await this.workspace.getDetail(userId, {
      gitlabInstanceId: finding.run.gitlabInstanceId,
      gitlabProjectId: finding.run.gitlabProjectId,
      iid: finding.run.mrIid,
    });
    if ("kind" in detail) {
      return { ok: false, error: "not_found" };
    }

    await this.prisma.aiFinding.update({
      where: { id: findingId },
      data: { userState: state },
    });

    await this.safeAudit("ai_finding_feedback", userId, {
      gitlabInstanceId: finding.run.gitlabInstanceId,
      gitlabProjectId: finding.run.gitlabProjectId,
      iid: finding.run.mrIid,
    }, {
      result: "success",
      findingId,
      runId: finding.runId,
      userState: state,
    });

    return { ok: true };
  }

  private toRunView(
    run: {
      id: string;
      status: string;
      reviewedHeadSha: string;
      provider: string;
      model: string;
      promptVersion: string;
      findingCount: number;
      knowledgeChunkCount: number;
      knowledgeSources: string[];
      latencyMs: number | null;
      warningSafe: string | null;
      errorCategorySafe: string | null;
      startedAt: Date | null;
      completedAt: Date | null;
      findings: Array<{
        id: string;
        severity: string;
        category: string;
        file: string;
        lineStart: number;
        lineEnd: number;
        evidence: string;
        explanation: string;
        suggestion: string;
        confidence: number;
        fingerprint: string;
        userState: string;
        grounded: boolean;
        knowledgeSource: string | null;
        knowledgeTitle: string | null;
        groundingSummary: string | null;
      }>;
    },
    stale: boolean,
  ): AiReviewRunView {
    return {
      id: run.id,
      status: stale ? "stale" : run.status,
      reviewedHeadSha: run.reviewedHeadSha,
      provider: run.provider,
      model: run.model,
      promptVersion: run.promptVersion,
      findingCount: run.findingCount,
      knowledgeChunkCount: run.knowledgeChunkCount,
      knowledgeSources: run.knowledgeSources,
      latencyMs: run.latencyMs,
      warningSafe: run.warningSafe,
      errorCategorySafe: run.errorCategorySafe,
      startedAt: run.startedAt?.toISOString() ?? null,
      completedAt: run.completedAt?.toISOString() ?? null,
      stale,
      groundedFindingCount: run.findings.filter((finding) => finding.grounded)
        .length,
      findings: run.findings.map(
        (finding): AiFindingView => ({
          id: finding.id,
          severity: finding.severity,
          category: finding.category,
          file: finding.file,
          lineStart: finding.lineStart,
          lineEnd: finding.lineEnd,
          evidence: finding.evidence,
          explanation: finding.explanation,
          suggestion: finding.suggestion,
          confidence: finding.confidence,
          fingerprint: finding.fingerprint,
          userState: finding.userState,
          grounded: finding.grounded,
          knowledgeSource: finding.knowledgeSource,
          knowledgeTitle: finding.knowledgeTitle,
          groundingSummary: finding.groundingSummary,
        }),
      ),
    };
  }

  /**
   * Fact-check candidate findings with a second model pass. Any failure keeps
   * the original list: verification may only remove noise, never hide review
   * output because the provider hiccuped.
   */
  private async verifyFindings(
    findings: readonly ValidatedFinding[],
    chunks: readonly AiDiffChunk[],
  ): Promise<ValidatedFinding[]> {
    if (
      !this.config.verifyFindings ||
      findings.length === 0 ||
      findings.length > MAX_VERIFIED_FINDINGS ||
      this.provider.verify === undefined
    ) {
      return [...findings];
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.timeoutMs);
    try {
      const result = await this.provider.verify({
        systemPrompt: buildVerificationSystemPrompt(),
        userPrompt: buildVerificationUserPrompt({ findings, chunks }),
        signal: controller.signal,
      });
      if (!result.ok) {
        return [...findings];
      }
      return applyVerificationVerdicts(findings, result.verdicts);
    } catch {
      return [...findings];
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolveKnowledgeProjectId(
    gitlabInstanceId: string,
    codeGitlabProjectId: string,
  ): Promise<string> {
    return await new AllowlistAdminService(this.prisma).resolveKnowledgeProjectId(
      gitlabInstanceId,
      codeGitlabProjectId,
    );
  }

  private async actingReadClient(
    userId: string,
    gitlabInstanceId: string,
  ): Promise<GitLabReadClient> {
    const connection = await this.prisma.gitLabConnection.findFirst({
      where: { userId, gitlabInstanceId, status: "active" },
      include: { instance: true },
    });
    if (connection === null) {
      throw new ConnectionPolicyError("No active GitLab connection");
    }
    const origin = connection.instance.baseUrlNormalized;
    const pat = await this.credentials.getAccessToken(connection.id);
    return createGitLabReadClient({
      instance: {
        instanceId: connection.gitlabInstanceId,
        baseUrlNormalized: origin,
      },
      auth: createPatAuthAdapter(() => pat),
      ssrf: createSsrfGuard({
        allowlist: createGitLabAllowlist([
          {
            url: origin,
            internal: connection.instance.internal,
          },
        ]),
      }),
    });
  }

  private async safeAudit(
    action: "ai_review_requested" | "ai_finding_feedback",
    userId: string,
    ref: AiReviewRef,
    meta: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.audit.write(action, userId, {
        gitlabInstanceId: ref.gitlabInstanceId,
        gitlabProjectId: ref.gitlabProjectId,
        iid: ref.iid,
        ...meta,
      });
    } catch {
      // Audit must not break MR workspace.
    }
  }
}
