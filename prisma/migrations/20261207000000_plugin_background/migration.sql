-- Plugins: background hooks. Runs after a file is ready wait in PluginRun
-- (queued, running or held), each plugin's background hook can pause itself,
-- and a hook keeps data for each person in PluginStore. Nothing is queued
-- until an administrator installs a plugin with a background hook.

-- AlterEnum
ALTER TYPE "PluginRunStatus" ADD VALUE 'PENDING';
ALTER TYPE "PluginRunStatus" ADD VALUE 'RUNNING';
ALTER TYPE "PluginRunStatus" ADD VALUE 'HELD';

-- AlterTable
ALTER TABLE "Plugin" ADD COLUMN "backgroundFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "pausedAt" TIMESTAMP(3),
ADD COLUMN "storeGen" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "PluginRun" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "availableAt" TIMESTAMP(3),
ADD COLUMN "leaseId" TEXT,
ADD COLUMN "leaseUntil" TIMESTAMP(3),
ADD COLUMN "requests" JSONB;

-- CreateTable
CREATE TABLE "PluginStore" (
    "pluginId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "gen" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "bytes" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginStore_pkey" PRIMARY KEY ("pluginId","userId","gen","key")
);

-- CreateIndex
CREATE INDEX "PluginRun_status_availableAt_idx" ON "PluginRun"("status", "availableAt");

-- CreateIndex
CREATE INDEX "PluginRun_pluginId_status_idx" ON "PluginRun"("pluginId", "status");

-- AddForeignKey
ALTER TABLE "PluginStore" ADD CONSTRAINT "PluginStore_pluginId_fkey" FOREIGN KEY ("pluginId") REFERENCES "Plugin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginStore" ADD CONSTRAINT "PluginStore_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
