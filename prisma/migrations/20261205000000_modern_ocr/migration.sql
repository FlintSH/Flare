-- OCR moves from Tesseract to PP-OCRv6. Text already read stays as it is:
-- `ocrModel` is null for it, which Settings counts as read by Tesseract and
-- offers to read again. Nothing is queued here. `searchIndexedAt` and
-- `SearchIndexActivity` feed the live view of search indexing in Settings.

-- AlterTable
ALTER TABLE "File" ADD COLUMN     "ocrModel" TEXT,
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
