---
title: Storage and quotas
description: Choose between a disk and an S3 bucket, move files from one to the other, and set how much people can upload.
---

# Storage and quotas

Flare stores files on your server's disk or in an S3 bucket. The disk works without any setup. Before it fills up, you can [move your files to a bucket](#changing-backend-or-bucket).

## Local storage

Your files are in `/app/uploads` inside the container. Without the [Compose file](./docker#_1-start-flare), you have to mount a volume there, or they disappear with the container.

Flare runs as user 1001. If you've copied files into the volume yourself, it may not be allowed to open or delete them. This changes the owner:

```sh
docker compose exec flare chown -R 1001:1001 /app/uploads
```

If you [start the container without root](./docker#use-your-own-database-folder-or-user), it isn't allowed to do that. Use a second container (`flare_uploads` is your volume or folder):

```sh
docker run --rm --volume flare_uploads:/uploads alpine:3.22 chown -R 1001:1001 /uploads
```

## S3, R2 and MinIO

Create a private bucket and an access key for it, and enter both in **Settings → Storage**. If you already have files, don't save yet: [copy them to the bucket](#changing-backend-or-bucket) first.

|               | Region                 | Custom endpoint                                                     | Force path style |
| ------------- | ---------------------- | ------------------------------------------------------------------- | ---------------- |
| Amazon S3     | your bucket's          | leave empty                                                         | off              |
| Cloudflare R2 | `auto`                 | `https://ACCOUNT_ID.r2.cloudflarestorage.com` (not a custom domain) | off              |
| MinIO         | `us-east-1` by default | the API address, not the console's                                  | on               |

Don't put two Flares in one bucket. A storage scan in one offers to delete the other's profile pictures, favicon and data exports.

Browsers and chat apps load downloads, video and audio straight from the bucket, except through a **Direct link**. The bucket itself stays private.

MinIO on your own server needs a public HTTPS address as its endpoint: with `http://minio:9000`, uploads work and downloads fail. If it's behind your reverse proxy, give it a hostname of its own and pass `Host` on unchanged, or everything fails with `SignatureDoesNotMatch`.

On AWS, the key needs this policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket", "s3:ListBucketMultipartUploads"],
      "Resource": "arn:aws:s3:::YOUR-BUCKET"
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:AbortMultipartUpload",
        "s3:ListMultipartUploadParts"
      ],
      "Resource": "arn:aws:s3:::YOUR-BUCKET/*"
    }
  ]
}
```

Once you've saved, press **Test storage** in **Settings → Maintenance**. The test doesn't notice every mistake, so try it for real: upload a file over 10 MB, download it and press **Scan storage**. If you get an error, [look up its code](./troubleshooting#s3-errors).

## Let browsers upload straight to the bucket

Files over 10 MB don't have to go through your server. MinIO allows that by default, but on S3 and R2, the bucket needs a CORS rule with your Flare's address (`NEXTAUTH_URL`):

```json
[
  {
    "AllowedOrigins": ["https://files.example.com"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

If the rule is missing or wrong, uploads still work, but they go through your server. That's always the case with tools like ShareX.

## Move your files to a bucket {#changing-backend-or-bucket}

::: warning Changing the setting doesn't move files
If you switch to another provider or bucket, the files you already have stop opening until you've copied them over or changed the setting back.
:::

Flare keeps running during the move, apart from one restart. The commands use the names from the [Compose file](./docker#_1-start-flare). Where they say `flare_uploads`, put your volume's name from `docker volume ls`, or your folder's path. Docker doesn't complain about a wrong name: it creates an empty volume, and you copy nothing.

1. [Back up](./maintenance#make-a-backup) the database and the files.

2. Step 3 copies the files with rclone (in a container, so there's nothing to install). Describe your bucket for it in `~/.config/rclone/rclone.conf`, with the same region and endpoint as in Flare. The provider is `AWS`, `Cloudflare` or `Minio`. On AWS, leave out the `endpoint` line.

   ```ini
   [bucket]
   type = s3
   provider = Minio
   region = us-east-1
   endpoint = https://s3.example.com
   access_key_id = YOUR-KEY-ID
   secret_access_key = YOUR-SECRET-KEY
   no_check_bucket = true
   ```

3. Copy the files. Finished data exports stay on the disk and work there until they expire.

   ```sh
   docker run --rm \
     --volume flare_uploads:/uploads:ro \
     --volume ~/.config/rclone:/config/rclone \
     rclone/rclone copy /uploads bucket:YOUR-BUCKET --exclude "/.*/**"
   ```

4. Save the new storage in Flare and press **Test storage**. Then run `docker compose restart flare`, or uploads that are still running end up in the old storage and step 8 deletes them. Afterwards, upload a small file, which you'll need in step 6.

5. Run the command from step 3 again right away. Files that people uploaded in the meantime don't open until you do. Then run it with `check --one-way` instead of `copy`. It has to report `0 differences found` and about as many `matching files` as you have.

6. Flare still goes to the old storage to delete or export your older files, look into an archive or show a profile picture. Tell it where everything is now:

   ```sh
   docker compose exec -T db psql -U flare -d flare -c '
   UPDATE "File" SET "storageTarget" =
     (SELECT "storageTarget" FROM "File" ORDER BY "uploadedAt" DESC LIMIT 1);
   UPDATE "User" SET "avatarStorageTarget" =
     (SELECT "storageTarget" FROM "File" ORDER BY "uploadedAt" DESC LIMIT 1)
   WHERE "avatarStoragePath" IS NOT NULL;
   SELECT DISTINCT "storageTarget" FROM "File";'
   ```

   That sets everything to the newest file's storage. If the output isn't your new storage, upload another file and run the command again.

7. Press **Scan storage** in **Settings → Maintenance**. It shouldn't find missing objects or files on another backend. With more than 50,000 files, it [can't look for missing ones](../admin/#when-a-scan-can-t-help), so rely on step 5.

8. Wait a day, scan again and [delete the orphaned objects](../admin/#before-you-delete-anything) (mostly files that people deleted during the move). That only works up to 50,000 files. Then delete the old files from the disk. This command leaves finished exports and the search models there, so keep the volume mounted:

   ```sh
   docker compose exec flare sh -c 'rm -rf /app/uploads/[!.]*'
   ```

   Last, delete the `[bucket]` block with your secret key from `rclone.conf`.

To go back to the disk, do the same steps, but swap `/uploads` and `bucket:YOUR-BUCKET` in step 3 and leave out `:ro`. Uploads fail until you've run the `chown` from [Local storage](#local-storage), so do that after each copy. Don't run the `rm` in step 8: it would delete the files you've copied back. Delete the old files in the bucket instead, or you keep paying for them. Leave `.exports` there: Flare deletes those itself.

To move from one bucket to another, put both into `rclone.conf` and leave out the first `--volume` line. Instead of running the `rm` in step 8, delete the files in the old bucket.

If you only change the region, endpoint or path style of your bucket, there's nothing to copy: do steps 4 and 6.

In the last two cases, finished data exports can't be downloaded anymore. Until you've done step 6, new exports fail and profile pictures are missing. Files that people delete in the meantime stay in the bucket you've switched to, and you have to [delete them there yourself](../admin/#blocked-deletions).

## Links and deleted files

Downloads, video and audio go through a link to the bucket that works for up to six hours. Anyone who has that link can open the file even after you've made it private. To stop them, delete the file.

If versioning is on, the bucket keeps every file you delete, and you pay for it. Add a lifecycle rule that removes noncurrent versions.

You also pay for the parts of a large upload that an update has cut off. Wait a day, then press **Scan storage** and **Clean up** in **Settings → Maintenance**. On AWS, a lifecycle rule that aborts incomplete multipart uploads does it for you.

## Limits and quotas

A file can be up to 100 MB, even for administrators. You can change that with **Maximum upload size** in **Settings → Storage**. Your reverse proxy may [refuse large files earlier](./reverse-proxy#upload-size-and-time-limits).

To limit how much space each account can take, turn on **User quotas**. Everyone except administrators then gets 10 GB, or whatever you set. You can't set a different quota for one person, but a role with **Bypass storage quota** lifts it.

A finished data export takes up about as much space as the account's files. Flare deletes it after 3 days, unless you change **Keep finished data exports for**.
