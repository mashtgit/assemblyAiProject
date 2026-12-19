-- Contact profile: split into firstName (required) + lastName;
-- name stays as the computed display name (backfilled for existing rows).
ALTER TABLE "Contact" ADD COLUMN "firstName" TEXT;
ALTER TABLE "Contact" ADD COLUMN "lastName" TEXT;
UPDATE "Contact" SET "firstName" = "name" WHERE "firstName" IS NULL;
ALTER TABLE "Contact" ALTER COLUMN "firstName" SET NOT NULL;

-- auto_service: default list of car makes the business can service.
-- Stored in the published template config (new businesses copy it) and
-- backfilled into existing auto_service businesses that lack it.
UPDATE "CrmTemplateVersion"
SET config = config || jsonb_build_object('makes', '[
  "Toyota","Volkswagen","Ford","Nissan","BMW","Mercedes-Benz","Audi","Chevrolet",
  "Mazda","Subaru","Suzuki","Mitsubishi","Jeep","Chinese Brands","Lexus","Honda",
  "Tesla","Alfa Romeo","Hyundai","Kia","Infiniti","Acura","Land Rover","Porsche",
  "Opel","Peugeot","Renault","Fiat","Volvo","Skoda","Citroen","MINI"
]'::jsonb)
WHERE id = 'tplv_auto_service_1';

UPDATE "Business"
SET config = config || jsonb_build_object('makes', '[
  "Toyota","Volkswagen","Ford","Nissan","BMW","Mercedes-Benz","Audi","Chevrolet",
  "Mazda","Subaru","Suzuki","Mitsubishi","Jeep","Chinese Brands","Lexus","Honda",
  "Tesla","Alfa Romeo","Hyundai","Kia","Infiniti","Acura","Land Rover","Porsche",
  "Opel","Peugeot","Renault","Fiat","Volvo","Skoda","Citroen","MINI"
]'::jsonb)
WHERE industry = 'auto_service' AND NOT (config ? 'makes');
