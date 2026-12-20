---
title: Tags and automatic organization
description: Label related files, tag a selection in bulk, and automatically organize uploads by filename or extracted image text.
---

# Tags and automatic organization

Viewing tags in your library uses `files.read`. Creating tags/rules and applying tags requires `tags.manage`; changing tags on existing files or applying rules to existing files also needs `files.update`. Automatic background filename/OCR rules remain saved configuration and keep running after a role grant is removed; edit or remove those rules explicitly to stop them. Ask an administrator to review your [roles](/admin/roles) if the relevant action is unavailable.

Tags let a file belong to several topics without duplicating or moving it. A screenshot might have **Website**, **Bug report**, and **Release 2** tags while staying in its project folder.

Tags, automatic matching rules, and tag names belong to your account. They are not listed on public file pages or shared folders, and they do not change file access or URLs. People with `audit.read` can see recorded tag names, IDs, and change metadata in the [instance audit log](/admin/audit); account organization is not hidden from that administrative history.

<Screenshot src="/screenshots/timeline/library-desktop.webp" alt="The continuous file library with tags shown beneath individual file previews" caption="Labels add context to your library without changing where a file lives." />

## Add a tag to a file

1. In **Files**, choose the file to open its [sheet](./moving-around#a-sheet-for-every-file-and-link), and choose **Add** (or **Edit**) beside **Tags**.
2. Tick the tags you want; each tick saves at once, and the list stays open for the next. Type in **Find or create a tag…** to narrow the list. A name you don't have yet offers **Create “…”**: choose it, or press <kbd>Enter</kbd>, and the tag is made and added to the file. With no tags yet, the list says **Name your first tag.** <kbd>Esc</kbd> first clears what you typed and keeps the list open; the next <kbd>Esc</kbd> closes it.

To tag several files at once, choose **Select** in **Files**, pick the files and choose **Edit tags** in the selection bar. That editor searches your tags, creates one from what you type, and waits for the files' current tags to load before showing them checked, unchecked or mixed.

Tag names can be up to 40 characters. Use short names that will make sense when you see them on a file card, such as **Invoices**, **Design**, or **Reference**. Flare trims the ends of a name and saves each run of spaces, tabs, or line breaks as one space. Names that differ only in letter case are the same tag: with **Work** saved, creating **work** reports that you already have a tag with that name. The search in the selection bar's **Edit tags** compares names the same way, spaces included: `Work ` with a trailing space, or `work  notes` with two spaces, lists the existing tag. Earlier versions showed nothing for the first and offered to create the second again.

<Screenshot src="/screenshots/timeline/library-tags.webp" alt="Edit tags showing Favorites unchecked after another client removed it from a selected file and the library was refreshed" caption="The editor reads current assignments before showing checked, unchecked, or mixed tags." />

The **Tags** chip on **Upload** and **Paste**, and on your Default, profiles and connections, works the same way: find a tag, or type a new name and choose **Create “…”** or press <kbd>Enter</kbd>. The new tag is listed and ticked at once; if the list then can't be loaded again, the chip still names it and the list offers **Retry loading tags**. To rename tags or give them rules, open the tag manager: **Manage tags** in the library's **Filter** panel, or type `tags` into [search](./moving-around#search-everything). Typing `new tag` or `add tag rule` opens it straight on **New tag**.

## Tag several files together

Choose **Select**, select individual files or **Select visible files**, and open **Edit tags** (on phones, **Actions → Edit tags**). The editor is titled **Tag 12 files** for several files, or **Edit tags** for one. Flare first refreshes the selected files’ details, including files outside the visible window. If that check fails, the editor stays closed; retry the action, or choose **Done** and select again if a file is no longer available.

<Screenshot src="/screenshots/timeline/library-refreshed-tags.webp" alt="Edit tags for the selected Alpine morning file showing Favorites unchecked after reloading its current tag membership" caption="After another client removes Favorites, opening Edit tags shows its current unchecked state, including when the selected card is outside the visible window." />

You can keep up to 100 files selected while scrolling through the library. **Select visible files** adds loaded cards currently on screen; it does not select all matching files. Changing a filter, folder, sort, or grouping clears the selection, so finish the current batch before changing the view.

Opening **Edit tags** reads the current assignments for every selected file, including files that have scrolled off screen. If another tab or client changed a tag after you selected a file, the editor reflects that change before enabling edits. A checked tag belongs to every selected file; clicking it removes the tag from the selection. An unchecked or partially checked tag is added to all selected files when clicked.

While assignments load, wait for the tag choices to appear. If loading fails, choose **Retry loading file tags**. If a selected file was deleted or is no longer available, close the editor, choose **Done**, refresh the library, and select the remaining files again. Closing the editor keeps the selection. If another client changes tags while you work, close and reopen **Edit tags** to see the latest changes.

This works well after a one-off upload batch. For a recurring source, let an upload profile or an automatic rule do the labeling.

## Find files by tag

Click a tag on a file, choose it under **Tag** in the library's [Filter panel](./library#filter), or type its name in the library's search field, press <kbd>↓</kbd> to choose it in the list, then <kbd>Enter</kbd>. The tag sits in the search field as a token; choose its **×** to clear only that tag. A [file card](./library#read-a-file-card) shows up to two tags, or one tag beside its folder name; choose **+N** to see the rest in the file's sheet when your role can edit tags. Search, dates, sorting, folders, and image browsing continue to work inside that tag selection. [Continuous scrolling and the date rail](./library#scroll-through-your-library) cover every matching file with that tag.

- Choose **Untagged** in the Filter panel to find files without tags.
- Choose the selected tag again in the panel, or its token's **×**, to clear the tag selection.
- Choose **Clear filters** at the end of the Filter panel to clear the other filters too; your words and your current folder remain.

Tags filter your own library. A bookmarked tagged view is not a public collection link. Use a [shared folder](./folders#share-a-folder) when you want to give another person a browsable collection.

## Rename and remove tags

Open **Filter** in the library's search field and choose **Manage tags** beside **Tag** to edit the tag list. Renaming updates the label wherever that tag is used. Choose **Delete tag…** to review the warning. **Cancel** returns to the editor with your changes intact. Leave the checkbox clear and choose **Delete tag** to keep your files. Deleting a tag removes the label from files, from your Default and upload profiles, and from connections that add it, while keeping all files intact. Its confirmation asks **Delete “…”?** (or **Delete “…” and its rule?** when the tag has an automatic rule) and notes that files with the tag aren't deleted; if your Default, another upload profile, or an active connection adds the tag (and your role can read them), it adds a **Used by …** line naming them.

To delete the files too, check **Also permanently delete** and choose **Delete tag and files**. The checkbox starts clear and appears when the tag has files and you have `files.delete`. This permanently deletes every file currently carrying that tag, even in another folder, under other tags or hidden by a filter. Other tags survive. Files you previously untagged stay in your library. If the count changes, refresh and review the tag again.

<Screenshot src="/evidence/delete-files/tagphone.webp" alt="Edit tag on a phone with Delete tag and files selected for 4,000 Favorites and a warning that their links will stop working." />

Deleting a tag also removes its matching rule. Disabling a rule without deleting the tag leaves existing assignments in place.

## Automatic tags

In the tag editor, enable **Add automatically**. Choose a source under **Match against**, then enter a literal phrase in **Text to match**. Each tag can match one source.

| Source             | When it runs                                                                                                                 | Example                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **File name**      | When a new upload is saved, using its original display name.                                                                 | Match `invoice` to tag `invoice-september.pdf`.                  |
| **Extracted text** | After text is read from an image: automatically when the instance reads text in images, or when you choose **Extract text**. | Match `Order number` to tag a screenshot containing that phrase. |

Matching ignores capitalization. Punctuation is literal: `invoice-2026` looks for that phrase, and `*.png` does not mean “all PNG files.” Rules do not use wildcards, regular expressions, or an external AI service.

Randomized URLs do not prevent filename rules from working. The rule checks the upload's original display name, not its randomized URL name.

<Screenshot src="/evidence/vault-tags/automatic-rule.jpg" alt="Receipts tag configured to automatically match filenames containing receipt" caption="Automatic rules match a literal phrase in a filename or extracted image text." />

::: details Try a filename rule
Create a tag called **Receipts**, turn on automatic matching, and choose **File name** with the phrase `receipt`. Upload `receipt-coffee.png` and `meeting-notes.txt`. The first receives the tag; the second does not. Uploading `RECEIPT-travel.pdf` matches too, because capitalization is ignored.
:::

::: details Try a rule based on image text
Create **Support request** with an **Extracted text** rule for `ticket number`. Upload a screenshot containing those words, then choose **Extract text** in its [sheet](./moving-around#a-sheet-for-every-file-and-link). After OCR completes, matching text adds the tag. This depends on the recognition result: blurry or stylized text may not be read accurately.
:::

### Apply a rule to older files

Saving a rule affects new uploads or newly extracted text. When you save a new rule, or change what one looks for, the tag manager asks **Apply rule to existing files?** with **Files you already have that match get “…” too.** Existing files keep their other tags, and tags you removed stay removed.

- **Apply to existing files** tags every file the rule matches now. **Rule applied** says how many, such as **12 files tagged.**
- **Not now** leaves older files as they are. You can apply the rule later with **Apply rule to existing files…** in the tag's editor.

The question appears only when your role can apply rules to existing files (`files.update` as well as `tags.manage`).

For extracted-text rules, this checks text already saved by OCR. It does not start OCR across every image in your library. Extract text from an older image first if it has no saved OCR result.

### Keep manual control

Removing an automatically assigned tag from a file is remembered. Background work and **Apply rule to existing files…** will not put it back on that file. Add the tag manually if you change your mind.

Changing or turning off a rule does not remove tags already assigned. If you want to reorganize old files, adjust their labels explicitly.

If automatic tagging temporarily fails after OCR, Flare keeps the extracted text and retries the pending tag work in the background about a minute later, including after a restart. Opening the saved extracted text also retries pending tags without repeating OCR.

## Apply tags with an upload profile

Choose tags in your [Default](./upload-profiles#account-upload-defaults), an [upload profile](./upload-profiles) or a connection to label every new upload made with it. This applies to browser uploads, pastes, chunked uploads, and [screenshot tools](./screenshot-tools). Each can select up to 20 tags.

This is useful when a source identifies the topic more reliably than a filename: for example, a screenshot tool connected with **Support** under its **Tags** always assigns it.

A profile exported with **Export to file** names its tags by their account-specific IDs. Importing it into another account leaves those tags out and says so; choose that account's own tags before saving.

## When a tag does not appear

Check the rule's source and phrase, then the timing. Filename rules apply to new uploads; older files need **Apply rule to existing files…**. Extracted-text rules require completed OCR, which reads JPEG, PNG, WebP, AVIF, GIF and TIFF images, not PDFs or SVG images. Also check whether you previously removed that tag from the file: Flare honors that manual choice.
