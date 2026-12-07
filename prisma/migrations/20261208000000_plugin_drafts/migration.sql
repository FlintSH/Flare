-- Plugins: drafts waiting for review. An agent's save_plugin_draft and the
-- editor's Save draft keep a new plugin or a new version here until an
-- administrator installs, applies or discards it.

-- CreateTable
CREATE TABLE "PluginDraft" (
    "id" TEXT NOT NULL,
    "pluginId" TEXT,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "baseHash" TEXT,
    "baseVersion" TEXT,
    "testRun" JSONB,
    "authorId" TEXT NOT NULL,
    "via" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PluginDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PluginDraft_pluginId_idx" ON "PluginDraft"("pluginId");

-- CreateIndex
CREATE UNIQUE INDEX "PluginDraft_authorId_key_key" ON "PluginDraft"("authorId", "key");

-- AddForeignKey
ALTER TABLE "PluginDraft" ADD CONSTRAINT "PluginDraft_pluginId_fkey" FOREIGN KEY ("pluginId") REFERENCES "Plugin"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PluginDraft" ADD CONSTRAINT "PluginDraft_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
