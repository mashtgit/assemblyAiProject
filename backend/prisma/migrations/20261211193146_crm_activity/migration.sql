-- CreateTable
CREATE TABLE "Activity" (
    "id" TEXT NOT NULL,
    "businessId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "metadata" JSONB,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Activity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Activity_businessId_occurredAt_idx" ON "Activity"("businessId", "occurredAt");

-- CreateIndex
CREATE INDEX "Activity_businessId_idx" ON "Activity"("businessId");

-- CreateIndex
CREATE UNIQUE INDEX "Activity_businessId_id_key" ON "Activity"("businessId", "id");

-- AddForeignKey
ALTER TABLE "Activity" ADD CONSTRAINT "Activity_businessId_fkey" FOREIGN KEY ("businessId") REFERENCES "Business"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill (Task 8): only provable events. Appointment rows exist but carry no
-- creator, so the actor is ambiguous; the journal historically keyed
-- appointments by startsAt, so occurredAt keeps that. Calls are provable only
-- where businessId is set (Task 3); a present agentId is the actor.
INSERT INTO "Activity" (id, "businessId", "eventType", "actorType", "actorId", "entityType", "entityId", metadata, "occurredAt", "createdAt")
SELECT 'act_appt_' || a.id, a."businessId", 'appointment', 'ambiguous', NULL, 'appointment', a.id,
  jsonb_build_object(
    'status', a.status,
    'contactName', c.name,
    'employeeName', e.name,
    'serviceName', s.name
  ),
  a."startsAt", now()
FROM "Appointment" a
JOIN "Contact" c ON c.id = a."contactId"
LEFT JOIN "Employee" e ON e.id = a."employeeId"
LEFT JOIN "Service" s ON s.id = a."serviceId"
ON CONFLICT ("businessId", "id") DO NOTHING;

INSERT INTO "Activity" (id, "businessId", "eventType", "actorType", "actorId", "entityType", "entityId", metadata, "occurredAt", "createdAt")
SELECT 'act_call_' || c.id, c."businessId", 'call',
  CASE WHEN c."agentId" IS NOT NULL THEN 'agent' ELSE 'ambiguous' END,
  c."agentId", 'call', c.id,
  jsonb_build_object(
    'direction', c.direction,
    'status', c.status,
    'durationSeconds', c."durationSeconds",
    'callerName', c."callerName",
    'from', c."from",
    'agentName', ag.name
  ),
  c."createdAt", now()
FROM "Call" c
LEFT JOIN "Agent" ag ON ag.id = c."agentId"
WHERE c."businessId" IS NOT NULL
ON CONFLICT ("businessId", "id") DO NOTHING;
