-- Account upload defaults can follow the instance's. Existing values stay
-- as they are, as the account's own choice; new accounts start with none.
ALTER TABLE "User" ALTER COLUMN "randomizeFileUrls" DROP NOT NULL,
  ALTER COLUMN "randomizeFileUrls" DROP DEFAULT,
  ALTER COLUMN "defaultFileExpiration" DROP NOT NULL,
  ALTER COLUMN "defaultFileExpiration" DROP DEFAULT,
  ALTER COLUMN "defaultFileExpirationAction" DROP NOT NULL,
  ALTER COLUMN "defaultFileExpirationAction" DROP DEFAULT,
  ADD COLUMN "defaultFileVisibility" "FileVisibility";

-- Uploads were always public before, so existing accounts keep that too.
UPDATE "User" SET "defaultFileVisibility" = 'PUBLIC';
