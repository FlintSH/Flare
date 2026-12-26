-- Finished thumbnails of images, so a restart or an update doesn't make them
-- again. Rows go with their file. Nothing is backfilled.

-- CreateTable
CREATE TABLE "Thumbnail" (
    "fileId" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "image" BYTEA NOT NULL,

    CONSTRAINT "Thumbnail_pkey" PRIMARY KEY ("fileId","width")
);

-- AddForeignKey
ALTER TABLE "Thumbnail" ADD CONSTRAINT "Thumbnail_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "File"("id") ON DELETE CASCADE ON UPDATE CASCADE;
