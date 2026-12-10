-- A token can carry upload settings of its own, in the shape of an upload
-- profile's options, and can be the connection of one screenshot tool.
-- Existing tokens keep neither: they upload exactly as before.

-- AlterTable
ALTER TABLE "ApiToken" ADD COLUMN     "uploadOptions" JSONB,
ADD COLUMN     "tool" TEXT;
