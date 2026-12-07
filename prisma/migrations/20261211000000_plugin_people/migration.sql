-- Plugins: an administrator can let people turn a plugin on for themselves.
-- Such a plugin runs only for the people who did, each with their own
-- settings, and its failures and pauses are counted for each of them.

-- CreateEnum
CREATE TYPE "PluginAudience" AS ENUM ('EVERYONE', 'OPT_IN');

-- AlterTable
ALTER TABLE "Plugin" ADD COLUMN "audience" "PluginAudience" NOT NULL DEFAULT 'EVERYONE';

-- CreateTable
CREATE TABLE "PluginUser" (
    "pluginId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "on" BOOLEAN NOT NULL DEFAULT false,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "uploadFailures" INTEGER NOT NULL DEFAULT 0,
    "backgroundFailures" INTEGER NOT NULL DEFAULT 0,
    "pausedAt" TIMESTAMP(3),
    "actionFailures" INTEGER NOT NULL DEFAULT 0,
    "actionsPausedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginUser_pkey" PRIMARY KEY ("pluginId","userId")
);

-- CreateIndex
CREATE INDEX "PluginUser_userId_idx" ON "PluginUser"("userId");

-- AddForeignKey
ALTER TABLE "PluginUser" ADD CONSTRAINT "PluginUser_pluginId_fkey" FOREIGN KEY ("pluginId") REFERENCES "Plugin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginUser" ADD CONSTRAINT "PluginUser_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
