/** Deterministic mock provider for CI/tests — never calls NVIDIA. */

import type {
  AIReviewProvider,
  AiReviewProviderResult,
  AiReviewRequest,
  AiVerificationRequest,
  AiVerificationResult,
} from "./types.js";

export type MockAiReviewMode =
  | "success"
  | "timeout"
  | "upstream"
  | "malformed"
  | "empty";

export class MockAiReviewProvider implements AIReviewProvider {
  readonly name = "mock";
  readonly model: string;

  constructor(
    private readonly mode: MockAiReviewMode = "success",
    model = "mock-review-v1",
  ) {
    this.model = model;
  }

  async review(input: AiReviewRequest): Promise<AiReviewProviderResult> {
    if (input.signal?.aborted) {
      return {
        ok: false,
        category: "aborted",
        provider: this.name,
        model: this.model,
      };
    }

    switch (this.mode) {
      case "timeout":
        return {
          ok: false,
          category: "timeout",
          provider: this.name,
          model: this.model,
        };
      case "upstream":
        return {
          ok: false,
          category: "upstream",
          provider: this.name,
          model: this.model,
        };
      case "malformed":
        return {
          ok: false,
          category: "malformed",
          provider: this.name,
          model: this.model,
        };
      case "empty":
        return {
          ok: true,
          findings: [],
          provider: this.name,
          model: this.model,
        };
      case "success":
      default:
        break;
    }

    const first = input.chunks[0];
    const knowledge = input.knowledge[0];
    const findings =
      first === undefined
        ? []
        : [
            {
              severity: "medium" as const,
              category: "bug" as const,
              file: first.path,
              line_start: 1,
              line_end: 1,
              evidence: "mock evidence",
              explanation: "Mock finding for CI.",
              suggestion: "Replace with a real review provider in local MVP.",
              confidence: 0.7,
              grounded: knowledge !== undefined,
              knowledge_source: knowledge?.sourcePath ?? null,
              knowledge_title: knowledge?.title ?? null,
              grounding_summary:
                knowledge === undefined
                  ? null
                  : `Aligned with ${knowledge.title}`,
            },
          ];

    return {
      ok: true,
      findings,
      provider: this.name,
      model: this.model,
    };
  }

  async verify(input: AiVerificationRequest): Promise<AiVerificationResult> {
    void input;
    return { ok: true, verdicts: [] };
  }
}
