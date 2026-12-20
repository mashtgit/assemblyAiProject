import type { Prisma } from "@prisma/client";
import { getTemplate } from "../../templates/index.js";

/**
 * Applies a published template version to a freshly created business, all
 * inside the caller's transaction: copies module defaults into business-owned
 * rows and records which version was applied. Never mutates the template.
 *
 * Reads are tx-scoped (unlike policy.loadFacts, which runs outside a
 * transaction): the business row may not be visible to the shared client yet.
 */
export async function applyTemplate(
  tx: Prisma.TransactionClient,
  businessId: string,
  templateVersionId: string,
): Promise<void> {
  const version = await tx.crmTemplateVersion.findUnique({
    where: { id: templateVersionId },
    include: { template: true },
  });
  if (!version) throw new Error("template version not found");
  if (version.lifecycle !== "published") throw new Error("template version not published");

  const business = await tx.business.findUnique({
    where: { id: businessId },
    select: {
      industry: true,
      planId: true,
      plan: { select: { modules: { select: { moduleKey: true } } } },
    },
  });
  if (!business) throw new Error("business not found");
  if (version.template.industryKey !== business.industry) {
    throw new Error("template industry mismatch");
  }

  const template = getTemplate(business.industry);
  if (!template) throw new Error(`unknown template: ${business.industry}`);

  const defaults = await tx.crmTemplateModule.findMany({
    where: { versionId: templateVersionId },
  });
  const entitled = new Set(
    business.planId && business.plan ? business.plan.modules.map((m) => m.moduleKey) : [],
  );
  const compatible = new Set(
    (await tx.industryModule.findMany({
      where: { industryKey: business.industry },
      select: { moduleKey: true },
    })).map((m) => m.moduleKey),
  );
  for (const d of defaults) {
    if (!compatible.has(d.moduleKey)) throw new Error(`template module not compatible with industry: ${d.moduleKey}`);
    if (!entitled.has(d.moduleKey)) throw new Error(`template module not entitled by plan: ${d.moduleKey}`);
  }

  await tx.businessModule.createMany({
    data: defaults.map((d) => ({ businessId, moduleKey: d.moduleKey, enabled: d.enabled })),
  });
  await tx.businessTemplate.create({ data: { businessId, versionId: templateVersionId } });
  const templateStatuses = (version.config as { statuses?: Array<{ key: string; label: string; kind: string }> })?.statuses ?? [];
  await tx.appointmentStatus.createMany({
    data: templateStatuses.map((s, i) => ({
      businessId,
      key: s.key,
      label: s.label,
      kind: s.kind,
      isFinal: s.kind === "completed" || s.kind === "cancelled",
      sortOrder: i,
    })),
  });
  const seedServices = template.services ?? [];
  if (seedServices.length > 0) {
    await tx.service.createMany({
      data: seedServices.map((s) => ({ businessId, name: s.name, durationMinutes: s.durationMinutes })),
    });
  }
}
