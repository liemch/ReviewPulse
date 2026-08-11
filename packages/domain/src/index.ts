/**
 * WP3b GitLab connection + WP4 allowlist/enable services.
 */

import type { PrismaClient } from "@reviewpulse/db";
import {
  createPatCredentialProvider,
  type PatCredentialProvider,
} from "@reviewpulse/credentials";
import {
  AesGcmSecretSealer,
  createEnvKeyLoader,
  type SecretSealer,
} from "@reviewpulse/crypto";

export type {
  JobQueue,
  ProjectAccessService,
  ProjectRef,
  SyncJob,
  SyncJobSpec,
} from "./types.js";

export {
  AllowlistAdminService,
  type InstanceAllowlistRow,
  type ProjectAllowlistRow,
} from "./allowlist-admin.js";
export {
  DEFAULT_MEMBERSHIP_CACHE_NEGATIVE_TTL_SECONDS,
  DEFAULT_MEMBERSHIP_CACHE_TTL_SECONDS,
  membershipCacheNegativeTtlFromEnv,
  membershipCacheTtlFromEnv,
  parseMembershipCacheNegativeTtlSeconds,
  parseMembershipCacheTtlSeconds,
} from "./membership-cache-config.js";
export {
  MembershipCacheStore,
  type MembershipCacheLookup,
} from "./membership-cache.js";
export {
  MAX_SYNC_JOB_ATTEMPTS,
  PostgresJobQueue,
  PrismaJobQueue,
  PROJECT_SYNC_JOB_TYPE,
  sanitizeJobError,
} from "./job-queue.js";
export {
  COMMIT_COLD_START_SINCE,
  createDefaultSyncGitLabClient,
  normalizeAuthorEmail,
  PrismaSyncPersistence,
  SyncBlockedError,
  SyncOrchestrator,
  type SyncBlockedOutcome,
  type SyncBudget,
  type SyncCompletedOutcome,
  type SyncGitLabClient,
  type SyncGitLabClientFactory,
  type SyncOutcome,
  type SyncPausedOutcome,
  type SyncPersistence,
  type SyncProject,
} from "./sync-orchestrator.js";
export {
  SyncScheduler,
  type SyncScheduleResult,
  type SyncSchedulerOptions,
} from "./sync-scheduler.js";
export {
  ConnectionPolicyError,
  createGitLabIdentityProbe,
  GitLabConnectionService,
  type ConnectionView,
  type GitLabIdentityProbe,
  type TestConnectionResult,
} from "./gitlab-connection.js";
export {
  createAllowlistedProjectProbe,
  LiveProjectAccessService,
  probeAllowlistedProjectIds,
  type AllowlistedProbeResult,
  type AllowlistedProjectProbe,
  type ProjectListItem,
  type VisibleProject,
} from "./project-access.js";
export {
  KpiRulesStore,
  type LoadedKpiRuleSet,
} from "./kpi-rules.js";
export {
  AI_TAG_SUBJECT_REGEX,
  assertNoForbiddenMetricFields,
  calculateReferenceMetrics,
  countAiAssistedCommits,
  countCommitFrequency,
  FORBIDDEN_METRIC_KEYS,
  KPI_RULESET_ROLE,
  KPI_RULESET_VERSION,
  subjectHasAiTag,
  toPublicMetric,
  weekWindowAsiaHoChiMinh,
  type KpiRuleView,
  type MetricCommitInput,
  type MetricDto,
  type MetricStatus,
  type ReferenceRange,
} from "./metrics/index.js";
export {
  DashboardQueryService,
  type DashboardCommitRow,
  type DashboardEmailView,
  type DashboardFilters,
  type DashboardMrRow,
  type DashboardResult,
} from "./dashboard-query.js";
export {
  EmailAliasService,
  type UserEmailView,
} from "./email-alias.js";
export {
  evaluateMergeSafety,
  isApprovalsSatisfied,
  isPipelineStatusOk,
  isStaleReview,
  type MergeSafetyBlockReason,
  type MergeSafetyInput,
  type MergeSafetyResult,
} from "./merge-safety.js";
export {
  MrWorkspaceService,
  type MrAccessDenial,
  type MrDetailView,
  type MrListFilters,
  type MrListItem,
} from "./mr-workspace.js";
export {
  MrMutationService,
  type MrMutationAuditWriter,
  type MrMutationRef,
  type MrMutationResult,
} from "./mr-mutations.js";
export {
  AiReviewService,
  buildRawNormalizedResult,
  type AiFindingFeedbackResult,
  type AiReviewAuditWriter,
  type AiReviewRunResult,
} from "./ai-review/service.js";
export {
  AI_PROMPT_VERSION,
  type AiFindingFeedbackState,
  type AiFindingView,
  type AiReviewPanelView,
  type AiReviewRef,
  type AiReviewRunView,
} from "./ai-review/types.js";
export {
  containsSecretLikeValue,
  filterDiffFiles,
  redactSecretContent,
  sanitizeFindingText,
  shouldExcludePath,
} from "./ai-review/filter.js";
export { chunkFilteredDiffs } from "./ai-review/chunk.js";
export {
  dedupeFindings,
  fingerprintFinding,
} from "./ai-review/fingerprint.js";
export {
  buildDiffLineMap,
  filterValidLineFindings,
} from "./ai-review/line-validate.js";
export {
  validateProviderFinding,
  validateProviderFindings,
} from "./ai-review/schema.js";
export {
  applyVerificationVerdicts,
  buildVerificationSystemPrompt,
  buildVerificationUserPrompt,
  isActionableRejection,
  MAX_VERIFIED_FINDINGS,
  VERIFICATION_REJECT_CODES,
} from "./ai-review/verify.js";
export { buildSystemPrompt, buildUserPrompt } from "./ai-review/prompt.js";
export { buildReviewSkillGuidance } from "./ai-review/review-skill.js";
export {
  buildReviewGuidance,
  prioritizeDiffFiles,
  prioritizeChunks,
  SECURITY_KEYWORDS,
} from "./ai-review/review-guidance.js";
export {
  chunkMarkdownByHeading,
  classifyKnowledgeType,
  isKnowledgeCandidatePath,
} from "./ai-review/knowledge-source.js";
export {
  buildSearchTerms,
  ProjectKnowledgeRetriever,
  scoreKnowledgeChunkForTests,
} from "./ai-review/knowledge-retriever.js";
export {
  KNOWLEDGE_INDEX_VERSION,
  ProjectKnowledgeIndexer,
  type KnowledgeIndexResult,
} from "./ai-review/knowledge-indexer.js";

export function createDefaultSealer(
  env: Record<string, string | undefined> = process.env,
): SecretSealer {
  const loader = createEnvKeyLoader(env as NodeJS.ProcessEnv);
  return new AesGcmSecretSealer(loader);
}

export function createDefaultCredentialProvider(
  prisma: PrismaClient,
  sealer: SecretSealer = createDefaultSealer(),
): PatCredentialProvider {
  return createPatCredentialProvider({ prisma, sealer });
}

export type { PatCredentialProvider, SecretSealer };

export const PACKAGE_NAME = "@reviewpulse/domain" as const;
