// One-off: convert legacy per-day workingHours configs to config.schedule.
// Idempotent: already-migrated and invalid rows are reported, never rewritten.
// Run AFTER the deploy (old backend code still reads config.workingHours):
//   node --env-file-if-exists=.env --import tsx scripts/migrate-working-hours-config.ts [--dry-run]
import { prisma } from "../src/db/client.js";
import { normalizeConfig } from "../src/crm/services/schedule.js";

const dryRun = process.argv.includes("--dry-run");

const businesses = await prisma.business.findMany({ select: { id: true, config: true } });
const counts = { legacy: 0, "already-migrated": 0, invalid: 0, migrated: 0 };

for (const business of businesses) {
  const config = business.config as Record<string, unknown> | null;
  const status = !config || typeof config !== "object" || Array.isArray(config)
    ? "invalid"
    : config.schedule
      ? "already-migrated"
      : config.workingHours && typeof config.workingHours === "object"
        ? "legacy"
        : "invalid";
  counts[status]++;
  console.log(`${business.id}\t${status}`);
  if (status === "legacy" && !dryRun) {
    await prisma.business.update({ where: { id: business.id }, data: { config: normalizeConfig(config) } });
    counts.migrated++;
  }
}

console.log(`${dryRun ? "[dry-run] nothing written" : "done"}: ${JSON.stringify(counts)}`);
await prisma.$disconnect();
