---
title: Files, folders and tags
description: How to find one file among thousands, share a folder, delete things without losing more than you meant to, and use archives and tags.
---

# Files, folders and tags

Everything you upload is on the **Files** page.

## Find a file

<Screenshot src="/screenshots/library.webp" alt="The Files page with search, Filter and the sort order at the top, the folder row below, and six file cards that show access, folder and tag." />

Type one unusual word from the file's name into the search field. Capitals don't matter. Two words have to be in there exactly as you type them: `acme invoice` doesn't find `acme-invoice.pdf`.

For a screenshot, a word you remember from the picture also works. Flare reads the [text in your images](#text-in-images), but it doesn't look inside PDFs, text files or pastes. If [visual search](#text-in-images) is on, describe the photo you're looking for, like `red car`.

To narrow it down, open **Filter**. Or type `images`, `private`, `untagged` or the name of a tag or folder into the search field, pick it from the list and then type your word. You can combine filters as long as only one of them is a tag, and bookmark the result.

<Screenshot src="/screenshots/filter.webp" alt="The Filter panel open on the Files page, with Images and the tag prints chosen and shown as tokens in the search field." />

Inside a folder, you only see and search the files directly in it. To search all your files, choose **All files**.

If you only remember roughly when you uploaded something, sort by date and drag along the right edge of the window to that month. (On a phone or in a smaller window, use **Browse by date…** in the sort menu.) Then open a file and go through the others on your screen with the arrow keys.

Your browser's own search (<kbd>Ctrl</kbd>+<kbd>F</kbd>) only finds files that are on your screen or just outside it. Press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> on a Mac) instead, which works on any page and finds your short links too. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> there copies the link of the file or short link you've chosen.

## Share a folder

Open the folder, choose **Share** and then **Create and copy link**. Anyone with the link sees the folder's name and can open the public files in it, without an account. They can't upload anything, and they don't see private files or subfolders (a subfolder needs its own link).

You can't put a password on the folder's link, only on the files in it. A file with a password shows up as a locked tile, without its name, type or preview.

Public files you add later are shared too. You get no warning when you drop files into the folder, when you open a file and change its folder to this one, or when you switch a file in it to **Public**.

To stop sharing, choose **Share** and then **Disable link**. If you share the folder again, it gets a new link. The files in it have links of their own: anyone who saved one can still open that file until you [take it back](./sharing#take-a-link-back).

To give somebody everything at once, select the files (private ones end up in the archive too), choose **Create archive**, switch [the archive](#archives) to **Public**, give it a password and send its link. It's saved in the folder you have open. Without a password, everybody with that folder's link can open it too, and a name like `archive.zip` is easy to guess.

## Change or delete files

<Screenshot src="/screenshots/file-sheet.webp" alt="aurora.jpg opened, with its preview, link, access, password, expiry, folder, tags and activity, and Rename at the top." />

Click a file to change its name, access, expiry, folder or tags. Renaming it doesn't change its link, so the old name may still be in there. If you don't want that, upload the file again with the new name and delete the old file.

With **Select**, you can change up to 100 files at once. **Select visible files** only adds the ones on your screen, so scroll down and choose it again for more. You lose your selection if you change the search, a filter, the folder or the sort order.

Be careful with **Access and expiration**. What you choose there applies to every selected file right away, and there's no undo. If you pick a time under **Expires**, all of them are deleted for good when it's up. To make them private instead, choose **Then make private** before you pick the time. If you've picked the wrong files, set **Expires** to **Never** before the time is up. An administrator can look up the files' old access in the [audit log](../admin/audit), under **File update**.

When you delete files, Flare asks first, but there's no trash to get them back from.

To tag more than 100 files, give a new tag a [rule](#automatic-tags) and apply it to existing files. You can then delete them all [with the tag](#delete-a-folder-or-a-tag), but check them first: a rule for `log` also tags `catalog.pdf`.

## Delete a folder or a tag

Removing a folder doesn't delete the files in it, and their links still work. The files move up one level together with the subfolders, or to **Unfiled** if the folder was at the top. If they end up in a folder you've shared, people with its link can see the public ones.

Deleting a tag under **Filter → Manage tags** doesn't delete any files either.

::: warning One checkbox deletes the files too
When you remove a folder or delete a tag, there's a checkbox called **Also permanently delete**. For a folder, it deletes everything in it and in its subfolders, including private files and files that your current filter hides. For a tag, it deletes every file that has it, in any folder.
:::

## Archives

<Screenshot src="/screenshots/archive.webp" alt="The share page of a ZIP with its files listed on the left and one photo open on the right." />

To see what's in a ZIP, TAR, TAR.GZ or GZ file without unpacking it, choose **Browse archive** in its **⋯** menu. **Extract all** in the window that opens unpacks everything into a new folder and keeps the subfolders.

This doesn't work for RAR, 7z and split ZIP files, or for an archive inside another one. In an encrypted ZIP, you see the names of the files but can't open them. **Extract all** won't unpack anything if the archive has even one encrypted or damaged file, symbolic link or unusable name, like one with a `:` in it or two that differ only in capitals. Unpack archives like that on your computer and [upload the folder](./uploading#folders-and-drops-on-other-pages).

**Create archive** packs the files you've selected into a ZIP or TAR.GZ. They end up side by side in it, without your folders, and a second `report.pdf` becomes `report (2).pdf`.

New archives and extracted files are private and never expire, unless you choose an upload profile that says otherwise.

::: warning Files in an archive aren't protected
Flare doesn't encrypt archives. Anyone who can open one can read and save every file in it, even files that are private or have a password on Flare. If the archive is public, they don't need an account either.
:::

The limits below are fixed. A new archive and each extracted file also have to fit your quota and your [upload limit](./uploading#size-and-quota). If that's the usual 100 MB, it counts instead of the 256 MB.

|                                 | Browse                                | Extract all | Create archive |
| ------------------------------- | ------------------------------------- | ----------- | -------------- |
| The archive and each file in it | Any size                              | 256 MB      | 256 MB         |
| Everything unpacked             | Any size, but 64 GB for TAR.GZ and GZ | 512 MB      | 512 MB         |
| Files and folders in it         | The first 100,000                     | 1,000       | 100 files      |
| Time                            | 2 minutes to list a TAR, TAR.GZ or GZ | 2 minutes   | 2 minutes      |

## Automatic tags

Each tag can have one rule that adds it to every new file with a certain text in its name. Under **Filter → Manage tags**, open the tag, turn on **Add automatically** and type the text. There are no wildcards: write `.png`, not `*.png`. If you choose **Extracted text** instead of **File name**, an image gets the tag when Flare reads that text in it.

For the files you already have, choose **Apply to existing files** when you save the rule, or **Apply rule to existing files…** in the tag later. With **Extracted text**, that only finds images whose text has already been read.

If you rename a file, change the rule or turn it off, your files keep the tags they have.

## Text in images

|           | Flare can read                   | Flare can't read                           |
| --------- | -------------------------------- | ------------------------------------------ |
| File type | JPEG, PNG, WebP, AVIF, GIF, TIFF | HEIC, BMP, SVG                             |
| Size      | Up to 64 MB and 100 megapixels   | Anything larger                            |
| Writing   | Latin letters, Chinese, Japanese | Vietnamese, Cyrillic, Korean, Arabic, Thai |

An administrator can turn this off. Images you upload in the meantime aren't read, but you can open one and choose **Extract text**. To have all of them read, an administrator has to turn it on again and run [**Index existing files**](../admin/#index-existing-files).

Visual search has to be turned on by an administrator. Then you can find a picture or video by describing it in English.
