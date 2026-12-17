-- ServiceCategory was never wired into CRM logic (no code reads/writes it,
-- Service has no categoryId). Explicitly dropped by user decision, 2026-12-17.
DROP TABLE "ServiceCategory";
