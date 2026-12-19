-- Remove fixed days off and short-Saturday overrides from the seeded industry
-- templates. New businesses copy these configs on creation, so restrictive
-- defaults made e.g. Saturday afternoon unbookable. Keep valid working hours
-- (same every day, no days off, no overrides); owners edit hours in Settings.
UPDATE "CrmTemplateVersion"
SET config = (config - 'schedule') || jsonb_build_object('workingHours', '{
  "mon":[{"start":"09:00","end":"18:00"}],
  "tue":[{"start":"09:00","end":"18:00"}],
  "wed":[{"start":"09:00","end":"18:00"}],
  "thu":[{"start":"09:00","end":"18:00"}],
  "fri":[{"start":"09:00","end":"18:00"}],
  "sat":[{"start":"09:00","end":"18:00"}],
  "sun":[{"start":"09:00","end":"18:00"}]
}'::jsonb)
WHERE id = 'tplv_beauty_salon_1';

UPDATE "CrmTemplateVersion"
SET config = (config - 'schedule') || jsonb_build_object('workingHours', '{
  "mon":[{"start":"08:00","end":"17:00"}],
  "tue":[{"start":"08:00","end":"17:00"}],
  "wed":[{"start":"08:00","end":"17:00"}],
  "thu":[{"start":"08:00","end":"17:00"}],
  "fri":[{"start":"08:00","end":"17:00"}],
  "sat":[{"start":"08:00","end":"17:00"}],
  "sun":[{"start":"08:00","end":"17:00"}]
}'::jsonb)
WHERE id = 'tplv_auto_service_1';
