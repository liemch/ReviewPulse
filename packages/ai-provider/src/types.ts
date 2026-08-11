/** Shared request/response types for AI review providers. */

export type AiSeverity = "low" | "medium" | "high" | "critical";

export type AiFindingCategory =
  | "bug"
  | "security"
  | "test_gap"
  | "architecture"
  | "perf"
  | "style"
  | "other";

export type AiDiffChunk = {
  readonly path: string;
  readonly language: string | null;
  readonly diff: string;
};

export type AiKnowledgeContext = {
  readonly sourcePath: string;
  readonly title: string;
  readonly knowledgeType: "authoritative" | "repository_context";
  readonly content: string;
};

export type AiReviewRequest = {
  readonly mrTitle: string;
  readonly mrDescription: string | null;
  readonly headSha: string;
  readonly promptVersion: string;
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly chunks: readonly AiDiffChunk[];
  readonly knowledge: readonly AiKnowledgeContext[];
  readonly signal?: AbortSignal;
};

export type AiProviderFinding = {
  readonly severity: AiSeverity;
  readonly category: AiFindingCategory;
  readonly file: string;
  readonly line_start: number;
  readonly line_end: number;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly confidence: number;
  readonly grounded?: boolean;
  readonly knowledge_source?: string | null;
  readonly knowledge_title?: string | null;
  readonly grounding_summary?: string | null;
};

export type AiReviewProviderResult =
  | {
      readonly ok: true;
      readonly findings: readonly AiProviderFinding[];
      readonly model: string;
      readonly provider: string;
      readonly rawNotes?: string;
    }
  | {
      readonly ok: false;
      readonly category:
        | "timeout"
        | "rate_limited"
        | "upstream"
        | "malformed"
        | "invalid_schema"
        | "aborted"
        | "config";
      readonly provider: string;
      readonly model: string;
    };

export type AiProviderErrorCategory =
  | "timeout"
  | "rate_limited"
  | "upstream"
  | "malformed"
  | "invalid_schema"
  | "aborted"
  | "config";

/** Second-pass check of candidate findings against the code they cite. */
export type AiVerificationRequest = {
  readonly systemPrompt: string;
  readonly userPrompt: string;
  readonly signal?: AbortSignal;
};

export type AiVerificationVerdict = {
  readonly id: number;
  readonly valid: boolean;
  readonly reason?: string;
};

export type AiVerificationResult =
  | {
      readonly ok: true;
      readonly verdicts: readonly AiVerificationVerdict[];
    }
  | {
      readonly ok: false;
      readonly category: AiProviderErrorCategory;
    };

export interface AIReviewProvider {
  readonly name: string;
  readonly model: string;
  review(input: AiReviewRequest): Promise<AiReviewProviderResult>;
  /** Optional: providers without a verifier keep every candidate finding. */
  verify?(input: AiVerificationRequest): Promise<AiVerificationResult>;
}
