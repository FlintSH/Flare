-- Visual search: a vector per frame for each indexed image or video, and a
-- durable queue marker on files. Rows go with their file. Nothing is queued
-- here; an administrator starts indexing existing files from Settings.

-- AlterTable
ALTER TABLE "File" ADD COLUMN     "searchIndexPendingAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "FileVisualIndex" (
    "fileId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "vectors" BYTEA NOT NULL,
    "frames" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FileVisualIndex_pkey" PRIMARY KEY ("fileId")
);

-- CreateIndex
CREATE INDEX "FileVisualIndex_userId_model_createdAt_idx" ON "FileVisualIndex"("userId", "model", "createdAt");

-- CreateIndex
CREATE INDEX "File_searchIndexPendingAt_idx" ON "File"("searchIndexPendingAt");

-- AddForeignKey
ALTER TABLE "FileVisualIndex" ADD CONSTRAINT "FileVisualIndex_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "File"("id") ON DELETE CASCADE ON UPDATE CASCADE;

