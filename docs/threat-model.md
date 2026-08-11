# Threat model (AI / M3) — ReviewPulse

Expanded notes for NFR-7 and the M3 AI gate. This is a working threat model for
the AI review surface; it does not replace a full company security review.

## Assets

| Asset | Notes |
|-------|-------|
| MR diffs | Source code changes; may contain secrets if not filtered |
| Project knowledge chunks | Docs/rules indexed from allowlisted KB or code repos |
| GitLab PAT | User credential; must never reach the AI provider |
| AppAuth session / password hashes | App login; unrelated to AI payload |
| NVIDIA / AI API key | System env only; never DB, logs, audit, or browser |
| AiReviewRun / AiFinding rows | Draft findings + sanitized raw result; retention-controlled |

## Trust boundaries

```
Browser  --AppAuth session-->  ReviewPulse (Next.js)
ReviewPulse  --user PAT-->  GitLab (read MR/diff/KB files)
ReviewPulse  --filtered diff+KB-->  AI provider (NVIDIA NIM or mock)
```

GitLab credentials and app sessions **must not** cross into the AI provider
boundary. AI output **must not** auto-write to GitLab in M3.

## Threats and controls

| ID | Threat | Control |
|----|--------|---------|
| T1 | Secret in diff sent to cloud AI | Path exclude + content redaction (`filter.ts`); unit/security tests |
| T2 | Full repo uploaded | Only MR diffs + retrieved KB chunks; no clone-to-provider path |
| T3 | PAT / API key in provider request | Provider uses system `AI_API_KEY` only; GitLab PAT never in `AiReviewRequest` |
| T4 | AI auto-comments or merges | M3: draft only; no write client on AI routes (`wp3-surface` tests) |
| T5 | Project AI left on accidentally | `aiEnabled` default false; admin allowlist kill-switch |
| T6 | IDOR on AI run / feedback | Feedback and run require MR workspace access for acting user |
| T7 | Audit log leaks diffs | Audit meta is category/runId/counts only; integration asserts no PAT/diff |
| T8 | Provider outage blocks MR review | Failed run recorded; M2 comment/approve/merge still work |
| T9 | Stale findings treated as current | Run marked `stale` when head SHA changes; UI banner (M4 merge policy deferred) |
| T10 | Long-lived AI data | Retention env + purge script for old runs/findings |
| T11 | Proxy bypass / mis-egress | Optional `AI_HTTPS_PROXY` scoped to AI fetch helper only |

## Out of scope for this document

- Full GitLab mutation threat model (M2) — covered by merge-safety review.
- M4 selective publish of findings as GitLab notes — separate gate.
- Company DPA / vendor questionnaire — see [`security-signoff-ai.md`](./security-signoff-ai.md).

## Residual risk (local MVP)

NVIDIA-hosted inference means filtered source text leaves the corporate network
when the local MVP uses cloud NIM. Acceptable only under
`APPROVED_BY_PROJECT_OWNER` for local/pilot use. Production requires the
production row in the sign-off checklist.
