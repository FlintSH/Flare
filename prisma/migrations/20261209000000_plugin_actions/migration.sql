-- Plugins: actions, commands a plugin adds to the file menu. Their health is
-- kept apart from the background hook's, so failing actions pause only
-- themselves.

-- AlterTable
ALTER TABLE "Plugin" ADD COLUMN     "actionFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "actionsPausedAt" TIMESTAMP(3);
