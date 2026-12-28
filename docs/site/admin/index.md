---
title: Administration
description: What administrators can see, what the two search features cost your server, and what to check before you delete anything under Maintenance.
---

# Administration

What's in your **Admin** menu depends on [your roles](./roles). The page about roles also covers who can [create an account](./roles#accounts-and-sign-up) and how to [take access back](./roles#take-access-back).

## What administrators can see

Administrators can open, share and delete every file on the server, even [private ones](../guide/sharing#who-can-open-a-file), without being asked for a file's password. What they open or download is in the [audit log](./audit#which-event-answers-your-question). Anyone whose role has **View all content** can open every file too, and your members should know that.

Private files aren't encrypted, so anyone who runs the server or has a backup of it can read them. When a visitor types a file's password, it becomes [part of the page's address](../guide/sharing#passwords). If your reverse proxy keeps an [access log](../hosting/reverse-proxy#what-the-proxy-must-leave-alone), the password can end up in there.

## Reading text in images and visual search

Your members can find a picture by [a word in it](../guide/library#text-in-images). With visual search, they can also describe in English what it shows, like `red car`. Both have a switch in the **Search** card under **Settings → General**. Memory and times in this table are measurements, so yours will differ:

|                                     | Read text in images                                       | Visual search                                         |
| ----------------------------------- | --------------------------------------------------------- | ----------------------------------------------------- |
| By default                          | On                                                        | Off                                                   |
| Download, once, from huggingface.co | A 31 MB model, seconds after the first start              | A 156 MB model, once you turn it on                   |
| Memory while it works               | About 500 MB for all of Flare (with a 12-megapixel photo) | About 350 MB on top of that, also while people search |
| Memory is free again after          | 1 minute without work                                     | 5 minutes without work                                |
| 10,000 old images, on one core      | 3 to 8 hours for both together                            | 15 to 25 minutes on its own                           |

With both on, a server with 1 GB of memory is too small: Flare alone can take about that much. Below 700 MB (swap included), Flare looks for text in a smaller copy of each image and misses some of the small print. It won't read those images again if you add memory later.

Both run on your server (each on one processor core at most), so no image and no search is sent anywhere. If it has no internet access, you can [put the models there yourself](../hosting/configuration#models-without-internet-access).

Turning off **Read text in images** doesn't always save you the memory or the download. People can still choose **Extract text** on an image, even visitors who aren't signed in. No setting turns that off, but each account or IP address only gets 20 readings in 10 minutes.

## Index existing files

When you turn a switch on, it doesn't cover files uploaded while it was off. For those, open **Existing files** under the switches and choose **Index existing files**. It goes through every account and carries on after a restart. Old files may get new tags this way, because members can have [rules that tag images by their text](../guide/library#automatic-tags).

**Pause** empties the list of waiting files, including new uploads that visual search hasn't got to yet. To go on, choose **Index existing files** again. Flare keeps what it has already read, even if you turn the switch off.

## Before you delete anything

You can't break anything with **Scan storage** under **Settings → Maintenance**. It only compares the stored files with the database. But what you delete from these two lists is gone for good:

| List                 | What's on it                                  | What you lose                                                   |
| -------------------- | --------------------------------------------- | --------------------------------------------------------------- |
| **Orphaned objects** | Stored files the database doesn't know        | The file                                                        |
| **Missing objects**  | Entries in the database without a stored file | The file's name, link and tags, even if the file turns up again |

::: warning After a restore, your newest uploads are listed as orphaned
A [restored database](../hosting/maintenance#restore) doesn't know what people uploaded since the backup. Once those files are a day old, a scan lists them under **Orphaned objects**. Flare warns you there with **Possible database restore**, but the warning can be missing once somebody has uploaded something new. On S3, files from people who signed up after the backup are under [**Unrecognized S3 prefixes left untouched**](#when-a-scan-can-t-help) instead, without a warning. Don't delete any of them until you've copied them out of the storage and uploaded them again.
:::

If another Flare [shares your bucket](../hosting/storage#s3-r2-and-minio), you'll also find its profile pictures, favicon and data exports under **Orphaned objects**.

Files under **Missing objects** aren't always lost. Maybe the disk isn't mounted, or they weren't copied when you [moved to another storage](../hosting/storage#changing-backend-or-bucket). Check that before you remove any records: Flare only stops you if more than half of your files are missing.

If you remove a file from the uploads folder or the bucket yourself, Flare goes on showing it and counting its size until you also delete it in Flare.

## When a scan can't help

`Scan truncated. Bulk deletion and record removal are disabled.` means you've hit a limit you can't raise. A scan stops after 50,000 files or 25 seconds, and then Flare doesn't look for missing files at all.

On S3, folders that Flare can't assign to an account are listed as **Unrecognized S3 prefixes left untouched**. They can be from other programs or a deleted account, but also from somebody who got a new **URL ID** or signed up after the backup you've restored. Before you delete any, do [step 6 of a storage move](../hosting/storage#changing-backend-or-bucket), even if you've never made one, and scan again. Folders that Flare still uses are then off the list. Make sure nobody needs the rest. You can only delete them in the bucket itself.

## Blocked deletions

When Flare can't remove a deleted file from the storage, it tries again on its own. Deletions that need your help are under **Background queues & workers** as **Blocked storage deletions**:

| Reason                         | What happened                                                                                       | What to do                                                                                                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Storage target changed**     | The bucket, region, endpoint or path style in your settings isn't the one the file was stored with. | Dismiss it and delete the file in the old bucket yourself.                                                                                                                                                    |
| **Unknown storage provenance** | Flare never recorded which storage the file is in.                                                  | Dismiss it and scan again. If the file is in the storage you use now, it's listed under **Orphaned objects**. On S3, a deleted account's files are under **Unrecognized S3 prefixes left untouched** instead. |
| **Stale avatar write intent**  | Flare was stopped while it saved a profile picture.                                                 | Run the commands below.                                                                                                                                                                                       |

**Dismiss selected** clears the entry but not the file, so write down the path first. In a bucket, leave out the `uploads/` at the start.

If you've changed the bucket and there are too many files to delete by hand, Flare can do it for you. Pick a time when nobody uploads: until you're done, files in the new bucket don't open, and new uploads end up in the old one and won't open later. Save the old bucket's settings again, choose **Retry failed** next to **Storage cleanup**, and wait until nothing there is **Waiting**. Then go back to the new bucket.

These three commands make Flare delete the leftover profile picture. Flare has to be stopped for the second one, or it could delete a picture that somebody is uploading at that moment.

```sh
docker compose stop flare
docker compose exec -T db psql -U flare -d flare \
  -c 'UPDATE "StorageDeletion" SET "writePending" = false WHERE "writePending"' < /dev/null
docker compose start flare
```

If your Compose file isn't the one from this handbook, [change the names in the commands](../hosting/maintenance).
