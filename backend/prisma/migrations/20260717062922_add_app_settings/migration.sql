-- CreateTable
CREATE TABLE "AppSettings" (
    "id" TEXT NOT NULL,
    "headerLogoUrl" TEXT NOT NULL DEFAULT 'https://download.odoocdn.com/icons/website/static/description/icon.svg',
    "initPrompt" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);
