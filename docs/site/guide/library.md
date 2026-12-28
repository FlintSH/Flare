---
title: Files, folders and tags
description: How to find one file among thousands, share a folder, delete things without losing more than you meant to, and use archives and tags.
---

# Files, folders and tags

Everything you upload is on the **Files** page. If a button is missing on your screen, your [role](../admin/roles#permission-reference) probably doesn't allow it.

## Find a file

<Screenshot src="/screenshots/library.webp" alt="The Files page with search, Filter and the sort order at the top, the folder row below, and six file cards that show access, folder and tag." />

Search looks at file names and at the [text in your images](#text-in-images). It doesn't look inside PDFs, text files or pastes. What you type has to be there in one piece, so `acme invoice` doesn't find `acme-invoice.pdf`. One unusual word works best. Capitals don't matter.

Filters apply on top of that, and only one of them can be a tag. You don't have to open **Filter** to set one. Type `images`, `private`, `untagged` or the name of a tag or folder into the search field, then pick it from the list.

<Screenshot src="/screenshots/filter.webp" alt="The Filter panel open on the Files page, with Images and the tag prints chosen and shown as tokens in the search field." />

While a folder is open, you see and search only the files directly in it. Choose **All files** to search everything, subfolders included.

If you only remember roughly when you uploaded something, sort by date and drag along the right edge of the window to that month. On a phone or in a smaller window, that's **Browse by date…** in the sort menu. Then open a file and go through the others on your screen with the arrow keys.

Your browser's search (<kbd>Ctrl</kbd>+<kbd>F</kbd>) misses most of your files, because it sees only the cards near the ones on your screen. On any page, the keyboard shortcut <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> on a Mac) opens a search that finds short links too. <kbd>Ctrl</kbd>+<kbd>Enter</kbd> there copies the link of the file or short link you've chosen.

You can bookmark a filtered view. Its address contains your search and filters, but it doesn't show anybody else your files.

## Share a folder

Open the folder, choose **Share** and then **Create and copy link**. Anyone with the link sees the folder's name and can open its public files without an account.

Private files don't show up, and neither do subfolders, which need a link of their own. A file with a password is a locked tile without its name, type or preview.

Public files you add later show up there too, and Flare doesn't always warn you. It says nothing when you drop files onto the open folder, move a file you've opened or switch one to **Public**.

**Disable link** ends the folder's link, and sharing the folder again gives you a new one. The links of the single files still work, though. Anyone who saved one can open that file until you [take it back](./sharing#take-a-link-back).

You can't put a password on a folder link, only on the files in it. Nobody can upload through the link, and there's no button to download everything. To give people one download, select the files, choose **Create archive**, switch [the archive](#archives) to **Public** and share its link. Private files in your selection end up in it too.

## Change or delete files

<Screenshot src="/screenshots/file-sheet.webp" alt="The sheet of aurora.jpg with its preview, link, access, password, expiry, folder, tags and activity, and Rename at the top." />

Click a file to change its name, access, expiry, folder or tags. A new name doesn't change the link, which may still contain the old one. If the old name has to go, upload the file again under the new one and delete the first.

Choose **Select** to change up to 100 files at once. **Select visible files** adds only the cards on your screen, so scroll down and choose it again for more. Changing the search, a filter, the folder or the sort order clears your selection. To tag more than 100 files, give the tag a [rule](#automatic-tags) and apply it to existing files.

**Access and expiration** changes every selected file the moment you choose something. A time under **Expires** deletes them all for good when it's up, unless you choose **Then make private** first. Flare doesn't ask, and there's no undo, because it doesn't remember what each file had before.

Deleting does ask first, but it's final, because Flare has no trash.

## Delete a folder or a tag

Removing a folder doesn't delete the files in it. They move up one level together with the subfolders, or to **Unfiled** if the folder was at the top. If the folder they move to is shared, its link then shows the public ones. Links to the files still work. Only the folder's own link ends.

You delete a tag under **Filter**, **Manage tags**. That takes it off your files and deletes its rule, but not the files.

::: warning Also permanently delete
Both dialogs offer this as a checkbox. For a folder, it deletes everything in it and in its subfolders, including private files and files your current filter hides. For a tag, it deletes every file that has it, in any folder.
:::

## Archives

<Screenshot src="/screenshots/archive.webp" alt="The share page of a ZIP with its files listed on the left and one photo open on the right." />

**Browse archive** in a file's **⋯** menu shows what's in a ZIP, TAR, TAR.GZ or GZ file without unpacking it. Visitors get the same list on the share page.

RAR, 7z and split ZIP files can only be downloaded. The same goes for an archive inside another one. In an encrypted ZIP you see the names but can't open the files, because Flare doesn't ask for its password.

**Extract all** unpacks everything into a new folder, subfolders included, or nothing at all. One encrypted, damaged or oddly named file is enough to stop it, and so is a symbolic link. It also stops when you leave the page. If Flare refuses an archive, unpack it on your computer and [upload the folder](./uploading#folders-and-drops-on-other-pages) instead.

**Create archive** packs the files you've selected as ZIP or TAR.GZ. They end up side by side, without your folders, and a second `report.pdf` becomes `report (2).pdf`.

New archives and extracted files are private and never expire, unless you choose an upload profile that says otherwise. You can copy a new archive's link right away, but until you switch its **Access** to **Public**, it works only for you and the people who run your Flare.

::: warning Passwords and Private don't count inside an archive
Whoever can open an archive can read and save every file in it, and a public one needs no account. Flare doesn't encrypt archives, and the copies in them don't have your files' passwords or access settings.
:::

A new archive and each extracted file also have to fit your quota and your [upload limit](./uploading#size-and-quota), which stops you first if it's the usual 100 MB. No setting raises these limits:

|                                 | Browse                                | Extract all | Create archive |
| ------------------------------- | ------------------------------------- | ----------- | -------------- |
| The archive and each file in it | Any size                              | 256 MB      | 256 MB         |
| Everything unpacked             | Any size, but 64 GB for TAR.GZ and GZ | 512 MB      | 512 MB         |
| Files and folders in it         | The first 100,000                     | 1,000       | 100 files      |
| Time                            | 2 minutes to list a TAR, TAR.GZ or GZ | 2 minutes   | 2 minutes      |

## Automatic tags

Under **Filter**, **Manage tags**, open a tag and turn on **Add automatically**. From then on, every new file whose name contains your text gets the tag. With **Extracted text**, it's every image in which Flare reads that text. There are no wildcards, so write `.png` and not `*.png`. A tag can have only one rule.

A **File name** rule looks at a file only when it's uploaded. Renaming the file later doesn't add the tag. For files you already have, choose **Apply to existing files** when you save the rule, or **Apply rule to existing files…** in the tag later. An **Extracted text** rule then finds only images whose text has already been read.

If you take a tag off a file, its rule won't put it back. Changing a rule or turning it off doesn't take the tag off files that have it.

## Text in images

Flare reads the text in your images, so you can find a screenshot by a word in it. That works for JPEG, PNG, WebP, AVIF, GIF and TIFF files of up to 64 MB and 100 megapixels. Larger images and HEIC, BMP and SVG files turn up only by name. Flare can read Latin letters, Chinese and Japanese, but not Vietnamese, Cyrillic, Korean, Arabic or Thai.

An administrator can turn that off. Images uploaded while it's off have no text until you open one and choose **Extract text**, or until it's on again and an administrator runs [**Index existing files**](../admin/#index-existing-files).

If an administrator has turned on visual search, you can also describe in English what a picture or video shows, like `whiteboard` or `red car`.
