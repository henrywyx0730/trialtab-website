-- Add participant detail fields required by tournament registration forms.
ALTER TABLE "RegistrationSubmission" ADD COLUMN "certificateName" TEXT;
ALTER TABLE "RegistrationSubmission" ADD COLUMN "gender" TEXT;
ALTER TABLE "RegistrationSubmission" ADD COLUMN "graduationYear" TEXT;
ALTER TABLE "RegistrationSubmission" ADD COLUMN "phone" TEXT;
ALTER TABLE "RegistrationSubmission" ADD COLUMN "parentPhone" TEXT;
ALTER TABLE "RegistrationSubmission" ADD COLUMN "counselorSupport" TEXT;
ALTER TABLE "RegistrationSubmission" ADD COLUMN "mockTrialExperience" TEXT;
