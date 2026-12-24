-- Revoked tokens already open nothing, and the app now deletes a token instead.
DELETE FROM "ApiToken" WHERE "revokedAt" IS NOT NULL;

-- Before 3.2, deleting an upload profile left its tokens naming it, and their
-- uploads were refused. They upload again with settings of their own, private.
UPDATE "ApiToken" AS token
SET "profileId" = NULL,
    "uploadOptions" = '{"visibility":"PRIVATE"}'::jsonb || CASE
      WHEN jsonb_typeof(token."uploadOptions") = 'object' THEN token."uploadOptions"
      ELSE '{}'::jsonb
    END
WHERE token."profileId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "UploadProfile" AS profile
    WHERE profile."id" = token."profileId" AND profile."userId" = token."userId"
  );
