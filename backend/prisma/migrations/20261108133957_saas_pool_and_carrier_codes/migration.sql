-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "clientNumber" TEXT;

-- AlterTable
ALTER TABLE "PhoneNumber" ADD COLUMN     "saasNumberId" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'own_twilio';

-- CreateTable
CREATE TABLE "SaasNumber" (
    "id" TEXT NOT NULL,
    "phoneNumber" TEXT NOT NULL,
    "label" TEXT,
    "status" TEXT NOT NULL DEFAULT 'free',
    "assignedUserId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SaasNumber_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CarrierForwardCode" (
    "id" TEXT NOT NULL,
    "carrier" TEXT NOT NULL,
    "codes" JSONB NOT NULL,
    "instructions" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CarrierForwardCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SaasNumber_phoneNumber_key" ON "SaasNumber"("phoneNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CarrierForwardCode_carrier_key" ON "CarrierForwardCode"("carrier");

-- AddForeignKey
ALTER TABLE "PhoneNumber" ADD CONSTRAINT "PhoneNumber_saasNumberId_fkey" FOREIGN KEY ("saasNumberId") REFERENCES "SaasNumber"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed carrier call-forwarding codes (edit in DB, no deploy needed).
INSERT INTO "CarrierForwardCode" ("id", "carrier", "codes", "instructions", "createdAt", "updatedAt") VALUES
('cfc_universal', 'Universal PSTN', '[{"code":"*72","kind":"all"},{"code":"*73","kind":"all-off"},{"code":"*90","kind":"busy"},{"code":"*91","kind":"busy-off"},{"code":"*92","kind":"no-answer"},{"code":"*93","kind":"no-answer-off"}]', 'On your phone, dial *72 to forward ALL incoming calls. Also commonly available: *90 (forward when busy, *91 to turn off), *92 (forward on no answer, *93 to turn off). Disable carrier voicemail, otherwise the carrier answers before forwarding. On iPhone, turn off Live Voicemail.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('cfc_att', 'AT&T', '[{"code":"*72","kind":"all"},{"code":"*73","kind":"all-off"}]', 'Dial *72 then enter the forwarding number. Wait for confirmation tone, *73 to disable. Disable AT&T voicemail and iPhone Live Voicemail.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('cfc_verizon', 'Verizon', '[{"code":"*71","kind":"all"},{"code":"*73","kind":"all-off"}]', 'Dial *71 then enter the forwarding number, *73 to disable. Disable Verizon voicemail and iPhone Live Voicemail.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('cfc_tmobile', 'T-Mobile', '[{"code":"*61","kind":"all"},{"code":"*67","kind":"busy"},{"code":"*62","kind":"no-answer"}]', 'Dial the code followed by the forwarding number. Codes may vary by plan — verify with T-Mobile. Disable carrier voicemail and iPhone Live Voicemail.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('cfc_google_voice', 'Google Voice', '[]', 'Forwarding is configured in Google Voice settings (Settings → Calls → "Do not disturb"... or Linked numbers), not with dial codes. Point Google Voice calls to your real number and disable Google Voice voicemail.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('cfc_dialpad', 'Dialpad', '[]', 'Forwarding is configured in the Dialpad app/portal (Call Handling & Routing), not with dial codes. Ring your real number as second option and disable Dialpad voicemail.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('cfc_ooma', 'Ooma', '[]', 'Forwarding is configured in the Ooma app/home phone menu, not with dial codes. Disable Ooma voicemail so the call forwards instead.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP),
('cfc_nextiva', 'Nextiva', '[]', 'Forwarding is configured in the Nextiva portal (Call Handling), not with dial codes. Disable Nextiva voicemail.', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP);
