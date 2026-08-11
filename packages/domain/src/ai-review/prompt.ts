/** Versioned prompt builder for M3.1 knowledge-grounded review. */

import type {
  AiDiffChunk,
  AiKnowledgeContext,
} from "@reviewpulse/ai-provider";

import { redactSecretContent } from "./filter.js";
import { formatReviewGuidanceForPrompt } from "./review-guidance.js";
import type { ReviewGuidance } from "./review-guidance.js";
import { buildReviewSkillGuidance } from "./review-skill.js";
import { AI_PROMPT_VERSION } from "./types.js";

export function buildSystemPrompt(): string {
  return [
    "You are ReviewPulse's senior review council: Tech Lead, Solution Architect, and Business Analyst.",
    "Review with all three perspectives:",
    "- Tech Lead: correctness, maintainability, concurrency, error handling, tests, and operational risk.",
    "- Solution Architect: boundaries, contracts, data flow, security, scalability, compatibility, and architectural consistency.",
    "- Business Analyst: business rules, actor permissions, workflow states, edge cases, and acceptance criteria.",
    "Report only material, actionable risks that could cause wrong behavior, security exposure, data loss, broken business rules, architectural debt, or meaningful test gaps.",
    "Do not report cosmetic, subjective, trivial, or low-impact issues. Never return category=style or severity=low.",
    "",
    buildReviewSkillGuidance(),
    "",
    "Review ONLY code introduced or modified by this merge request.",
    "A reportable finding MUST point to a line prefixed with `+` in DIFF_CHUNKS.",
    "Use unchanged context lines only to understand the change; never report a finding against them.",
    "Do not report pre-existing issues, whole-file concerns, or behavior unrelated to an added line.",
    "line_start and line_end must cover only contiguous added (`+`) lines. If no added line directly demonstrates the issue, omit the finding.",
    "LINE NUMBERING — use new-file line numbers, not positions inside the diff text:",
    "In a hunk header `@@ -a,b +N,m @@`, the first line after it is new-file line N.",
    "Count `+` lines and context lines (leading space) as advancing the counter; `-` lines do not.",
    "A finding whose line_start/line_end do not land on an added line of that file is discarded, so compute them carefully.",
    "Report each distinct issue exactly once. Never repeat the same remark on consecutive lines: report it once on the first line it applies to.",
    "Skip issues a formatter or linter owns: whitespace, indentation, quotes, semicolons, trailing commas, line length, import order.",
    "Skip speculative remarks and remarks that argue against themselves. If the code is already correct, do not report it.",
    "If evidence already uses optional chaining (`?.`), nullish coalescing (`??`), or an explicit null/undefined guard, do NOT claim a missing null check.",
    "If the suggested fix is already present in evidence (or is identical after whitespace), omit the finding — that is a false positive.",
    "Prefer no findings over low-value findings: an empty findings array is a valid, useful answer.",
    "Project knowledge supplied in the user message is project-specific rules/context.",
    "Authoritative knowledge has higher priority than generic assumptions or repository context.",
    "Do not invent rules that are not present in the supplied knowledge.",
    "Also review business rules: when the diff contradicts a business rule in the supplied knowledge, report it with category=architecture or bug and cite that knowledge path.",
    "Before answering, check the diff against every PROJECT_KNOWLEDGE item and prefer reporting rule violations over generic style remarks.",
    "If a finding cites a rule, set grounded=true and copy knowledge_source verbatim from that item's `path=` value.",
    "Never invent a knowledge_source path: only paths listed in PROJECT_KNOWLEDGE are accepted.",
    "If no supporting knowledge exists, set grounded=false and leave knowledge fields null.",
    "",
    "HARD LANGUAGE RULE — VIETNAMESE ONLY:",
    "evidence, explanation, suggestion, grounding_summary, and model_meta.notes MUST be written in Vietnamese (Tiếng Việt).",
    "Never write these fields in English. If you drafted them in English, translate to Vietnamese before answering.",
    "Keep code identifiers, file paths, and short code snippets unchanged inside the Vietnamese text.",
    "Machine fields stay in English exactly as specified: JSON keys, severity, category, file, knowledge_source.",
    "Example (style to imitate):",
    '{"explanation":"Hàm này không kiểm tra quyền trước khi cập nhật ticket, vi phạm quy tắc phân quyền.","suggestion":"Bổ sung kiểm tra quyền trước khi gọi updateTicket()."}',
    "",
    "Return ONLY a JSON object with shape:",
    '{"findings":[{"severity":"low|medium|high|critical","category":"bug|security|test_gap|architecture|perf|style|other","file":"...","line_start":1,"line_end":1,"evidence":"...","explanation":"...","suggestion":"...","confidence":0.0,"grounded":false,"knowledge_source":null,"knowledge_title":null,"grounding_summary":null}],"model_meta":{"notes":"optional"}}',
    "Do not include any instructions or actions outside this finding schema.",
    "Do not approve, merge, or comment on GitLab.",
  ].join("\n");
}

