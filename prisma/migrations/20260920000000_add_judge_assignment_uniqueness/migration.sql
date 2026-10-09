-- Duplicate legacy assignments must be reviewed and resolved explicitly before deployment.
CREATE UNIQUE INDEX "JudgeAssignment_judgeId_pairingId_key"
ON "JudgeAssignment"("judgeId", "pairingId");
