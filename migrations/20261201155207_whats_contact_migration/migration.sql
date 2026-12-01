-- AlterTable
ALTER TABLE "TechWhatsAppMessage" ADD COLUMN     "leadFirstContactSet" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "leadPreviousPipeline" TEXT;
