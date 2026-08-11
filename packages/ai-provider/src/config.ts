/**
 * AI provider configuration — fail-fast for nvidia; never log secret values.
 */

export type AiProviderKind = "mock" | "nvidia";

export type AiProviderConfig = {
  readonly provider: AiProviderKind;
  readonly baseUrl: string | null;
  readonly model: string;
  readonly apiKey: string | null;
  readonly timeoutMs: number;
  readonly maxInputBytes: number;
  readonly kbMaxChunks: number;
  readonly kbMaxChars: number;
  readonly kbPerChunkChars: number;
  /** Run a second model pass that fact-checks candidate findings. */
  readonly verifyFindings: boolean;
};

export type AiConfigIssue = { readonly key: string; readonly message: string };

export const AI_CONFIG_DEFAULTS = {
  AI_PROVIDER: "mock" as AiProviderKind,
  AI_TIMEOUT_MS: 120_000,
  AI_MAX_INPUT_BYTES: 120_000,
  AI_KB_MAX_CHUNKS: 10,
  AI_KB_MAX_CHARS: 12_000,
  AI_KB_PER_CHUNK_CHARS: 2_000,
  AI_VERIFY_FINDINGS: true,
  AI_MODEL_MOCK: "mock-review-v1",
} as const;

function parseBoolean(
  env: Record<string, string | undefined>,
  key: string,
  fallback: boolean,
): boolean {
  const raw = env[key]?.trim().toLowerCase() ?? "";
  if (raw.length === 0) {
    return fallback;
  }
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function parsePositiveInt(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
): number {
  const raw = env[key]?.trim() ?? "";
  if (raw.length === 0) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${key} must be a positive integer`);
  }
  return parsed;
}

/**
 * Load AI config. Throws if `AI_PROVIDER=nvidia` and required fields are missing.
 * Never falls back to another provider.
 */
export function loadAiProviderConfig(
  env: Record<string, string | undefined> = process.env,
): AiProviderConfig {
  const issues = validateAiProviderEnv(env);
  if (issues.length > 0) {
    throw new Error(
      `AI provider config invalid: ${issues.map((i) => `${i.key}: ${i.message}`).join("; ")}`,
    );
  }

  const rawProvider = (env.AI_PROVIDER?.trim() || AI_CONFIG_DEFAULTS.AI_PROVIDER).toLowerCase();
  const provider = rawProvider as AiProviderKind;
  const model =
    env.AI_MODEL?.trim() ||
    (provider === "mock" ? AI_CONFIG_DEFAULTS.AI_MODEL_MOCK : "");

  return {
    provider,
    baseUrl: env.AI_BASE_URL?.trim() || null,
    model,
    apiKey: env.AI_API_KEY?.trim() || null,
    timeoutMs: parsePositiveInt(
      env,
      "AI_TIMEOUT_MS",
      AI_CONFIG_DEFAULTS.AI_TIMEOUT_MS,
    ),
    maxInputBytes: parsePositiveInt(
      env,
      "AI_MAX_INPUT_BYTES",
      AI_CONFIG_DEFAULTS.AI_MAX_INPUT_BYTES,
    ),
    kbMaxChunks: parsePositiveInt(
      env,
      "AI_KB_MAX_CHUNKS",
      AI_CONFIG_DEFAULTS.AI_KB_MAX_CHUNKS,
    ),
    kbMaxChars: parsePositiveInt(
      env,
      "AI_KB_MAX_CHARS",
      AI_CONFIG_DEFAULTS.AI_KB_MAX_CHARS,
    ),
    kbPerChunkChars: parsePositiveInt(
      env,
      "AI_KB_PER_CHUNK_CHARS",
      AI_CONFIG_DEFAULTS.AI_KB_PER_CHUNK_CHARS,
    ),
    verifyFindings: parseBoolean(
      env,
      "AI_VERIFY_FINDINGS",
      AI_CONFIG_DEFAULTS.AI_VERIFY_FINDINGS,
    ),
  };
}

/** Collect config issues without throwing (for env preflight). */
export function validateAiProviderEnv(
  env: Record<string, string | undefined>,
): AiConfigIssue[] {
  const issues: AiConfigIssue[] = [];
  const raw = (env.AI_PROVIDER?.trim() || AI_CONFIG_DEFAULTS.AI_PROVIDER).toLowerCase();
  if (raw !== "mock" && raw !== "nvidia") {
    issues.push({
      key: "AI_PROVIDER",
      message: "must be mock or nvidia",
    });
    return issues;
  }

  for (const key of [
    "AI_TIMEOUT_MS",
    "AI_MAX_INPUT_BYTES",
    "AI_KB_MAX_CHUNKS",
    "AI_KB_MAX_CHARS",
    "AI_KB_PER_CHUNK_CHARS",
  ] as const) {
    const value = env[key]?.trim() ?? "";
    if (value.length === 0) {
      continue;
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      issues.push({ key, message: "must be a positive integer when set" });
    }
  }

  if (raw === "nvidia") {
    if (!(env.AI_BASE_URL?.trim())) {
      issues.push({ key: "AI_BASE_URL", message: "required when AI_PROVIDER=nvidia" });
    } else {
      try {
        const url = new URL(env.AI_BASE_URL.trim());
        if (url.protocol !== "https:" && url.protocol !== "http:") {
          issues.push({ key: "AI_BASE_URL", message: "must be http(s)" });
        }
      } catch {
        issues.push({ key: "AI_BASE_URL", message: "must be a valid URL" });
      }
    }
    if (!(env.AI_MODEL?.trim())) {
      issues.push({ key: "AI_MODEL", message: "required when AI_PROVIDER=nvidia" });
    }
    if (!(env.AI_API_KEY?.trim())) {
      issues.push({ key: "AI_API_KEY", message: "required when AI_PROVIDER=nvidia" });
    }
  }

  return issues;
}
