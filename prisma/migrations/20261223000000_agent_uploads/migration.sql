-- Events an agent caused through the MCP server say so, whatever they record.
ALTER TABLE "AuditEvent" ADD COLUMN     "via" TEXT;

-- The calls themselves are already recorded under their own category, beside
-- one thing administrators do in the browser. The changes each call made
-- share its request.
UPDATE "AuditEvent" SET "via" = 'mcp'
WHERE "category" = 'mcp' AND "action" <> 'mcp.administration.scopesRemoved';
UPDATE "AuditEvent" SET "via" = 'mcp'
WHERE "via" IS NULL
  AND "requestId" IN (
    SELECT "requestId" FROM "AuditEvent"
    WHERE "via" = 'mcp' AND "requestId" IS NOT NULL
  );

-- Partial: most events are not an agent's, and only these are looked for.
CREATE INDEX "AuditEvent_via_createdAt_idx" ON "AuditEvent"("via", "createdAt" DESC, "id" DESC) WHERE "via" IS NOT NULL;

-- A file remembers that an agent stored it. Files from before this are found
-- in the audit log, as far back as it is kept.
ALTER TABLE "File" ADD COLUMN     "uploadedByAgent" BOOLEAN NOT NULL DEFAULT false;
UPDATE "File" SET "uploadedByAgent" = true
WHERE "id" IN (
  SELECT "targetId" FROM "AuditEvent"
  WHERE "via" = 'mcp' AND "action" = 'file.create' AND "targetId" IS NOT NULL
);

-- An upload URL can take several files. One made before this takes one.
ALTER TABLE "AgentTransfer" ADD COLUMN     "filesLeft" INTEGER NOT NULL DEFAULT 1;

-- The files sent to an upload URL, by the key their sender gave each.
CREATE TABLE "AgentUpload" (
    "transferId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fileId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentUpload_pkey" PRIMARY KEY ("transferId","key")
);

ALTER TABLE "AgentUpload" ADD CONSTRAINT "AgentUpload_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "AgentTransfer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
