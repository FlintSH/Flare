---
title: Storage and quotas
description: Choose between a disk and an S3 bucket, move files from one to the other, and set how much people can upload.
---

# Storage and quotas

Flare stores files on your server's disk or in an S3 bucket. The disk needs no setup, but everything has to fit on it. With a bucket, files take no space on the server, and downloads and videos don't go through it.

## Local storage

Files are in `/app/uploads` inside the container. The [Compose file](./docker#_1-start-flare) mounts a volume there, and without one they disappear with the container.

Flare runs as user 1001. After copying files into the volume yourself, run this, or Flare may not be allowed to open or delete them:

```sh
docker compose exec flare chown -R 1001:1001 /app/uploads
```

If the container [runs without root](./docker#use-your-own-database-folder-or-user), it isn't allowed to do that. Use this instead:

```sh
docker run --rm --volume flare_uploads:/uploads alpine:3.22 chown -R 1001:1001 /uploads
```

## S3, R2 and MinIO

Create a private bucket and an access key for it, and enter both in **Settings → Storage**. Flare doesn't read `AWS_…` variables and can't use an instance role. Don't share the bucket with another Flare, because a storage scan in one offers to delete the other's profile pictures, favicon and data exports.

|               | Region                 | Custom endpoint                                                    | Force path style |
| ------------- | ---------------------- | ------------------------------------------------------------------ | ---------------- |
| Amazon S3     | the bucket's           | leave empty                                                        | off              |
| Cloudflare R2 | `auto`                 | `https://ACCOUNT_ID.r2.cloudflarestorage.com`, not a custom domain | off              |
| MinIO         | `us-east-1` by default | the API address, not the console's                                 | on               |

The bucket stays private, but its endpoint has to be a public HTTPS address, because browsers and chat apps load downloads, video and audio straight from it. With `http://minio:9000`, uploads work and downloads fail. If MinIO is behind your reverse proxy, give it a hostname of its own and pass `Host` on unchanged, or the links Flare signs are refused.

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

Storage scans need the first two rights. Without `s3:ListBucket`, a single missing file also makes a whole data export fail, because S3 reports it as access denied.

After saving, press **Test storage** in **Settings → Maintenance**. It doesn't notice every missing right, or whether browsers reach the bucket, so also upload a file over 10 MB, download it and press **Scan storage**. If something is refused, look up the code under [S3 errors](./troubleshooting#s3-errors).

## Let browsers upload straight to the bucket

Files over 10 MB can go from the browser straight to the bucket instead of through your server. S3 and R2 only allow that with a CORS rule on the bucket:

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

If the rule is missing or doesn't expose `ETag`, these uploads go through Flare. Uploads from ShareX and other tools that send a file in one request always do. MinIO needs no rule, because it allows every address by default.

## Changing backend or bucket

::: warning Changing the setting doesn't move files
Flare looks for every file in the storage you saved last. When you change the provider or the bucket, new files go to the new one and older files stop opening, until you copy them over or change the setting back.
:::

These steps move files from the disk to a bucket, and Flare only stops for one restart. They use the names from the [Compose file](./docker#_1-start-flare). Check `flare_uploads` against `docker volume ls`, or put your folder's path there, because Docker creates a missing volume and you'd copy nothing.

1. [Back up](./maintenance#make-a-backup) the database and the files.

2. Describe the bucket for rclone in `~/.config/rclone/rclone.conf`. The provider is `AWS`, `Cloudflare` or `Minio`, and on AWS you leave out `endpoint`.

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

3. Copy the files. `--exclude` leaves out finished data exports. They stay on the disk and work until they expire.

   ```sh
   docker run --rm \
     --volume flare_uploads:/uploads:ro \
     --volume ~/.config/rclone:/config/rclone \
     rclone/rclone copy /uploads bucket:YOUR-BUCKET --exclude "/.*/**"
   ```

4. Save the new storage in Flare and press **Test storage**. Then run `docker compose restart flare`. Uploads that are still running have to start over, but without the restart they'd end up in the old storage and be deleted in step 8. Upload a small file afterwards.

5. Copy again right away, because files that arrived in between don't open until then. Then run the command with `check --one-way` instead of `copy`. It has to report `0 differences found` and count your files as matching.

6. Tell Flare where its older files and profile pictures are now. Until you do, it still goes to the old storage when it deletes or exports them, opens an archive or shows a profile picture.

   ```sh
   docker compose exec -T db psql -U flare -d flare -c '
   UPDATE "File" SET "storageTarget" =
     (SELECT "storageTarget" FROM "File" ORDER BY "uploadedAt" DESC LIMIT 1);
   UPDATE "User" SET "avatarStorageTarget" =
     (SELECT "storageTarget" FROM "File" ORDER BY "uploadedAt" DESC LIMIT 1)
   WHERE "avatarStoragePath" IS NOT NULL;
   SELECT DISTINCT "storageTarget" FROM "File";'
   ```

   This gives every file the storage of the newest one and prints it. If that isn't the new storage, upload another file and run it again.

7. Press **Scan storage** in **Settings → Maintenance**. It shouldn't report missing objects or files on another backend. Past 50,000 objects it [can't look for missing ones](../admin/#when-a-scan-can-t-help), and step 5 is your only proof.

8. Wait a day, scan again and [delete the orphaned objects](../admin/#before-you-delete-anything), mostly files people deleted during the move. Then delete the old files from the disk. This command leaves finished exports and the search models there, so keep the volume mounted:

   ```sh
   docker compose exec flare sh -c 'rm -rf /app/uploads/[!.]*'
   ```

To go back to the disk, swap the two places in the command, leave out `:ro` and run the `chown` from [Local storage](#local-storage) after each copy, or uploads fail. Leave out the `rm` in step 8, because it would delete the files you've just copied back.

Between two buckets, describe both in `rclone.conf` and leave out the first `--volume` line. A new region, endpoint or path style for the same bucket needs no copying, only steps 4 and 6. In both cases Flare can't delete or export older files, look into older archives or show profile pictures until step 6 is done.

## Links and deleted files

On S3, Flare sends downloads, video and audio to a link on the bucket that works for up to six hours. Somebody who has that link can open the file for that long after you've made it private, unless you delete it.

If the bucket has versioning on, deleted files are still in it and you pay for them. Add a lifecycle rule that removes noncurrent versions.

An update that cuts off a large upload leaves its parts in the bucket too. A day later, **Scan storage** in **Settings → Maintenance** finds them and **Clean up** removes them. On AWS, a lifecycle rule that aborts incomplete multipart uploads does it for you.

## Limits and quotas

In **Settings → Storage**, **Maximum upload size** is 100 MB per file until you change it, and it applies to administrators too. Your reverse proxy may [refuse large files earlier](./reverse-proxy#upload-size-and-time-limits).

**User quotas** are off by default. When you turn them on, everyone gets the same amount, 10 GB unless you change it. You can't set it for one person, but roles with **Bypass storage quota** or **Administrator** have no quota. Private files count, and so do expired files that weren't deleted. Anyone over a lowered quota can't upload until they've deleted enough.

A finished data export takes about as much space as the account's files. Flare deletes it after 3 days unless you change **Keep finished data exports for**.
