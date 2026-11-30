-- AlterTable
ALTER TABLE "PetPlace" ADD COLUMN     "whatsappInvitationDeclinedAt" TIMESTAMP(3),
ADD COLUMN     "whatsappInvitationPreviousPipeline" TEXT,
ADD COLUMN     "whatsappInvitationSentAt" TIMESTAMP(3),
ADD COLUMN     "whatsappInvitationWamid" TEXT;

-- AlterTable
ALTER TABLE "TechWhatsAppMessage" ADD COLUMN     "mediaLink" TEXT,
ADD COLUMN     "petPlace" TEXT;

-- CreateIndex
CREATE INDEX "PetPlace_whatsappInvitationWamid_idx" ON "PetPlace"("whatsappInvitationWamid");

-- CreateIndex
CREATE INDEX "TechWhatsAppMessage_petPlace_idx" ON "TechWhatsAppMessage"("petPlace");

-- AddForeignKey
ALTER TABLE "TechWhatsAppMessage" ADD CONSTRAINT "TechWhatsAppMessage_petPlace_fkey" FOREIGN KEY ("petPlace") REFERENCES "PetPlace"("id") ON DELETE SET NULL ON UPDATE CASCADE;
