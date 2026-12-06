-- Plugins: installed plugins and their runs. Nothing is installed by this
-- migration; an administrator installs and turns on each plugin.

-- CreateEnum
CREATE TYPE "PluginStatus" AS ENUM ('ON', 'OFF');

-- CreateEnum
CREATE TYPE "PluginRunStatus" AS ENUM ('DONE', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "Plugin" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "origin" JSONB NOT NULL,
    "manifest" JSONB NOT NULL,
    "granted" JSONB NOT NULL,
    "status" "PluginStatus" NOT NULL DEFAULT 'OFF',
    "position" INTEGER NOT NULL DEFAULT 0,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "uploadFailures" INTEGER NOT NULL DEFAULT 0,
    "installedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Plugin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PluginRun" (
    "id" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "fileId" TEXT,
    "fileName" TEXT,
    "actorId" TEXT,
    "status" "PluginRunStatus" NOT NULL,
    "durationMs" INTEGER,
    "changes" JSONB,
    "errorCode" TEXT,
    "errorAt" JSONB,
    "authorText" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "PluginRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Plugin_key_key" ON "Plugin"("key");

-- CreateIndex
CREATE INDEX "PluginRun_pluginId_createdAt_idx" ON "PluginRun"("pluginId", "createdAt");

-- CreateIndex
CREATE INDEX "PluginRun_actorId_createdAt_idx" ON "PluginRun"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "PluginRun_createdAt_idx" ON "PluginRun"("createdAt");

-- AddForeignKey
ALTER TABLE "Plugin" ADD CONSTRAINT "Plugin_installedById_fkey" FOREIGN KEY ("installedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginRun" ADD CONSTRAINT "PluginRun_pluginId_fkey" FOREIGN KEY ("pluginId") REFERENCES "Plugin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginRun" ADD CONSTRAINT "PluginRun_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

