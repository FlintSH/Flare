---
title: Your file library
description: Scroll through every file, jump through your upload history, combine filters, and manage your library.
---

# Your file library

Browsing your library requires `files.read`. File edits, sharing changes, and deletion use the separate `files.update`, `files.share`, and `files.delete` permissions. Bulk actions follow the same checks; missing actions may reflect your [roles](/admin/roles).

**Files** is your home for uploaded files and pastes. Each card brings together a preview, filename, size, activity, and file actions. The library opens with all your files, newest first; organizing into folders or tags is optional. The folder directory starts collapsed until you choose to keep it open on this device so your files stay close to search. Choose **Folders** and its count to browse it; **All files** and **Unfiled** stay available without expanding it. On phones, expand the directory to find **New folder** when folders already exist; the labeled **New folder** button stays beside navigation when the directory is empty. Inside a folder, the directory is named **Subfolders** and its path stays visible. Long folder directories scroll within their own region.

Upgrading from 2.0? Check the [2.1 compatibility notes](/hosting/maintenance#upgrading-from-2-0-to-2-1) for plain copied links and URL-ID changes before updating saved links or custom clients. The dependency refresh keeps the filtering and viewer controls described here.

<Screenshot src="/screenshots/timeline/library-desktop.webp" alt="The Files page: one header row with the Your files title, a search field with a Filter button at its end, the Newest first sort menu, Select, a count of 39 files and refresh, then All files, Unfiled and Folders, above a grid of file cards with a slim date rail at the right edge" caption="One continuous library includes every matching file. Its search field holds the filters too." />

## Read a file card

Every card has the same layout and height, whether or not a file has tags or a folder. A video card shows a frame from the video, taken about a second in, with a play button over it; earlier builds showed a video icon. A file without a preview shows an icon for its kind: video, audio, text or PDF, code, table for CSV and spreadsheets, archive, or a plain file. The icon follows the same rules as the [share page viewer](./sharing#what-recipients-can-preview), so a CSV file or archive saved under a generic type is recognized by its name, and **Users → More actions → View content** shows the same icons. Earlier builds chose the icon from the stored type alone and matched parts of it, so code types such as JSON, XML, Markdown, and shell scripts showed a text or plain file icon, while Java archives showed a code icon. Badges on the preview show whether the file is **Public** or **Private**, or **Protected** by a password, and how long ago you uploaded it. Below the preview, filenames keep the spaces between words. Long names shorten in the middle so you can tell revisions apart and read the extension. Point at the name or open the file to read its full name. Older browsers may split a combined emoji at the shortened edge. The size appears beside the name or below it on phones. The next line shows the folder and tags. On wider screens, view and download counts appear on the right. Counts of 1,000 or more are abbreviated, such as 1.4K or 13K; point at a count to see the exact number.

A card shows up to two labels: two tags, or the folder and one tag. **+N** counts the file's other tags; when your role can edit tags (`files.update` and `tags.manage`), choose it to open the file's sheet, whose **Tags** row lists every tag with **Edit**. Earlier versions opened a separate tags dialog. Labels are shortened when they don't fit; point at a label to see its full name. Choose a tag to [show every file with that tag](./tags#find-files-by-tag), or choose the folder to open it. Cards inside a folder leave out the name of the folder you are viewing.

## Rename a file

Open the file in **Files**, choose **Rename** beside its name, type the new name and choose **Save** or press <kbd>Enter</kbd>. **Cancel** or <kbd>Esc</kbd> discards your edit. You need `files.update` on your own account. Existing uploads work without a migration.

Flare keeps the extension beside the field. For example, to rename `backup.tar.gz` to `photos.tar.gz`, enter just `photos`. Keeping `.tar.gz` together lets you keep browsing the files inside. Use up to 255 characters including the extension. If saving fails, remove slashes, control characters or a final period and try again. Your edit stays in the field so you can correct it.

The new name appears in search, on the share page and in new downloads. **Existing links still work and may show the old name.** Renaming leaves the stored bytes, access, password, folder and tags alone. Filename rules don't run again automatically.

<Screenshot src="/screenshots/continuity/rename.webp" alt="The file sheet with Design review in the name field, .txt beside it, and Cancel and Save below" caption="Rename Meeting notes.txt without changing the link." />

## Scroll through your library

Scroll normally with your mouse, trackpad, or touch screen. More files load as you reach them, without a **Next page** button. You can browse every matching file without changing pages.

Flare keeps cards and nearby file data in a limited window around your position. Returning to an earlier part of a large library may briefly show loading placeholders while those files load again. The file count describes the whole filtered result, not just the cards currently on screen. Your browser's Find command only searches rendered content; use the search field at the top of the library, or <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd>, to find files anywhere in your account.

With **Newest first** or **Oldest first**, a slim date rail on the right helps you stay oriented. Its date label appears while you scroll, hover, or focus it, then recedes when you finish. On wide screens the rail stays faintly visible in the page margin. On phones, tablets and windows narrower than 1360 pixels, open the Sort menu and choose **Browse by date…**, its first item, to open a date dialog. It's there while the order is by date and the library runs to more than three rows. Drag the horizontal slider or use its arrow keys to jump, then close the dialog to browse those files. The dialog stays in place while the library moves to your date. The control stays out of the cards, leaving the gallery and search panel aligned with the navbar. Click or drag along the rail to jump through the matching upload history. Flare loads files near your destination without first downloading every file you passed.

For very large libraries, the browser's own scrollbar follows the section you are browsing and extends as you continue. The date rail always covers the full matching history, so use it to jump straight to a distant date.

To use the rail from a keyboard, Tab to **Browse files by date**. Up/Down arrows move one row, Page Up/Page Down move farther, and Home/End go to the beginning or end. These follow the displayed order: with **Oldest first**, the beginning contains your oldest files. Normal page scrolling remains available on small screens.

<Screenshot src="/screenshots/timeline/library-date-jump.webp" alt="A historical section of the library with the right-hand date rail showing the upload period at the current scroll position" caption="Jump into your upload history while keeping the active search, folder, and filters." />

The date rail follows the files matching your current filters. Size, view-count, and download-count sorts keep continuous scrolling but do not show a chronological rail. The rail is hidden for short lists.

Resizing the window or rotating your device keeps the file you were browsing in view, including deep in a large library. Its position within a row can change as the number or width of columns changes; your search, folder, filters, and date grouping stay selected.

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/image-gallery/after-390.png" alt="The library on a phone: Your files with select, a count of 39 files and refresh, then the search field with a filter icon and the sort button on one row, the folder choices, and two columns of file cards" caption="The same library supports ordinary touch scrolling and date navigation on mobile." />
</div>

Watch the [recorded library walkthrough](/demos#browse-a-large-library) for a real scroll and date jump using demonstration files.

## Change accounts or sign in again

The library belongs to the currently authenticated account and browser session. It waits until Flare knows which account is signed in before showing files. When an open tab detects sign-out, it removes the library and asks you to sign in.

Signing in as another account, or starting a new session for the same account, loads fresh files and counts. It also clears selected files, open file dialogs, the image viewer, and the previous browsing position. This applies when the change is detected after signing in through another tab; you do not need to close the old library first.

Filters in the page address remain bookmark settings. If an old folder or tag filter leaves the new account's view empty, choose **All files**, then take the filter's token out of the search field. Start any unfinished file action again after checking the new selection. Changing accounts cannot undo an operation the server already accepted.

<Screenshot src="/screenshots/timeline/library-account-switch.webp" alt="The original library tab after signing in as Alex in another tab, showing Alex's 39 demonstration files with no previous selection or archive dialog" caption="After an account switch, the original tab shows only the new account's files. This is the demonstration account's library with no selection or dialog open, not a recording of the switch. Filenames and images are disposable demonstration data." />

The gallery uses two compact columns on phones and adds columns as the available content width grows, up to four. Cards and the library's header share the navbar’s content width. Date navigation moves into the Sort menu on narrower screens, without reserving space beside the cards. Phone cards keep the filename, size, visibility, and any tags in view. View/download counters stay on wider cards; the upload-age badge appears on wider screens. Tap a card to open its sheet; tap the picture there to see it at full size. Existing files and saved filters need no migration.

## Search and narrow the results

Everything that narrows the library is in the search field at its top: the words you type, and each filter as a token inside the field. On wide screens the field sits on the title's row, between **Your files** and **Select**; on narrower ones it has the row under the title. Earlier builds had a row of separate filter menus (a **Sort & filters** button on phones) with the applied filters as chips below it, and searched from the dashboard bar.

<Screenshot src="/screenshots/library-search/filter-panel.webp" alt="The search field holding Images and Public tokens, with the Filter panel open under it: Type with Images chosen and JPEG and PNG listed beneath it, Access with Public chosen, Tag with four tags and Untagged, Uploaded with four presets and Choose dates, and Clear filters at the bottom" caption="Filters sit in the search field as tokens. One panel holds every filter." />

### Search

Type in **Search files** to narrow the library as you type. You don’t need to press Enter. Searches find matches in filenames and extracted OCR text. Matching ignores capitalization. Search does not read the contents of every text file, PDF, or document: searchable content comes from image text that Flare has extracted.

When your administrator has turned on [visual search](../admin/#visual-search), searches also find images and videos by what they show. Describe the picture in a few English words, such as `lighthouse`, `coffee cup` or `city at night`, and the library includes the closest matches, even ones named `IMG_4102.jpg` with no text in them. A video matches when any part of it does. These matches are by resemblance, so the library shows only close ones, and a search for a file name or code, such as `IMG_4102`, matches names only. Files appear once Flare has indexed them, usually within 15 seconds of uploading; older files need an administrator to choose **Index existing files**.

Inside a folder the field says **Search in** and the folder's name, and searches that folder. A screen reader announces the field by the same name (**Search unfiled files** in Unfiled), so what it searches is said as well as shown. When the folder or a filter keeps a match out of view, the list under the field offers **Search all files**, with what that changes under it; it also lists other folders your words name. See [The field in Files searches the library](./moving-around#the-field-in-files-searches-the-library). To search pages, settings and short links as well, press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd>) for [search over the page](./moving-around#search-everything).

### Filter

Choose **Filter** at the end of the field (its icon alone on a phone). The panel stays open while you choose, and each choice appears in the field as a token:

| Section      | Choices and behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Type**     | The kinds of file your library has: **Images**, **Videos**, **Audio**, **Documents** and **Other files**. Choosing a kind selects all its types and shows as one token. A chosen kind lists its types on a line under the kinds, tinted while they are all in the results. Choose one to narrow the kind to that type, such as PNG without JPEG, and others to add them: the kind then has a dashed outline, the chosen types an outline of their own, and each is a token. Choosing every type is the whole kind again. Before your first upload there are no types, and the panel has no **Type** section. Types go by a readable name where Flare has one, such as **Plain text**, **Python** or **Word document**. Documents include PDF, text, code, and CSV types, such as `application/json`, and office documents; archives are other files. |
| **Access**   | **Public**, **Private** and **Password protected**. Several choices are alternatives: public plus password-protected includes files matching either.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Tag**      | One tag, or **Untagged**. The first ten tags are listed, with **Show all** for the rest. **Manage tags** opens the tag manager (`tags.manage`); before you have tags it reads **Create a tag**, and without tags or that permission the section is left out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **Uploaded** | **Today**, **Past 7 days**, **Past 30 days** or **This year**, counted in your browser's time zone, or **Choose dates** for a range on a calendar. The button then shows the dates you picked, as the token does: `Nov 3 – 20`, with the year only when it isn't this one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

You can type a filter instead of opening the panel. Type a filter's name, such as `png`, `images`, `public`, `private`, a tag's name, `untagged` or `today`, the start of one (`pub`), or another word for one (`photos`, `locked`, `week`, `month`, `year`): the list under the field offers the filter, and <kbd>↓</kbd> then <kbd>Enter</kbd> makes it a token. Until you choose it, your words are a search like any other, so `png` finds files with "png" in their name. A filter word inside a longer search stays part of the search.

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/library-search/filter-panel-phone.webp" alt="The Filter panel on a phone: the field shows Search and a Filter button counting 2, and the panel under it has Images with a dashed outline and PNG chosen beneath it, Public chosen, the tags, and Clear filters at the bottom" caption="On a phone the field and Sort share one row. Several filters show as a count on the Filter button, and the panel opens under the field." />
</div>

On a phone, one filter shows in the field as its token until you type. With words in the field, more than one filter, or a token too long to show whole (a date range that crosses a new year, a long tag name), the tokens give up their room and the Filter button shows how many filters are on. Tap it to open the panel, where the chosen filters are marked. On a short screen the panel scrolls, and its lower edge fades while there is more below.

To take filters out:

- A token's **×** removes that filter. <kbd>Backspace</kbd> in an empty field removes the last one that is showing.
- **Clear filters**, at the end of the panel, removes every filter and keeps your words.

The **×** at the end of the field is there once you've typed words. It clears the words and leaves the filters.

All of these keep the folder you are browsing and the order. A date token names the dates in your browser’s time zone. To leave the folder too, choose **All files** in the folder browser.

When nothing matches, the empty library says what found nothing and has one button, the change that brings files back: **Clear filters** when filters are on (**Clear filter** for one; your words and the folder stay), **Search all files** when you searched inside a folder, or **Clear search**. Flare counts your words before it chooses, so the button doesn't lead to a second empty result: in a folder with filters on it is **Search all files** when the folder has no match even without the filters, and when your words match nothing in your whole library it is **Clear search**. While the list under the field is open, its rows are the ways out (**Search all files**, or the filter your words name), and the empty library's button waits until the list closes. When your words are a filter's whole name, such as `today`, and no file is called that, the button makes them the filter instead: **Filter by Today**. That is offered only where the filter has files to show; otherwise the button is one of the others. A tag that no file has yet says so and, if you can tag files, how to give it some. Inside a folder, a tag with files elsewhere is a filter that found nothing there.

### Combine them

The folder browser below the field chooses **All files**, **Unfiled**, or the direct contents of a folder; opening a folder does not merge its subfolders' contents into the results. Folder, words and filters combine. For example, a folder, the **Images** type, and a search phrase narrow results to matching images in that folder. Within **Type** and within **Access**, several choices include files matching any of them.

### Sort

The button after the field shows the order, such as **Newest first** (an arrows icon on a phone). Its menu sorts by newest/oldest, largest/smallest, most/least viewed, or most/least downloaded, [groups files by upload date](#browse-by-date), and on narrower screens opens **Browse by date…**.

The page address includes your search and filters. Bookmark it to return to the same view. A filter, folder or order you choose adds a step to your browser history, so Back and Forward restore the controls along with the results; words you type replace the current step instead, and a date range picked on the calendar is one step. Scrolling does not add a browser-history entry or save an exact position in the URL. The URL is a view of your signed-in library, not a public share link.

If you follow a file's link from the library, browser Back returns to the same file row. A row that was partly offscreen near the library's end can return fully into view below the navigation. This saved position belongs to the current browser-history entry; a copied URL or bookmark keeps the filters without carrying your scroll position.

Existing bookmarks with `page` and `limit` still open near the corresponding file in the continuous list. Additions, deletions, or different filters can change which file occupies that position. After an upgrade, your files, folders, tags, and saved filters need no conversion.

## Browse by date

Open the Sort menu and, under **Group by upload date**, choose **Week**, **Month**, or **Year**; **None** turns it off. From a keyboard, the Left/Right arrow keys move along that row, as Up/Down do. Grouping works with **Newest first** and **Oldest first**. Choosing a size or activity sort turns date grouping off; enabling grouping from those sorts returns to newest first. Earlier builds had these choices under **Upload date → Group files**.

To see only files from a period, use **Uploaded** in the [Filter panel](#filter). On a short screen the panel scrolls to **Choose dates** and its calendar, with **Clear filters** after them.

Grouping adds headings to the continuous list and adjusts the date rail to the same period. Upload dates use your browser's time zone; weeks begin on Monday. Without grouping, the rail shows the upload month. Grouping changes presentation without moving files or changing their upload dates.

## Inspect images

While an image or video loads, the preview area stays blank. The filename below it is available right away, so you can open or select the file without waiting. If the preview fails, a file type icon takes its place.

<Screenshot src="/screenshots/thumbnails/library-loading.webp" alt="The first row shows four filenames. Pacific coast has loaded its preview while the other three preview areas are blank." caption="Simulated slow connection in the demo library. Each preview appears as it loads." />

Image and video cards show previews for public files and for your private or password-protected ones. Protected previews use your browser session. Flare sends each preview as a small copy sized for the card, so a screen of photos downloads a few kilobytes for each card instead of every original. GIFs keep their animation and SVG images are shown as they are; both load whole, as does an image over 32 MiB. If the server's resize process stops while it is making copies, those cards get their originals that time, and later requests make the small copies. Earlier versions could resize only public images, so each private or password-protected card downloaded its whole original. Only visible and nearby cards load as you scroll.

A video card shows a frame from the video as a small WebP picture, so a library of long recordings costs no more to show than one of photos. Flare makes the frame on the server with ffmpeg right after the video is uploaded and keeps it with the file, so it is ready when the card asks for it. A video uploaded before this version gets its frame the first time it is shown. Flare makes a limited number of frames at a time, so when a library of many such videos first opens, a card it couldn't fit in shows its icon until you reload the page. The official Docker image can decode H.264, HEVC, VP9, AV1, and every older codec ffmpeg itself supports. If the server has no ffmpeg or can't decode the video, the card keeps its video icon; see [Video thumbnails are missing](/hosting/troubleshooting#video-thumbnails-are-missing). After installing `ffmpeg`, an administrator can clear failed thumbnail markers immediately in [Settings → Maintenance](/admin/maintenance#database-and-cache-hygiene) instead of waiting for the 24-hour retry window.

<Screenshot src="/screenshots/video-thumbnails/library-videos.webp" alt="Library cards for five MP4 and WebM videos, one of them password-protected, each showing a frame from the video with a round play button in the middle, beside an image card and a file named broken.mp4 that could not be decoded, which keeps its video icon" caption="Disposable demonstration videos in the rendered library. The last card is a file that isn't really a video, so it keeps its icon." />

<Screenshot src="/screenshots/thumbnails/library-previews.webp" alt="Library cards with image previews: screenshots, a private logo image, public canyon and Wallpapers photos and a video frame with a play button, beside a TypeScript file, a password-protected PDF and a private text file with a file-type tile instead of a preview" caption="Image files show a preview under their name, and other files a file-type tile, each with its Public or Private badge. These are disposable demonstration uploads." />

Choose an image card to open its [sheet](./moving-around#a-sheet-for-every-file-and-link), then choose the picture to browse it in the full-screen viewer. The image sequence respects the active folder, search, tags, sorting, and other filters, including images beyond the cards currently loaded in the library. Other file types are skipped in that image sequence. The viewer's header shows the image's name and upload date; once you move to another image, it also shows that image's place in the sequence, such as **12 of 40**. On narrow screens, long names and labels are shortened with an ellipsis so they stay clear of the header controls.

| Action                 | How                                        |
| ---------------------- | ------------------------------------------ |
| Previous or next image | Arrow controls, Left/Right keys, or swipe. |
| Zoom                   | Plus/Minus controls or `+` / `-`.          |
| Pan a zoomed image     | Drag, or use Shift with an arrow key.      |
| See the whole image    | Choose **Fit**, or press `0`.              |
| Close                  | Choose the close button or press Escape.   |
| Download               | Use the download control when available.   |

The top-right copy control copies the current image’s address in the format you last chose beside **Copy** on **Upload** or in a file's sheet: its share page (**Copy link**), the image itself (**Copy direct link**), or a Markdown image (**Copy Markdown**). Like the copy item on file cards, it appears only for roles with `files.share`; earlier builds showed it in the viewer to every role. **Open share page** takes you to that page in the same tab for every role; browser Back returns to the library. These actions do not change visibility or remove password protection. If copying fails (for example, clipboard access is blocked), open the share page and copy the address from your browser.

If an image disappears from the filtered results while you browse, Flare may ask you to choose another image. If the next image fails to load, the message gives Flare's reason when there is one. Otherwise check your connection and retry.

<Screenshot src="/screenshots/timeline/library-image-viewer.webp" alt="Full-screen image viewer opened from the continuous library, with copy-link, share-page, download, navigation, and zoom controls" caption="Open any loaded image and continue through the filtered collection beyond the visible cards." />

## Work with a file

Choose a card, its name, or its expiry badge to open the file's [sheet](./moving-around#a-sheet-for-every-file-and-link): its preview, its link with **Copy**, and every setting where you can change it (who can open it, password, expiry, folder, tags), with **Share page**, **Download** and **Delete**, plus **Extract text** on an image and **Browse archive** for an archive. Choosing a card with <kbd>Ctrl</kbd>, <kbd>⌘</kbd> or <kbd>Shift</kbd> held opens its share page instead.

The card's **⋯** menu keeps the quick things:

- **Browse archive:** browse supported archives of any size, preview images, video, audio, and text inside them, download an entry, or extract into a new folder. See [archives](./archives). Flare offers it for ZIP, TAR, TAR.GZ, GZIP, RAR, and 7z files, recognized by their type or name. An image, video, audio, or PDF file named like an archive, such as `photo.zip`, opens as that file; earlier builds offered **Browse archive** for it.
- **Copy link**, **Copy direct link** or **Copy Markdown:** copy its address in the format you last chose beside **Copy** on **Upload** or in a file's sheet; the item is named for that format. The link starts with the address you opened Flare at and uses your account's URL ID, not your [vanity URL](./account#choose-a-vanity-url). Links shown after an upload start with the instance's public URL instead, and use your vanity URL when you have one.
- **Download file:** save a copy to your device.
- **Delete file:** permanently remove the file after confirmation.

Earlier versions put every action in this menu and in a row of buttons over the preview on hover; those settings now live in the sheet.

The sheet shows **Access**, **Folder**, **Tags** and **Activity** to everyone who can see the file and lets you change each only with the permission it needs; **Password** and **Expires** appear only to roles that can change them. **Access** and **Password** require `files.share`; **Expires** requires `files.update`. Neither grant implies the other: a person allowed to share can manage passwords without file-edit permission, and a person allowed to edit can change expiration without sharing permission. Scheduling **Then delete** still additionally requires `files.delete`, and **Then make private** requires `files.share`; the sheet starts on the one your role can use. **Move** needs `files.update` and `folders.manage`, and tags need `files.update` and `tags.manage`. A file outside any folder shows **Unfiled** in the **Folder** row, and **Move** lists **Unfiled**, your folders and **New folder**. With no tags, the **Tags** row shows **None** with **Add**; once the file has tags, they're listed with **Edit**.

If a visibility, password, expiration, or delete action fails, its message gives Flare's reason when there is one, for example **File not found** for a file deleted in another tab, or **Permission denied** after your role changed. Without a reason, for example when the connection drops, it says **Try again.** Earlier versions said **Please try again.** for every failure. After any of these actions succeeds, the library reloads to show the changed file.

When you confirm **Delete file**, the file's size stops counting toward your storage use in **Profile → Your data** at once. Flare removes the stored copy in the same step. If the storage service fails at that moment, the file is still deleted from your library and you see **File deleted**; Flare records the failure for your administrator, who may need to remove the leftover copy.

## Work with several files

Choose **Select**, then tap anywhere on a preview to select or deselect that file. With the keyboard, focus its checkbox and press <kbd>Space</kbd>. The filename still opens the file’s sheet. **Select visible files** selects loaded cards currently on screen, up to the selection limit; it does not select your whole library or files loaded just beyond the screen. Scroll to add files from another part of the library. Your selection stays selected as cards leave the screen, and the selection bar remains available while you scroll.

On phones, **Select visible** is the same checkbox. Open **Actions** to see the available commands. Tap **Actions** again to make room for more cards without losing your selection. **Delete** opens a confirmation dialog. Choose **Keep files** to cancel.

<Screenshot src="/screenshots/timeline/files-compact.webp" alt="Phone selection bar with Select visible, the selection count, Done and Actions above file cards showing the revision numbers and .txt endings" caption="Tap a preview to select it. Open Actions when you’re ready." />

The selection bar shows how many files you’ve selected and the **100-file limit**. Choose **Create archive**, **Move**, **Edit tags**, **Access and expiration**, or **Delete** where your permissions allow. Deselect individual files to make room, or finish the current batch before starting another.

The selection bar counts your selection against that limit, for example **2 selected · up to 100**. **Select visible files** shows a dash when only some of the files on screen are selected; choose it to add the others. When it is checked, choosing it again removes the files on screen from your selection and keeps the rest.

The image viewer, the archive browser, the date filter's calendar, and the tag, move, expiration, archive and delete dialogs are downloaded the first time you use one, usually while the pointer or keyboard focus is already on its button, instead of with the library. A dialog still on its way doesn't open once you have chosen another action, changed the selected files or the filters, or pressed **Done**. If the download fails, a notification says **Couldn’t open that**. Choose the action again, or choose **Reload** in the notification if Flare was updated after you opened the tab.

Before **Create archive**, **Move**, **Edit tags**, **Access and expiration**, or **Delete** opens, Flare fetches current details for every selected file, including cards outside the visible window. If that check fails, retry the action. If a selected file is no longer available, choose **Done** and select the remaining files again.

Changing the search, filters, folder, sort, or grouping clears the selection. **Done** leaves selection mode and clears it too.

Closing a bulk dialog keeps the selection, whether you finished or cancelled: **Access and expiration**, **Create archive**, **Move**, **Edit tags**, and **Keep files** in **Delete** all leave the same files selected, and focus returns to the button in the selection bar that opened the dialog. If you narrow the window while a dialog is open and its button folds away, focus returns to **Actions**. Only **Done** clears it, apart from deleting: deleted files, and files the server no longer has, leave the selection. When a delete empties it, focus moves to **Select visible files**, or to **Done** when no files are left in view.

**Select** is available when your role allows at least one bulk action, and the selection bar shows only those: **Create archive** needs `files.read` and `files.upload`, **Move** needs `files.update` and `folders.manage`, **Edit tags** needs `files.update` and `tags.manage`, **Access and expiration** needs `files.share` or `files.update`, and **Delete** needs `files.delete`.

**Edit tags** reloads current tag assignments for the whole selection before enabling edits, including selected files outside the visible window. See [bulk tagging](./tags#tag-several-files-together) for checkbox meanings and loading recovery.

<Screenshot src="/screenshots/timeline/library-selection.webp" alt="Library selection mode scrolled down: the selection bar stays under the navigation with Select visible files, 8 selected up to 100, Create archive, Move, Edit tags, Delete and Done, above selected file cards with checked boxes" caption="Keep a selection while scrolling; bulk actions apply to the selected files, up to 100 at a time." />

With `files.read` and `files.upload`, **Create archive** packages up to 100 selected owned files into a new ZIP or TAR.GZ. It defaults to private/no expiration; explicitly choosing an upload profile applies that profile’s settings. Saving into a folder also requires `folders.manage`. The originals remain unchanged; [archive limits and defaults](./archives#create-an-archive-from-selected-files) apply separately from ordinary uploads.

### Change access and expiration for several files

1. Select the files, then choose **Access and expiration** in the selection bar (**Access** on a phone-sized screen).
2. A sheet titled with the count, such as **12 files**, opens with the first three names and how many more. It has the same **Access** and **Expires** rows as a single file's sheet.
3. Choose **Public** or **Private** under **Access**. When the files differ, neither is selected and the row says how many are which, such as **3 public, 9 private**.
4. Or choose **Change** beside **Expires** and pick a time and what happens then, as for one file. The row says **Never** when none expire, **4 of 12 expire** when some do, or **At different times**.

Each choice applies at once, file by file, and the row counts through them, as in **Saving 3 of 12…**. **12 files now private**, **Expiration set for 12 files** or **12 files no longer expire** confirms it. If some files couldn't be changed, the others still are, and the sheet names the ones that failed and why, for example **Changed 10 of 12. 2 files couldn’t be changed (…): Check your connection.** when no answer arrived for them, or **Try again.** if Flare gives no reason; files that were deleted meanwhile leave the selection. Closing the sheet keeps the selection, and <kbd>Esc</kbd> while the **Expires** choices are open closes only the choices. The sheet works on up to 100 files, the selection limit. **Access** needs `files.share`, and **Expires** needs `files.update` plus the permission for what happens then (`files.delete` or `files.share`).

### Delete several files

Select the files, then choose **Delete** in the selection bar. The confirmation lists every selected file, including ones whose cards have scrolled away, and says how many will go: **Delete 3 files?** Choose **Delete 3 files** to remove them permanently, or **Keep files** to close without changes. There is no trash; deleted files and their links can't be recovered.

While Flare works, the button counts through the files, for example **Deleting 2 of 3…**, and the dialog stays open until it finishes. Signing out or switching accounts in another tab stops the run: files already deleted stay deleted, and files it hadn’t started on are kept. Each file is deleted the same way as **Delete file** on a single card, so storage use drops for each one and a storage-service failure is handled as described above. When every file is gone you see **3 files deleted** and the selection clears.

If some files can't be deleted, the rest still are. The dialog stays open with the files that are left, says how many were deleted and why the others failed (for example **Deleted 2 of 3. Couldn’t delete this file: Try again.**), and keeps only those files selected. Choose **Try again** to retry them, or **Keep file** to leave them. Earlier versions could only delete files one at a time from each card's menu or sheet.

## Read text in images with OCR

Open the image's sheet and choose **Extract text** on the picture's corner. Flare processes the image on the server and opens the extracted text; use the dialog's copy action to reuse it. Until Flare answers, the button shows **Extracting text…**; on a share page, **Extract text** reads **Reading image…**. The dialog then opens with the text or one of the messages below. Earlier versions opened the share page's dialog straight away with a spinner. If your browser blocks the clipboard, **Copy text** shows **Couldn’t copy the text**; select the text in the dialog and copy it instead. OCR can make screenshots searchable and can trigger [automatic tag rules](./tags#automatic-tags).

The first reading on a server waits while Flare downloads its 31 MB text model, so it can take a little longer. Files whose contents aren't a JPEG, PNG, WebP, AVIF, GIF or TIFF image, whatever their name, can't be read. That includes BMP and SVG images.

If the administrator enables automatic OCR, images can be processed after upload without a manual request. Upload completion does not mean OCR has completed. Manual extraction remains useful when automatic processing is disabled.

Flare reads one image at a time, and requests and automatic processing share that turn. Asking about an image that is already being read waits for the same result instead of starting again, and doesn't count toward your reading limit. Saved text opens immediately. The same applies when visitors choose **Extract text** on a share page. If the dialog shows one of these messages, the text isn't lost:

| Message                                   | What to do                                                                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flare is still reading this image         | Reading continues on the server after a one-minute wait. Choose **Check again** shortly to see the text.                                                            |
| Flare is getting ready to read images     | The text model is still downloading, or its download failed. Choose **Try again** in a minute. This doesn't count toward your reading limit.                        |
| Flare is busy reading other images        | Ten new images are already waiting to be read, or 30 requests are already waiting for results. Choose **Try again** in a minute.                                    |
| You’ve asked Flare to read several images | Each account, or each address for visitors who aren't signed in, can start 20 readings per 10 minutes. Saved text doesn't count. The message says how long to wait. |
| Flare couldn’t read text from this image  | The last attempt failed. Flare waits 5 minutes before reading that image again; the message says when. Try a clearer, larger PNG or JPEG if it keeps failing.       |
| Couldn’t extract text. Try again.         | The request didn't reach Flare, for example because the connection dropped. Choose **Try again**.                                                                   |

<Screenshot src="/screenshots/workspace/files-ocr.png" alt="The sheet for harbor-dusk.jpg open beside the library, with an Extract text button on the corner of its preview, the file link with Copy, and Access, Password, Expires, Folder, Tags and Activity rows" caption="Choose Extract text on an image's corner in its sheet. Once the text is read, it can be copied and searched." />

Administrators with `audit.read` can inspect OCR start, completion, and failure events alongside the file’s other activity in [Audit log](/admin/audit). Those audit details do not include extracted text. Ask for an investigation when processing repeatedly fails; do not assume a successful upload also completed OCR.

OCR supports images, not a general PDF or office-document indexing workflow. Results depend on legibility, resolution, and the recognition language. Review extracted text before using it as an exact transcription. Text in a tilted photo is read row by row, top to bottom. Flare reads English and other Latin-alphabet languages, Chinese and Japanese; it does not read Cyrillic, Korean, Arabic or Thai, or text in SVG images.

## Understand activity and refresh

Cards show view and download counts, and those counts can drive sorting. Share-page visits and successful `/raw` GET requests contribute to the view total, including media range requests. The count can include bots and multiple requests from one person; see [view counts](./sharing#view-counts) for the counting rules and upgrade behavior.

Use **Refresh files** to fetch the latest results. Uploads completed through the dashboard drop overlay also refresh an open library. The cards stay on screen while it checks: when nothing moved, each card updates in place from the latest listing (so a file that replaced another in the same spot shows), and when files were added or removed the cards you're looking at load first and the view changes in one step, without loading placeholders. Leaving **Files** and coming back within five minutes works the same way (see [moving between pages](./moving-around#moving-between-pages)). Files can move within a sorted list when uploads, deletions, or activity change its order.

If a section fails to load, choose **Retry** after checking your connection. If it still fails after files were changed in another tab or client, choose **Refresh files** to rebuild the current view. Flare keeps the active search and filters. Loading placeholders and a failed request do not mean that files have been deleted.

::: details A file seems to have disappeared
Choose **All files**, then **Filter** and **Clear filters**. A move, tag edit, or visibility change can remove a file from a filtered view; your unfiltered library still includes your private files. If it uploaded under a different account or was permanently deleted, including by an expiration, it will not appear in this account's library. A failed results request shows a retry state; it does not mean your files were deleted.
:::

::: details A file downloads but has no preview
Storage and browser preview support are separate. Flare previews common images, media, PDFs, text, code, and CSV. Unsupported formats remain downloadable. Browser codec support can also prevent playback even when the upload succeeded.

For a supported image showing a generic icon, reload the page to retry its preview. If it still fails, check the thumbnail request as described in [thumbnail troubleshooting](/hosting/troubleshooting#image-thumbnails-fail).
:::

File cards use a shorter 4:3 preview, so more of a mixed collection fits on screen. Files without an image preview show their type or extension under the icon. Opening a file, image preview, archive browsing, selection, and the date rail continue to work with the same controls.
