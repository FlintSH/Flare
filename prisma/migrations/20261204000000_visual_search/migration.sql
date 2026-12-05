-- Visual search: a vector per frame for each indexed image or video, a
-- durable queue marker on files, and why indexing failed for a file. Rows go
-- with their file. Nothing is queued here; an administrator starts indexing
-- existing files from Settings.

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

-- CreateTable
CREATE TABLE "SearchIndexFailure" (
    "fileId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT NOT NULL,
    "gaveUpAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchIndexFailure_pkey" PRIMARY KEY ("fileId")
);

-- CreateIndex
CREATE INDEX "SearchIndexFailure_gaveUpAt_updatedAt_idx" ON "SearchIndexFailure"("gaveUpAt", "updatedAt");

-- CreateIndex
CREATE INDEX "FileVisualIndex_userId_model_createdAt_idx" ON "FileVisualIndex"("userId", "model", "createdAt");

-- CreateIndex
CREATE INDEX "File_searchIndexPendingAt_idx" ON "File"("searchIndexPendingAt");

-- AddForeignKey
ALTER TABLE "SearchIndexFailure" ADD CONSTRAINT "SearchIndexFailure_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "File"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FileVisualIndex" ADD CONSTRAINT "FileVisualIndex_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "File"("id") ON DELETE CASCADE ON UPDATE CASCADE;

