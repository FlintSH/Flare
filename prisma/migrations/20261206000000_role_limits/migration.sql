-- Upload limits a role can set. Null means the role leaves the limit to
-- Everyone's, which lives in the instance settings.
ALTER TABLE "Role" ADD COLUMN "maxUploadMb" INTEGER;
ALTER TABLE "Role" ADD COLUMN "storageQuotaMb" INTEGER;
ALTER TABLE "Role" ADD COLUMN "unlimitedStorage" BOOLEAN NOT NULL DEFAULT false;
