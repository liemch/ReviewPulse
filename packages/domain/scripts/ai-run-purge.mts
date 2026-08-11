/**
 * Purge AiReviewRun rows older than AI_RUN_RETENTION_DAYS (cascade findings).
 *
 * Usage (from repo root):
 *   node --import tsx packages/domain/scripts/ai-run-purge.mts
 *   AI_RUN_RETENTION_DAYS=30 node --import tsx packages/domain/scripts/ai-run-purge.mts
 *   DRY_RUN=1 node --import tsx packages/domain/scripts/ai-run-purge.mts
 */
import { loadMonorepoEnv } from "@reviewpulse/db/load-env";

loadMonorepoEnv();

import { getPrisma } from "@reviewpulse/db";

const DEFAULT_DAYS = 90;

function parseDays(raw: string | undefined): number {
  if (raw === undefined || raw.trim().length === 0) {
    return DEFAULT_DAYS;
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error("AI_RUN_RETENTION_DAYS must be a positive integer");
  }
  return n;
}

async function main(): Promise<void> {
  const days = parseDays(process.env.AI_RUN_RETENTION_DAYS);
  const dryRun =
    process.env.DRY_RUN === "1" || process.env.DRY_RUN === "true";
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const prisma = getPrisma();

  const count = await prisma.aiReviewRun.count({
    where: { createdAt: { lt: cutoff } },
  });
  console.log(
    `AI run retention: days=${days} cutoff=${cutoff.toISOString()} candidates=${count} dryRun=${dryRun}`,
  );

  if (dryRun || count === 0) {
    return;
  }

  const result = await prisma.aiReviewRun.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  console.log(`Deleted ai_review_runs=${result.count} (findings cascade)`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "purge failed");
  process.exitCode = 1;
});
