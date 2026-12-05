-- OCR moves from Tesseract to PP-OCRv6. Text already read stays as it is:
-- `ocrModel` is null for it, which Settings counts as read by Tesseract and
-- offers to read again. Nothing is queued here, and files already queued
-- for visual search have no text read: only `ocrQueued`, which indexing
-- existing files sets, and an upload or Extract text that waited for the
-- model, asks for that. `searchIndexedAt` and
-- `SearchIndexActivity` feed the live view of search indexing in Settings.

-- AlterTable
ALTER TABLE "File" ADD COLUMN     "ocrModel" TEXT,
ADD COLUMN     "ocrQueued" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "searchIndexedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "SearchIndexActivity" (
    "worker" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "lines" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SearchIndexActivity_pkey" PRIMARY KEY ("worker")
);

-- CreateIndex
CREATE INDEX "File_searchIndexedAt_idx" ON "File"("searchIndexedAt");

-- Files whose text is asked for, which are few: with OCR off, every
-- indexing run drops their requests.
CREATE INDEX "File_ocrQueued_idx" ON "File"("id") WHERE "ocrQueued";
