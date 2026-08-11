/**
 * NVIDIA NIM provider via OpenAI-compatible chat completions.
 * API key never logged; errors are redacted.
 */

import type {
  AIReviewProvider,
  AiProviderErrorCategory,
  AiProviderFinding,
  AiReviewProviderResult,
  AiReviewRequest,
  AiVerificationRequest,
  AiVerificationResult,
  AiVerificationVerdict,
} from "./types.js";

export type NvidiaNimDeps = {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly fetchFn?: typeof fetch;
  /** Max 429 retries (bounded). */
  readonly maxRateLimitRetries?: number;
  /**
   * Completion budget. Nemotron samples often use large values with thinking;
   * for structured JSON review we keep a smaller default.
   */
  readonly maxTokens?: number;
};

function redactSecrets(text: string, apiKey: string): string {
  return text.split(apiKey).join("[REDACTED]");
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    }
    throw new Error("malformed");
  }
}

function isFinding(value: unknown): value is AiProviderFinding {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const row = value as Record<string, unknown>;
  return (
    typeof row.severity === "string" &&
    typeof row.category === "string" &&
    typeof row.file === "string" &&
    typeof row.line_start === "number" &&
    typeof row.line_end === "number" &&
    typeof row.evidence === "string" &&
    typeof row.explanation === "string" &&
    typeof row.suggestion === "string" &&
    typeof row.confidence === "number"
  );
}

function isConnectTimeout(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (/connect timeout/i.test(error.message)) return true;
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    if (
      cause.name === "ConnectTimeoutError" ||
      /connect timeout/i.test(cause.message)
    ) {
      return true;
    }
    const code = (cause as { code?: unknown }).code;
    if (code === "UND_ERR_CONNECT_TIMEOUT") return true;
  }
  return false;
}

export class NvidiaNimAiReviewProvider implements AIReviewProvider {
  readonly name = "nvidia";
  readonly model: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly maxRateLimitRetries: number;
  private readonly maxTokens: number;

  constructor(deps: NvidiaNimDeps) {
    this.baseUrl = deps.baseUrl.replace(/\/$/, "");
    this.model = deps.model;
    this.apiKey = deps.apiKey;
    this.timeoutMs = deps.timeoutMs;
    this.fetchFn = deps.fetchFn ?? fetch;
    this.maxRateLimitRetries = deps.maxRateLimitRetries ?? 2;
    this.maxTokens = deps.maxTokens ?? 4096;
  }

  async review(input: AiReviewRequest): Promise<AiReviewProviderResult> {
    const parsed = await this.chatJson(
      input.systemPrompt,
      input.userPrompt,
      input.signal,
    );
    if (!parsed.ok) {
      return {
        ok: false,
        category: parsed.category,
        provider: this.name,
        model: this.model,
      };
    }

    const findingsRaw = (parsed.value as { findings?: unknown }).findings;
    if (!Array.isArray(findingsRaw)) {
      return {
        ok: false,
        category: "invalid_schema",
        provider: this.name,
        model: this.model,
      };
    }

    const findings: AiProviderFinding[] = [];
    for (const item of findingsRaw) {
      if (isFinding(item)) {
        findings.push(item);
      }
    }

    return {
      ok: true,
      findings,
      provider: this.name,
      model: this.model,
    };
  }

  async verify(input: AiVerificationRequest): Promise<AiVerificationResult> {
    const parsed = await this.chatJson(
      input.systemPrompt,
      input.userPrompt,
      input.signal,
    );
    if (!parsed.ok) {
      return { ok: false, category: parsed.category };
    }

    const raw = (parsed.value as { verdicts?: unknown }).verdicts;
    if (!Array.isArray(raw)) {
      return { ok: false, category: "invalid_schema" };
    }

    const verdicts: AiVerificationVerdict[] = [];
    for (const item of raw) {
      if (item === null || typeof item !== "object") {
        continue;
      }
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "number" || typeof row.valid !== "boolean") {
        continue;
      }
      verdicts.push(
        typeof row.reason === "string"
          ? { id: row.id, valid: row.valid, reason: row.reason }
          : { id: row.id, valid: row.valid },
      );
    }

    return { ok: true, verdicts };
  }

  private async chatJson(
    systemPrompt: string,
    userPrompt: string,
    signal?: AbortSignal,
  ): Promise<
    | { ok: true; value: Record<string, unknown> }
    | { ok: false; category: AiProviderErrorCategory }
  > {
    const endpoint = `${this.baseUrl}/chat/completions`;
    let attempt = 0;

    while (true) {
      if (signal?.aborted) {
        return { ok: false, category: "aborted" };
      }

      const controller = new AbortController();
      const onAbort = (): void => controller.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        // Align with NVIDIA Nemotron sample (OpenAI-compatible), but:
        // - stream=false for structured parse
        // - enable_thinking=false so JSON lands in message.content (not reasoning_content)
        const response = await this.fetchFn(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${this.apiKey}`,
          },
          body: JSON.stringify({
            model: this.model,
            temperature: 0.1,
            top_p: 0.95,
            max_tokens: this.maxTokens,
            stream: false,
            response_format: { type: "json_object" },
            chat_template_kwargs: { enable_thinking: false },
            messages: [
              { role: "system", content: systemPrompt },
              { role: "user", content: userPrompt },
            ],
          }),
          signal: controller.signal,
        });

        if (response.status === 429 && attempt < this.maxRateLimitRetries) {
          attempt += 1;
          const retryAfter = Number(response.headers.get("retry-after") ?? "1");
          await sleep(
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter, 30) * 1000
              : 1000 * attempt,
            signal,
          );
          continue;
        }

        if (response.status === 429) {
          return { ok: false, category: "rate_limited" };
        }

        if (!response.ok) {
          return { ok: false, category: "upstream" };
        }

        const payload = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = payload.choices?.[0]?.message?.content;
        if (typeof content !== "string" || content.trim().length === 0) {
          return { ok: false, category: "malformed" };
        }

        let parsed: unknown;
        try {
          parsed = extractJsonObject(content);
        } catch {
          return { ok: false, category: "malformed" };
        }

        if (parsed === null || typeof parsed !== "object") {
          return { ok: false, category: "invalid_schema" };
        }

        return { ok: true, value: parsed as Record<string, unknown> };
      } catch (error) {
        const message =
          error instanceof Error
            ? redactSecrets(error.message, this.apiKey)
            : "upstream";
        if (error instanceof DOMException && error.name === "AbortError") {
          return {
            ok: false,
            category: signal?.aborted ? "aborted" : "timeout",
          };
        }
        if (isConnectTimeout(error)) {
          return { ok: false, category: "timeout" };
        }
        void message;
        return { ok: false, category: "upstream" };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    }
  }
}
