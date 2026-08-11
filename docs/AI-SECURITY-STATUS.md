# AI Security Status — ReviewPulse M3

Status document for local MVP AI review (NVIDIA-hosted NIM).

```
M3_LOCAL_MVP_CLOUD_AI:
APPROVED_BY_PROJECT_OWNER

M3_LOCAL_READY:
YES

PROVIDER:
NVIDIA_HOSTED_NIM

PRODUCTION_SECURITY_SIGNOFF:
PENDING

DATA_SENT:
FILTERED_MR_DIFF
+
RETRIEVED_PROJECT_KNOWLEDGE

FULL_REPOSITORY_TRANSFER:
NO

GITLAB_CREDENTIAL_TRANSFER:
NO

AI_AUTO_ACTION:
NO
```

## Scope

- Local MVP may call NVIDIA-hosted NIM with filtered MR diffs and retrieved project knowledge chunks.
- This is **not** company-wide / production security or privacy approval.
- Production security/privacy review remains **PENDING**.

## Controls in M3

- Per-project `ai_enabled` kill-switch (default `false`).
- Secret/file filter before provider calls.
- Provider abstraction; NVIDIA credentials are system env only (never DB / logs / audit / browser).
- Optional `AI_HTTPS_PROXY` / `HTTPS_PROXY` for corporate egress (scoped to AI provider fetch only).
- AI produces draft findings only — no GitLab comment, approve, or merge.
- M2 MR workspace continues if the AI provider is down.
- Sanitized `rawNormalizedResult` persisted on AI runs (FR-A10); not exposed to the browser.
- Optional retention purge via `AI_RUN_RETENTION_DAYS` + `ai-run-purge.mts`.

## Governance docs

- Checklist: [`security-signoff-ai.md`](./security-signoff-ai.md)
- Threat model (AI): [`threat-model.md`](./threat-model.md)
- Spec gate: [`SPEC-ReviewPulse-M1-M4.md`](./SPEC-ReviewPulse-M1-M4.md) (M3 / FR-A)

## M3 local DoD checklist

- [x] M3 AC 1–9 satisfied (schema findings, filter, chunk, lines, dedupe, feedback, no GitLab write, fail-safe, ai-off).
- [x] AC10: unit + security suite + integration + ≥2 HTTP E2E green.
- [x] FR-A10: sanitized `rawNormalizedResult` persisted on runs.
- [x] `security-signoff-ai.md` + `threat-model.md` published and linked here.
- [x] UI: evidence, feedback badges, allowlist AI label correct, stale banner.
- [x] Retention script + ready `ai_provider` probe documented.
- [x] `PRODUCTION_SECURITY_SIGNOFF` remains PENDING (not claimed as production-ready).
- [x] No M4 publish / merge-policy / cost dashboard shipped under M3.

## Explicitly deferred (not M3)

- Finding quality / verifier / line-number tuning (follow-up).
- `InternalHTTPProvider` (on-prem model).
- Background AI job queue.
- M4: selective GitLab publish, FP/latency/cost dashboard, stale-review merge policy.

## Ops runbook (local)

```bash
# NVIDIA smoke (requires AI_* env + optional AI_HTTPS_PROXY)
npx tsx packages/domain/scripts/nvidia-smoke.mts

# KB diagnose for a project
npx tsx packages/domain/scripts/kb-diagnose.mts

# Purge old AI runs (respects AI_RUN_RETENTION_DAYS, default 90)
npx tsx packages/domain/scripts/ai-run-purge.mts
# DRY_RUN=1 npx tsx packages/domain/scripts/ai-run-purge.mts
```

- Second-pass finding verification: `AI_VERIFY_FINDINGS=true|false` (default true).
- Provider: `AI_PROVIDER=mock|nvidia`.
- Ready probe includes non-blocking `checks.ai_provider`: `mock` | `configured` | `misconfigured`.
