-- Scope largest/smallest library pages and anchored navigation to the account
-- before scanning file sizes. id preserves deterministic ordering for equal sizes.
CREATE INDEX "File_userId_size_id_idx" ON "File"("userId", "size" DESC, "id");
