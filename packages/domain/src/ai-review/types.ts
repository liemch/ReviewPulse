/** M3 AI review domain types. */

export const AI_PROMPT_VERSION = "m3.1-kb-v11" as const;

export type AiFindingFeedbackState =
  | "accepted"
  | "dismissed"
  | "false_positive";

export type AiReviewRef = {
  readonly gitlabInstanceId: string;
  readonly gitlabProjectId: string;
  readonly iid: number;
};

export type FilteredDiffFile = {
  readonly path: string;
  readonly language: string | null;
  readonly diff: string;
  readonly excluded: boolean;
  readonly excludeReason: string | null;
};

export type DiffLineMap = Map<string, Set<number>>;

export type KnowledgeChunkView = {
  readonly sourcePath: string;
  readonly title: string;
  readonly knowledgeType: "authoritative" | "repository_context";
  readonly content: string;
};

export type AiFindingView = {
  readonly id: string;
  readonly severity: string;
  readonly category: string;
  readonly file: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly evidence: string;
  readonly explanation: string;
  readonly suggestion: string;
  readonly confidence: number;
  readonly fingerprint: string;
  readonly userState: string;
  readonly grounded: boolean;
  readonly knowledgeSource: string | null;
  readonly knowledgeTitle: string | null;
  readonly groundingSummary: string | null;
};

export type AiReviewRunView = {
  readonly id: string;
  readonly status: string;
  readonly reviewedHeadSha: string;
  readonly provider: string;
  readonly model: string;
  readonly promptVersion: string;
  readonly findingCount: number;
  readonly knowledgeChunkCount: number;
  /** KB doc paths sent to the model in this run. */
  readonly knowledgeSources: readonly string[];
  readonly latencyMs: number | null;
  readonly warningSafe: string | null;
  readonly errorCategorySafe: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly stale: boolean;
  readonly groundedFindingCount: number;
  readonly findings: readonly AiFindingView[];
};

export type AiReviewPanelView = {
  readonly aiEnabled: boolean;
  /** GitLab project the knowledge is indexed from (code project when unlinked). */
  readonly knowledgeProjectId: string;
  readonly knowledgeProjectPath: string | null;
  readonly knowledgeLinked: boolean;
  readonly knowledgeChunksAvailable: number;
  readonly latestRun: AiReviewRunView | null;
};
