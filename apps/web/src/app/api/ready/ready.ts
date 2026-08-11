import { NextResponse } from "next/server";
import { validateAiProviderEnv } from "@reviewpulse/ai-provider";

export type AiProviderReadyStatus = "mock" | "configured" | "misconfigured";

export type ReadyOkPayload = {
  status: "ready";
  checks: {
    database: "ok";
    ai_provider: AiProviderReadyStatus;
  };
};

export type ReadyFailPayload = {
  status: "not_ready";
  checks: {
    database: "fail";
    ai_provider: AiProviderReadyStatus;
  };
};

export type ReadyPayload = ReadyOkPayload | ReadyFailPayload;

/**
 * Non-blocking AI config probe. Misconfigured nvidia still allows the app to
 * be ready (MR workspace works); operators see ai_provider in checks.
 */
export function probeAiProviderReady(
  env: Record<string, string | undefined> = process.env,
): AiProviderReadyStatus {
  const raw = (env.AI_PROVIDER?.trim() || "mock").toLowerCase();
  if (raw === "mock" || raw.length === 0) {
    return "mock";
  }
  if (raw !== "nvidia") {
    return "misconfigured";
  }
  const issues = validateAiProviderEnv(env);
  return issues.length === 0 ? "configured" : "misconfigured";
}

/** Build readiness JSON without embedding connection details or secrets. */
export function buildReadyPayload(
  databaseOk: boolean,
  aiProvider: AiProviderReadyStatus = probeAiProviderReady(),
): ReadyPayload {
  if (!databaseOk) {
    return {
      status: "not_ready",
      checks: { database: "fail", ai_provider: aiProvider },
    };
  }
  return {
    status: "ready",
    checks: { database: "ok", ai_provider: aiProvider },
  };
}

export function readyResponse(
  databaseOk: boolean,
  aiProvider: AiProviderReadyStatus = probeAiProviderReady(),
): NextResponse {
  const payload = buildReadyPayload(databaseOk, aiProvider);
  const status = databaseOk ? 200 : 503;
  return NextResponse.json(payload, { status });
}

export function assertReadyPayloadIsSafe(payload: ReadyPayload): void {
  const raw = JSON.stringify(payload);
  const forbidden = [
    "DATABASE_URL",
    "TOKEN_ENCRYPTION_KEY",
    "SESSION_SECRET",
    "AI_API_KEY",
    "password",
    "postgresql://",
    "postgres://",
    "stack",
    "at Object",
  ];
  for (const needle of forbidden) {
    if (raw.toLowerCase().includes(needle.toLowerCase())) {
      throw new Error(`ready payload leaked sensitive fragment: ${needle}`);
    }
  }
}
