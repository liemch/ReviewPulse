/**
 * Corporate proxy support for NVIDIA outbound calls.
 *
 * Node's global `fetch` ignores HTTP(S)_PROXY unless `--use-env-proxy` is set.
 * ReviewPulse wires an explicit ProxyAgent for AI provider traffic only so
 * GitLab calls stay direct on internal networks.
 */

import { ProxyAgent, fetch as undiciFetch } from "undici";

/**
 * Resolve proxy URL. Prefer AI-specific override, then standard env vars.
 * Never log the raw value if it may contain credentials.
 */
export function resolveAiHttpsProxyUrl(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const candidates = [
    env.AI_HTTPS_PROXY,
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
  ];
  for (const raw of candidates) {
    const value = raw?.trim() ?? "";
    if (value.length > 0) {
      return value;
    }
  }
  return null;
}

/** Safe display form for logs (strip userinfo). */
export function maskProxyUrlForLog(proxyUrl: string): string {
  try {
    const url = new URL(proxyUrl);
    if (url.username || url.password) {
      url.username = "***";
      url.password = "***";
    }
    return url.toString();
  } catch {
    return "[invalid-proxy-url]";
  }
}

export type CreateAiFetchOptions = {
  readonly proxyUrl?: string | null;
  readonly fetchFn?: typeof fetch;
};

/**
 * Build a fetch implementation. When `proxyUrl` is set, routes through undici ProxyAgent.
 */
export function createAiFetch(
  options: CreateAiFetchOptions = {},
): typeof fetch {
  if (options.fetchFn) {
    return options.fetchFn;
  }

  const proxyUrl = options.proxyUrl ?? null;
  if (!proxyUrl) {
    return globalThis.fetch.bind(globalThis);
  }

  const agent = new ProxyAgent(proxyUrl);
  const proxied = ((
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ): Promise<Response> => {
    return undiciFetch(input as string | URL, {
      ...(init as object),
      dispatcher: agent,
    }) as unknown as Promise<Response>;
  }) as typeof fetch;

  return proxied;
}
