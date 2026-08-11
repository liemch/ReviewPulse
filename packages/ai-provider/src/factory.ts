import { loadAiProviderConfig, type AiProviderConfig } from "./config.js";
import { MockAiReviewProvider } from "./mock.js";
import { NvidiaNimAiReviewProvider } from "./nvidia-nim.js";
import { createAiFetch, resolveAiHttpsProxyUrl } from "./proxy-fetch.js";
import type { AIReviewProvider } from "./types.js";

export function createAiReviewProvider(
  env: Record<string, string | undefined> = process.env,
  config: AiProviderConfig = loadAiProviderConfig(env),
): AIReviewProvider {
  if (config.provider === "mock") {
    return new MockAiReviewProvider("success", config.model);
  }

  if (
    config.baseUrl === null ||
    config.apiKey === null ||
    config.model.length === 0
  ) {
    throw new Error("nvidia provider requires AI_BASE_URL, AI_MODEL, AI_API_KEY");
  }

  const proxyUrl = resolveAiHttpsProxyUrl(env);
  return new NvidiaNimAiReviewProvider({
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    timeoutMs: config.timeoutMs,
    fetchFn: createAiFetch({ proxyUrl }),
  });
}
