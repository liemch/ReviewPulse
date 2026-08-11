import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  loadAiProviderConfig,
  validateAiProviderEnv,
} from "./config.js";
import { MockAiReviewProvider } from "./mock.js";
import { createAiReviewProvider } from "./factory.js";
import {
  maskProxyUrlForLog,
  resolveAiHttpsProxyUrl,
} from "./proxy-fetch.js";

describe("AI provider config", () => {
  it("defaults to mock without nvidia fields", () => {
    const config = loadAiProviderConfig({ AI_PROVIDER: "mock" });
    assert.equal(config.provider, "mock");
    assert.equal(config.apiKey, null);
  });

  it("fails fast when nvidia is missing required fields", () => {
    const issues = validateAiProviderEnv({ AI_PROVIDER: "nvidia" });
    assert.ok(issues.some((i) => i.key === "AI_BASE_URL"));
    assert.ok(issues.some((i) => i.key === "AI_MODEL"));
    assert.ok(issues.some((i) => i.key === "AI_API_KEY"));
    assert.throws(() => loadAiProviderConfig({ AI_PROVIDER: "nvidia" }));
  });

  it("does not silently fall back from nvidia to mock", () => {
    assert.throws(() =>
      createAiReviewProvider({
        AI_PROVIDER: "nvidia",
        AI_BASE_URL: "https://example.test/v1",
      }),
    );
  });
});

describe("MockAiReviewProvider", () => {
  it("returns deterministic success findings", async () => {
    const provider = new MockAiReviewProvider("success");
    const result = await provider.review({
      mrTitle: "t",
      mrDescription: null,
      headSha: "abc",
      promptVersion: "m3.1-kb-v1",
      systemPrompt: "sys",
      userPrompt: "user",
      chunks: [{ path: "src/a.ts", language: "typescript", diff: "+x" }],
      knowledge: [
        {
          sourcePath: "docs/rules.md",
          title: "Rules",
          knowledgeType: "authoritative",
          content: "Do not log secrets",
        },
      ],
    });
    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.findings.length, 1);
      assert.equal(result.findings[0]?.grounded, true);
    }
  });

  it("supports fail modes for tests", async () => {
    const timeout = await new MockAiReviewProvider("timeout").review({
      mrTitle: "t",
      mrDescription: null,
      headSha: "abc",
      promptVersion: "v",
      systemPrompt: "s",
      userPrompt: "u",
      chunks: [],
      knowledge: [],
    });
    assert.equal(timeout.ok, false);
    if (!timeout.ok) {
      assert.equal(timeout.category, "timeout");
    }
  });
});

describe("AI proxy env", () => {
  it("prefers AI_HTTPS_PROXY over HTTPS_PROXY", () => {
    assert.equal(
      resolveAiHttpsProxyUrl({
        AI_HTTPS_PROXY: "http://ai-proxy.test:8080",
        HTTPS_PROXY: "http://other.test:8080",
      }),
      "http://ai-proxy.test:8080",
    );
  });

  it("falls back to HTTPS_PROXY then HTTP_PROXY", () => {
    assert.equal(
      resolveAiHttpsProxyUrl({ HTTPS_PROXY: "http://https-proxy.test:80" }),
      "http://https-proxy.test:80",
    );
    assert.equal(
      resolveAiHttpsProxyUrl({ HTTP_PROXY: "http://http-proxy.test:80" }),
      "http://http-proxy.test:80",
    );
    assert.equal(resolveAiHttpsProxyUrl({}), null);
  });

  it("masks proxy credentials in logs", () => {
    assert.equal(
      maskProxyUrlForLog("http://user:secret@proxy.example:8080"),
      "http://***:***@proxy.example:8080/",
    );
  });
});
