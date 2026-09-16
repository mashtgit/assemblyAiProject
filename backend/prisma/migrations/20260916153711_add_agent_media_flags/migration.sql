-- AlterTable
ALTER TABLE "Agent" ADD COLUMN     "callTranscript" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "recordingConfigId" TEXT,
ADD COLUMN     "transcriptionConfigId" TEXT;

-- AlterTable
ALTER TABLE "Call" ADD COLUMN     "twilioRecordingSid" TEXT;
