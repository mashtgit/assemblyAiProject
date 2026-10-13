DROP INDEX IF EXISTS "TwilioAccount_userId_key";
ALTER TABLE "TwilioAccount" ADD COLUMN IF NOT EXISTS "recordingConfigId" TEXT;
ALTER TABLE "TwilioAccount" ADD COLUMN IF NOT EXISTS "transcriptionConfigId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "TwilioAccount_userId_accountSid_key" ON "TwilioAccount"("userId", "accountSid");
CREATE INDEX IF NOT EXISTS "TwilioAccount_accountSid_idx" ON "TwilioAccount"("accountSid");
