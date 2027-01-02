---
title: Uploading files
description: How big a file can be, what its link is called, what happens to a photo's location, and which settings an upload gets.
---

# Uploading files

Drop, paste or choose files on the **Upload** page and they start uploading right away. Set the options under the drop area first: files you've already added keep their old settings. What you choose stays selected until you leave the page.

<Screenshot src="/screenshots/upload.webp" alt="The Upload page after four photos finished, with an expiry and a folder set and one button that copies all four links." />

## Size and quota

By default, files can be up to 100 MB. The empty drop area shows your limit, and the person who runs your Flare can [raise it](../hosting/storage#limits-and-quotas).

There may also be a limit on everything you store together, shown in **Profile → Your data**. Private files count towards it, including expired ones that Flare made private.

## What the link is called

`My Report.PDF` keeps its name in Flare, and gets a link like `https://files.example.com/x7Kp2/my-report.pdf`. The `x7Kp2` is your account's ID. After it comes the file's name in lowercase, with hyphens for everything except A to Z and digits. A name that has none of those, like `日本語.png`, turns into six random characters.

A second `My Report.PDF` doesn't replace the first. Its link gets a random ending, like `my-report-3f9c2a71-b04.pdf`.

Anyone with one of your links can [guess the links of your other public files](./sharing#who-can-open-a-file). To make that hard, choose **Random names** under **Profile → Uploads → Default → More**, and do the same in your other profiles. New links then have six random characters instead of the name. Archives you make in Flare and files you unpack there still have their names in the link, unless you pick a profile with random names for them.

A **Vanity URL** in **Profile → Account** puts a name you choose in place of the ID, but only in the links you get right after an upload. Links you copy later in **Files** still have the ID.

Choose a name you'll want to keep. When you change or clear it, every link with the old name breaks, and Flare doesn't warn you. You can only repair them by taking the old name back before somebody else does.

## Where a photo was taken

Phones save the place in every photo and video. Flare takes it out while you upload, whether you use the page, a tool or an [agent](./agents), and when you unpack an archive in Flare. The picture, its quality and everything else the camera saved, like the date, stay as they were. Only some edited PNGs lose the camera's other data too, because it's packed together with the place.

To keep the place, turn off **Remove location from photos and videos** under **Profile → Uploads**. It applies to your account's new uploads. Files you already have don't change either way: to take the place out of one, download it and upload it again.

This works for JPEG, PNG, WebP, HEIC, AVIF, MP4 and MOV. Flare leaves the place in:

- TIFF and raw photos, like DNG
- photos inside a ZIP or another archive that you upload
- drone, dashcam and action camera videos that record the route along with the picture
- captions, and names of cities or countries that somebody typed in

## Drop a folder, or files on another page {#folders-and-drops-on-other-pages}

Drop a whole folder and you get the same folders in Flare, apart from empty ones. If you already have a folder with that name there, the files go into it. Without **Manage folders** in your role, you only get the files.

You can also drop or paste files on most other pages. They get [your default settings](#upload-settings-and-profiles) and go into the folder you have open.

Either way, check whether the files go into a [shared folder](./library#share-a-folder). People with its link see every public file as soon as it's uploaded.

## Pause, cancel or close the tab

**Cancel** deletes the half-finished file, but not the files that are done.

If you closed the tab in the middle of a big file, add it again in the same browser, with the same settings. Files over 10 MB go on where they stopped, up to 24 hours after the upload started. A file with a password, or one you dropped or pasted on another page, starts from the beginning. The list of links is gone, but the finished files are in **Files**.

For files over 10 MB, an expiry like **After 1 hour** counts from the start of the upload, pauses included. If it runs out before the upload is done, you get `The selected expiration passed before upload finished.` instead of a link.

## When a file is refused

Flare takes every type of file. `File type mismatch` means that the file extension doesn't fit what's in the file, for example a ZIP called `photo.png`. Correct the extension and add the file again. If you don't know the right one, pack the file into a ZIP.

If **Upload** says **Paused** after an error, the files still waiting would have failed for the same reason. Fix that first, then choose **Resume**.

If the message is about the server's request size limit, the file didn't get past the proxy in front of Flare. The person who runs your Flare has to [raise the limit](../hosting/reverse-proxy#upload-size-and-time-limits).

## Upload settings and profiles

If you don't choose anything else, an upload gets your Default from **Profile → Uploads**. On a new account, that's public, with no expiry and the file's name in the link. Changes only affect new uploads. You can save other sets of settings there as profiles.

| You upload                                                      | What the file gets                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A file on **Upload**, or a paste                                | Your Default or the profile you pick, with your changes on the page       |
| With [ShareX, another tool](./screenshot-tools) or an API token | Its profile, or your Default if it has none, with its own settings on top |
| Through an [agent](./agents) you signed in                      | Your Default, unless the agent asks for something else                    |

A script that asks for something else gets a [`403`](../api/#bind-uploads-to-a-profile) if its token has a profile or settings of its own.

Check the visibility of every profile you make. A new one starts at **Public**, even if your Default is **Private**, because a profile replaces your whole Default.

**Use as default** copies a profile's settings into your Default. If you make that profile **Private** later on, your Default stays as it was, unless the profile is marked **Default** in the list.

If you delete the folder you've set for a tool or token, its next uploads go into the folder from its profile or your Default, even if that folder is shared.
