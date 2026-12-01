-- Add participant detail fields required by tournament registration forms.
-- Additive only: no existing columns or rows are modified.
ALTER TABLE "RegistrationSubmission"
ADD COLUMN "certificateName" TEXT,
ADD COLUMN "gender" TEXT,
ADD COLUMN "graduationYear" TEXT,
ADD COLUMN "phone" TEXT,
ADD COLUMN "parentPhone" TEXT,
ADD COLUMN "counselorSupport" TEXT,
ADD COLUMN "mockTrialExperience" TEXT;