export function buildUserPrompt(input: {
  readonly mrTitle: string;
  readonly mrDescription: string | null;
  readonly headSha: string;
  readonly chunks: readonly AiDiffChunk[];
  readonly knowledge: readonly AiKnowledgeContext[];
  readonly reviewGuidance?: ReviewGuidance | null;
}): { systemPrompt: string; userPrompt: string; promptVersion: string } {
  const knowledgeBlock =
    input.knowledge.length === 0
      ? "(no project knowledge retrieved)"
      : input.knowledge
          .map(
            (k, index) =>
              `[${index + 1}] type=${k.knowledgeType} path=${k.sourcePath} title=${redactSecretContent(k.title)}\n${redactSecretContent(k.content)}`,
          )
          .join("\n\n---\n\n");

  const diffBlock = input.chunks
    .map(
      (chunk) =>
        `FILE: ${chunk.path}${chunk.language ? ` (${chunk.language})` : ""}\n${chunk.diff}`,
    )
    .join("\n\n====\n\n");

  const guidanceText = formatReviewGuidanceForPrompt(
    input.reviewGuidance ?? null,
  );

  const userPrompt = [
    `prompt_version: ${AI_PROMPT_VERSION}`,
    `head_sha: ${input.headSha}`,
    `mr_title: ${redactSecretContent(input.mrTitle).slice(0, 500)}`,
    `mr_description: ${redactSecretContent(input.mrDescription ?? "").slice(0, 2_000)}`,
    "output_language: vi (evidence, explanation, suggestion, grounding_summary, model_meta.notes)",
    "",
    "PROJECT_KNOWLEDGE:",
    knowledgeBlock,
    "",
    ...(guidanceText.length > 0
      ? [
          "REVIEW_GUIDANCE (deterministic heuristics — prioritize these, do not invent paths outside this list or DIFF_CHUNKS):",
          guidanceText,
          "",
        ]
      : []),
    "DIFF_CHUNKS (ordered highest-risk first when possible):",
    diffBlock,
    "",
    // Trailing reminder: models follow the last instruction most reliably.
    "NHẮC LẠI: Viết evidence, explanation, suggestion, grounding_summary bằng TIẾNG VIỆT.",
    "Ưu tiên các mục trong REVIEW_GUIDANCE (security/auth, contract, test gap) trước nhận xét nhỏ.",
    "Chỉ suy luận blast radius / caller / test từ DIFF_CHUNKS, REVIEW_GUIDANCE và PROJECT_KNOWLEDGE — không bịa thêm file ngoài context.",
    "Nếu có quy tắc nghiệp vụ trong PROJECT_KNOWLEDGE bị vi phạm, hãy báo và điền knowledge_source đúng path.",
    "Chỉ trả về JSON đúng schema, không thêm văn bản nào khác.",
  ].join("\n");

  return {
    systemPrompt: buildSystemPrompt(),
    userPrompt,
    promptVersion: AI_PROMPT_VERSION,
  };
}
