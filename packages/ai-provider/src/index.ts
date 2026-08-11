export type {
  AIReviewProvider,
  AiDiffChunk,
  AiFindingCategory,
  AiKnowledgeContext,
  AiProviderErrorCategory,
  AiProviderFinding,
  AiReviewProviderResult,
  AiReviewRequest,
  AiSeverity,
  AiVerificationRequest,
  AiVerificationResult,
  AiVerificationVerdict,
} from "./types.js";
export {
  AI_CONFIG_DEFAULTS,
  loadAiProviderConfig,
  validateAiProviderEnv,
  type AiConfigIssue,
  type AiProviderConfig,
  type AiProviderKind,
} from "./config.js";
export { MockAiReviewProvider, type MockAiReviewMode } from "./mock.js";
export { NvidiaNimAiReviewProvider, type NvidiaNimDeps } from "./nvidia-nim.js";
export { createAiReviewProvider } from "./factory.js";
export {
  createAiFetch,
  maskProxyUrlForLog,
  resolveAiHttpsProxyUrl,
  type CreateAiFetchOptions,
} from "./proxy-fetch.js";

export const PACKAGE_NAME = "@reviewpulse/ai-provider" as const;
