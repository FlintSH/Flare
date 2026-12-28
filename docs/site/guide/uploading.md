---
title: Uploading files
description: How big a file can be, what its link is called, and which settings an upload gets.
---

# Uploading files

Files go up as soon as you drop, choose or paste them on **Upload**. When you change a setting under the drop area, only the files you add afterwards get it.

<Screenshot src="/screenshots/upload.webp" alt="The Upload page after four photos finished, with an expiry and a folder set and one button that copies all four links." />

## Size and quota

A file can be up to 100 MB, unless whoever runs your Flare [set another limit](../hosting/storage#limits-and-quotas). You see yours in the empty drop area. If there's also a limit for everything you store, it's in **Profile → Your data**. Private files count towards that one, and so do expired files that Flare made private. Deleting a file frees its space right away.

## What the link is called

`My Report.PDF` gets a link like `https://files.example.com/x7Kp2/my-report.pdf`. The part in the middle is your account's ID, and the rest is the file's name in small letters, with a hyphen for anything that isn't A to Z or a digit. A name with neither, like `日本語.png`, becomes six random characters. The file itself isn't renamed.

Another file with the same name doesn't replace the first one. Its link gets a random ending, like `my-report-3f9c2a71-b04.pdf`.

Somebody who has one of your links knows that ID, and can [open your other public files](./sharing#who-can-open-a-file) by guessing their names. To make that hard, choose **Random names** under **Profile → Uploads → Default → More**. New links then have six random characters instead of the name.

A **Vanity URL** from **Profile → Account** replaces the ID in the links you get right after an upload. What you copy later in **Files** still has the ID. If you change or clear the vanity URL, every link with the old one breaks, and Flare doesn't warn you. They work again if you put the old one back, unless somebody else has taken it by then. Links with the ID work either way.

## Folders, and drops on other pages

A folder you drop becomes a folder in Flare, subfolders included, if your role has **Manage folders**. Otherwise all the files arrive in one place. If you already have a folder with that name there, the files go into it, and if it's shared, people can see the public ones. Empty folders are skipped.

Files you drop or paste on any other page get [your Default](#upload-settings-and-profiles) and go into the folder you have open. If that folder is [shared](./library#share-a-folder), people can see the public ones on its page right away.

## Pause, cancel or close the tab

**Cancel** deletes what Flare has of a file so far, but not the files that are done. Once a file says **Finishing…** you can't cancel it anymore, so delete it afterwards.

If you closed the tab, you have 24 hours before Flare deletes the unfinished upload. Add the same file again in the same browser, with the same settings, and it continues where it stopped if it's over 10 MB. Smaller files start again, and so do files with a password and files you dropped or pasted on another page. Finished files are in **Files**, even though the list of links is gone.

For a file over 10 MB, an expiry like **After 1 hour** counts from the start of the upload, pauses included. If it runs out first, Flare refuses the file with `The selected expiration passed before upload finished.`

## When a file is refused

Flare takes every type of file. `File type mismatch` means that the name's ending doesn't fit what's in it, like a ZIP called `photo.png`. Give it the right ending and add it again, or pack it into a ZIP if you don't know which one is right.

**Paused** after an error means that the waiting files would have failed too. Fix the cause, then choose **Resume**.

If the message is about the server's request size limit, the proxy in front of Flare refused the file. Whoever runs it has to [raise the limit](../hosting/reverse-proxy#upload-size-and-time-limits).

## Upload settings and profiles

An upload gets your Default from **Profile → Uploads** unless you choose something else. On a new account that's public, with no expiry and the original name. You can save other sets of settings there, called profiles. Changing any of them only affects new uploads.

| You upload                                                      | What the file gets                                                                                          |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| On **Upload** or **Paste**                                      | Your Default or the profile you pick, then what you change there                                            |
| On any other page                                               | Your Default, in the folder you have open                                                                   |
| With [ShareX, another tool](./screenshot-tools) or an API token | Your Default or the connection's profile, then the connection's own settings, then what the script asks for |
| Through an [agent](./agents) you signed in                      | Your Default, then what the agent asks for                                                                  |

Where two of them disagree, the later one counts. A connection with a profile or settings of its own is strict, though, and a script that contradicts them gets a [`403`](../api/#bind-uploads-to-a-profile).

A profile replaces your Default instead of adding to it, and a new one starts at **Public** even if your Default is **Private**. **Use as default** copies a profile into your Default, so later changes to that profile don't reach it. If your Default is a profile with its own name, the other profile takes its place instead, and later changes to that one count.

If you delete a folder that your Default or a profile uses, new uploads go in without one. A connection that loses its own folder falls back to the one of its profile or your Default, even if that one is shared.
