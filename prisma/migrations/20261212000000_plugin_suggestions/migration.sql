-- Plugins: people with plugins.suggest can save drafts for administrators
-- to review. Their code never runs before an administrator asks.

-- Lists show a draft's description and icon without reading its source
-- again. Drafts saved before this show neither until they're saved again.

-- AlterTable
ALTER TABLE "PluginDraft" ADD COLUMN "suggested" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "description" TEXT,
ADD COLUMN "icon" TEXT;
