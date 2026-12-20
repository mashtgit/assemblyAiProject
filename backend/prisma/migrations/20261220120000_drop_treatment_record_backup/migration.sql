-- Treatments module was removed end-to-end on 16.12.2026; drop its temporary
-- safety copy so the database has no leftover Treatments artifacts.
DROP TABLE IF EXISTS "TreatmentRecord_backup_20261216";
