-- Only replace bucket URLs matching the recorded avatar, never identity provider pictures.
UPDATE "User"
SET "image" = '/api/avatars/' || split_part("avatarStoragePath", '/', 3)
WHERE "avatarStorageTarget"->>'provider' = 's3'
  AND "avatarStoragePath" ~ '^uploads/avatars/[A-Za-z0-9_.-]+[.]jpg$'
  AND "image" ~ '^https?://'
  AND substring(split_part("image", '?', 1) FROM '(/avatars/[^/]+)$')
      = '/' || substr("avatarStoragePath", length('uploads/') + 1);
