---
title: Administration
description: What administrators can see, what the two search features cost your server, and what to check before you delete anything under Maintenance.
---

# Administration

What you find in the **Admin** menu depends on [your roles](./roles). Who can [create an account](./roles#accounts-and-sign-up) and how you [take access back](./roles#take-access-back) is on that page too.

## What administrators can see

Administrators can open every file on your server, private and password-protected ones too, without being asked for the password. So can anyone whose role has **View all content**, and your members should know that. [Who can open a file](../guide/sharing#who-can-open-a-file) has the rules for everybody else.

Private files aren't encrypted, so whoever runs the server or has a backup of it can read them too. A file's password can end up in your reverse proxy's [access log](../hosting/reverse-proxy#what-the-proxy-must-leave-alone), because what a visitor enters becomes [part of the page's address](../guide/sharing#passwords).

## Reading text in images and visual search

The switches are in the **Search** card under **Settings → General**. What your members can do with them is under [Text in images](../guide/library#text-in-images), and what they cost your server is in this table. Memory and times are measurements, so yours will differ.

|                                     | Read text in images                                                                        | Visual search                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| By default                          | On                                                                                         | Off                                             |
| Download, once, from huggingface.co | 31 MB, seconds after the first start                                                       | 156 MB, once you turn it on                     |
| Memory while it works               | About 500 MB for all of Flare, measured with a 12-megapixel photo                          | About 350 MB more, also while somebody searches |
| Memory is free again after          | 1 minute without work                                                                      | 5 minutes without work                          |
| 10,000 old images, on one core      | 3 to 8 hours, visual search included                                                       | 15 to 25 minutes                                |
| Space in the database               | The text it finds                                                                          | 0.5 KB an image, up to 4 KB a video             |
| Languages                           | Latin alphabet, Chinese and Japanese, but not Vietnamese, Cyrillic, Korean, Arabic or Thai | English descriptions                            |

Each uses at most one processor core. With both on, plan for about 1 GB for Flare alone. A server with 1 GB in total is too small for that.

With less than 700 MB of memory, swap included, Flare looks for text in a smaller copy of each image and misses some of the small print. It doesn't read those images again when you add memory.

Both run on your server, so no image and no search is sent anywhere. If the server has no internet access, you can [put the models there yourself](../hosting/configuration#models-without-internet-access).

Turning off **Read text in images** doesn't rule out that memory or the download, because people can still choose **Extract text** on an image, even visitors who aren't signed in. No setting turns that off, but each account or IP address gets only 20 readings in 10 minutes.

## Index existing files

Files uploaded while a switch was off aren't read when you turn it on. For those, open **Existing files** under the switches and choose **Index existing files**. It covers every account, starts with the newest files and goes on after a restart.

Your members may find new tags on old files afterwards, because their [**Extracted text** rules](../guide/library#automatic-tags) run on every image that's read.

**Pause** takes every file off the list, new uploads that wait for visual search included. To go on, choose **Index existing files** again. Turning a switch off doesn't delete what Flare has already read.

## Before you delete anything

**Scan storage** under **Settings → Maintenance** compares the stored files with the database and changes nothing. Files the database doesn't know are listed as **Orphaned objects**, and entries without a stored file as **Missing objects**. Anyone with **View settings** can look at the result, but sees file names only with **View all content**. Only administrators can scan or delete, and never with an API token.

::: warning After a restore, your newest uploads are listed as orphaned
After [a restore](../hosting/maintenance#restore), the older database doesn't know what people uploaded since that backup. Once these files are a day old, a scan lists them under **Orphaned objects**, and deleting them there can't be undone. Flare warns you with **Possible database restore**, but that warning can be missing once somebody has uploaded something new. To rescue the files, copy them out of the storage and upload them again.
:::

Before you remove the records of **Missing objects**, check that the disk is mounted and the settings name the right bucket, because the files may only be out of reach. Removing a record deletes the file's name, link and tags for good, even if the file turns up again. Flare refuses to remove them when more than half of your files are missing, but not when it's fewer.

If another Flare uses the same bucket, its profile pictures, favicon and data exports are listed as orphaned too, so [give each its own](../hosting/storage#s3-r2-and-minio).

Don't delete files from the uploads folder or the bucket by hand while Flare still lists them. It goes on showing them and counting their size until somebody deletes them in Flare.

## When a scan can't help

A scan stops after 50,000 files or 25 seconds, and you can't raise either limit. You then see `Scan truncated. Bulk deletion and record removal are disabled.`, and Flare doesn't look for missing files at all.

On S3, a scan skips folders it can't assign to an account. If a deleted account left files behind, they're in one of the **Unrecognized S3 prefixes left untouched**, next to whatever other programs have put there. You can't delete those in Flare, only in the bucket itself.

## Blocked deletions

If Flare can't remove a deleted file from the storage, it tries again. Deletions that need your help are listed under **Background queues & workers** as **Blocked storage deletions**, each with a reason.

| Reason                         | What happened                                                                                       | What to do                                                                                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Storage target changed**     | The bucket, region, endpoint or path style in your settings isn't the one the file was stored with. | Dismiss it and delete the file in the old bucket yourself.                                                                                              |
| **Unknown storage provenance** | Flare never recorded which storage the file is in.                                                  | Dismiss it and scan again. If the file is in the storage you use now, it's listed under **Orphaned objects**, except on S3 when its account is deleted. |
| **Stale avatar write intent**  | Flare was stopped while it saved a profile picture.                                                 | You can't dismiss this one, so run the commands below.                                                                                                  |

**Dismiss selected** clears the entry but not the file, so write down its path first. In a bucket, leave out the `uploads/` at the start.

If there are too many to do by hand, save the old bucket's settings again at a time when nobody uploads. Then choose **Retry failed** next to **Storage cleanup**, wait until nothing there is **Waiting**, and switch back. Until then, files in the new bucket don't open, and whatever is uploaded goes to the old one and stops opening afterwards.

A leftover profile picture needs these three commands. Flare has to be stopped for the second one, otherwise it could delete a picture that somebody is uploading at that moment. After the start, it deletes the leftover.

```sh
docker compose stop flare
docker compose exec -T db psql -U flare -d flare \
  -c 'UPDATE "StorageDeletion" SET "writePending" = false WHERE "writePending"' < /dev/null
docker compose start flare
```

If your Compose file isn't the one from this handbook, [use its names](../hosting/maintenance).
