# AI security / privacy sign-off checklist — ReviewPulse M3

Use this checklist before sending real merge-request diffs to an AI provider
outside the local trust boundary. Local MVP approval is recorded separately in
[`AI-SECURITY-STATUS.md`](./AI-SECURITY-STATUS.md).

## Status legend

| Status | Meaning |
|--------|---------|
| Local MVP | Owner-approved for developer machines / private pilot only |
| Production | Company-wide / staging / shared prod — **requires this checklist signed** |

## Checklist

### Vendor and residency

- [ ] AI vendor chosen (NVIDIA NIM hosted / self-hosted / other).
- [ ] Data residency / region documented.
- [ ] DPA / subcontractors reviewed (if cloud).
- [ ] Retention of prompts/completions at vendor documented (or confirmed none).

### What may leave the network

- [ ] Only **filtered MR diffs** + **retrieved KB chunks** may be sent.
- [ ] Confirmed: no full repository transfer.
- [ ] Confirmed: no GitLab PAT / AppAuth secrets / session tokens in provider payload.
- [ ] Secret-like paths (`.env`, keys, certs) excluded by filter tests green.
- [ ] Corporate proxy (if required) scoped to AI egress only (`AI_HTTPS_PROXY`).

### Product controls

- [ ] Per-project `ai_enabled` defaults to **false**.
- [ ] AI produces **draft findings only** — no GitLab note, approve, or merge.
- [ ] Provider hard-down fails the AI run; MR workspace remains usable.
- [ ] Audit events for AI run + finding feedback do not store diffs or secrets.
- [ ] Optional second-pass verification (`AI_VERIFY_FINDINGS`) reviewed for cost/latency.

### Retention and access

- [ ] `AI_RUN_RETENTION_DAYS` set for the environment (or explicit “keep forever” decision).
- [ ] Purge script / ops runbook known (`packages/domain/scripts/ai-run-purge.mts`).
- [ ] Who may enable AI on allowlist projects is limited to admins.

### Sign-off

| Environment | Approver | Date | Result |
|-------------|----------|------|--------|
| Local MVP | Project owner | see AI-SECURITY-STATUS | APPROVED |
| Production / shared staging | _pending_ | — | **PENDING** |

Production remains **BLOCKED** until the Production row is signed. Do not treat
local MVP approval as company-wide privacy clearance.

## Related

- [`AI-SECURITY-STATUS.md`](./AI-SECURITY-STATUS.md) — live status block
- [`threat-model.md`](./threat-model.md) — AI-related threats
- [`SPEC-ReviewPulse-M1-M4.md`](./SPEC-ReviewPulse-M1-M4.md) — M3 gate / FR-A
