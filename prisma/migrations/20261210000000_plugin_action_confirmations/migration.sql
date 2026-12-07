-- Plugins: the yes an action that sends requests needs. Each row is one
-- question, kept for 2 minutes; the browser holds only its token.

-- CreateTable
CREATE TABLE "PluginConfirmation" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "settings" TEXT NOT NULL,
    "access" TEXT NOT NULL,
    "visibility" TEXT NOT NULL,
    "hasPassword" BOOLEAN NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginConfirmation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PluginConfirmation_expiresAt_idx" ON "PluginConfirmation"("expiresAt");
