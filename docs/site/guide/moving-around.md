---
title: Search, sheets and paste anywhere
description: Search everything with Ctrl K, manage any file or link from its sheet, and hand Flare a file, link or text on any page.
---

# Search, sheets and paste anywhere

Flare works the same way wherever you are in the dashboard. One search finds anything: files, links, folders, pages and settings. Every file and short link has one sheet that shows it and holds everything you can change about it. And whatever you paste on a page, Flare offers the one thing to do with it.

<Screenshot src="/screenshots/continuity/find-files.webp" alt="Search open over the Upload page with canyon typed: four image files with thumbnails, age, size and visibility, the first one chosen, then the Canyon trip folder and a short link with its destination" caption="Search opens over the page you're on. Files come first, with what tells them apart." />

## Search everything

Press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> on a Mac) on any dashboard page and search opens over it. **Search** in the account menu does the same without a keyboard, as does **Search** at the top of the navigation menu on a phone, where search fills the screen. Closing it puts you back where you were, on the button or field you came from.

1. Type what you're after: a file's name or words in a screenshot, a short link's ending or destination, a folder, or a setting by the words you'd use for it, such as `sharex`, `vanity`, `2fa`, `token`, `webhook`, `quota` or `invite`.
2. Move with the arrow keys and press <kbd>Enter</kbd>. A file or a short link opens its [sheet](#a-sheet-for-every-file-and-link), a folder opens in **Files**, and a page or setting opens at that card.
3. To copy a file's or link's address instead, press <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (<kbd>⌘</kbd>+<kbd>Enter</kbd>).

<kbd>Esc</kbd> undoes what you typed; press it again, or click outside, and search closes. After you open a result, the next time you open search (within five minutes) it starts from that search, with the result you opened chosen and the words selected, so the next match is a key away and typing starts afresh.

With nothing typed, search lists your newest files. Pages, settings and actions appear as you type: **Upload files**, **New paste**, **Shorten a link**, and switching your theme with `dark` or `light`. Words that name a library filter, such as `png`, `images`, `public`, a tag's name or `today`, offer that filter under **Filters** and open **Files** with it.

What search lists follows your roles: a page or setting your role can't open isn't offered. If your instance has switched a feature off, such as the [MCP server for agents](./agents), administrators who can turn it on see it marked **Off** with where to turn it on; other people don't see it at all.

Earlier builds put search in the dashboard bar: a magnifier at the end of the bar's buttons turned the bar into the search field, and Files had no field of its own. The bar is navigation only now, and <kbd>Ctrl</kbd>+<kbd>K</kbd> opens the same search.

When five or more files match, **All files matching “…”**, after the files, opens **Files** with your words as its search.

On **Files**, <kbd>Ctrl</kbd>+<kbd>K</kbd> works as it does everywhere else: it searches your whole account, and <kbd>Enter</kbd> opens the best match in its sheet. The library behind it keeps the search and filters it had, so the rows that would change them, **Filters** and **All files matching “…”**, are left out there. Choosing **Files** in the list closes it and leaves the library as it is, and a folder opens with the library's filters still on and its search words taken out, as a folder chosen in the library's own field does. The folder that's already open works like **Files**: choosing it closes the list and changes nothing, your search words included. To search or filter the library itself, use its own field.

### The field in Files searches the library

**Files** also has a search field of its own, at the top of the library. It is for the library alone: the words you type narrow the grid as you type, together with its [filters](./library#search-and-narrow-the-results), which sit in the same field as tokens. Pages, settings and short links stay in <kbd>Ctrl</kbd>+<kbd>K</kbd>.

The grid below is the list of matching files, so the list that opens under the field offers only what the grid can't show:

| Row                  | What choosing it does                                                                                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Filters**          | Turns the words into that filter, as a token in the field: `png`, `jpg`, `images`, `public`, a tag's name, `untagged`, `today`. A type whose kind is already on narrows the kind to it: `png` after **Images** leaves PNG    |
| **Folders**          | Opens the folder and takes your words out of the field. Filters stay on, as they do when you choose a folder in the folder browser. The folder that is open isn't listed                                                     |
| **Search all files** | Shown when a folder or a filter keeps a match out of the grid, for any words you type. Keeps your words, and says under its name what it changes: whether it leaves the folder (or **Unfiled**), clears the filters, or both |

<Screenshot src="/screenshots/library-search/suggestions.webp" alt="The library's search field with png typed: the grid already shows files with png in their names, and the list under the field offers one row under Filters, PNG, a file type" caption="Typing a filter's name offers the filter. The words stay a search until you choose it." />

No row is chosen until you press <kbd>↓</kbd>, so <kbd>Enter</kbd> keeps your words as the library's search and puts the list away. That holds for a filter's name too: `png` finds files with "png" in their name until you choose the **PNG** row with <kbd>↓</kbd> and <kbd>Enter</kbd>. When the words find no file and are a filter's whole name, such as `today`, the empty library's button is the filter: **Filter by Today**.

While the list is open, <kbd>Esc</kbd> puts it away and keeps your words. Pressed again, it undoes the words you typed since you entered the field, and once more leaves the field. When what you typed is something to act on, such as a web address to **Shorten**, the library keeps the search it had, and shows it again once you leave the field. Links to Files with `?search=` still work.

### What search looks through, and what it never sends

Pages and settings are matched in your browser. Your own files, links and folders are searched on the server once you've typed two characters, after a short pause, five of each at most:

| Kind    | Matches                                                                                                                                                                                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files   | The name; from three characters, also the text found in images ([OCR](./library#read-text-in-images-with-ocr)), listed after name matches, then, with [visual search](../admin/#visual-search) on, images and videos that look like what you typed, closest first |
| Links   | The ending and the destination. Needs `links.read`.                                                                                                                                                                                                               |
| Folders | The name. Needs `files.read`, as files do.                                                                                                                                                                                                                        |

Search never reads the contents of pastes. Some things you type are not sent at all, and on **Files** they don't become the library's search either:

- **Something that looks like a secret**, such as an API key or token: search says **That looks like a secret, so it wasn't searched.** A link that carries one says **That link carries a token, so it isn't searched or shortened here.**, with **Open this link in Paste** (as a private paste) when your role can't use Links.
- **A web address** (with `https://` or `www.`, a path such as `example.com/page`, or a site ending such as `.com`, `.org`, `.io` or `.dev`; a lone `canyon.jpg` or `notes.md` is searched as a name): search offers **Shorten** instead, which makes a short link with a random ending and copies it (the notice shows the link and **Manage** opens its sheet), or **Open this link in Links** when it carries a password or token.
- **Text on several lines, or longer than 200 characters**: search offers **Open this text in Paste**.

Clicking away from the field on **Files** keeps what you typed as the library's search. The list's own lookups go to your own instance in the request body, so they don't appear in web server access logs. On **Files**, though, the words you type become the library's search: they go in the page's address (`?search=`) and in the library's list requests, so they can appear in browser history and access logs there. Typing replaces the address in place instead of adding a history step for each letter, so **Back** leaves the search rather than undoing it a letter at a time. Secrets, links and long text never reach either. A key typed by hand is sent a few characters at a time until it looks like a key; the check is meant for keys you paste. Search is for signed-in browsers only. API tokens use the [file](../api/files) and [short link](../api/short-links) list endpoints instead.

## Paste anywhere

Copy something and press <kbd>Ctrl</kbd>+<kbd>V</kbd> (<kbd>⌘</kbd>+<kbd>V</kbd>) on any dashboard page while no field has focus. A card opens under the bar saying what you pasted and the one thing to do with it:

| You paste             | The card shows                                                                                      | Its action                                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Files or a screenshot | How many, their size, and what they'll get: visibility, expiration, folder and your default profile | **Upload**, with those settings                                                          |
| One web address       | The address, with `https://` added if it was missing                                                | **Shorten**: a random ending, copied. **Choose an ending** opens Links with the address. |
| Other text            | Its lines, the name it would get, and a preview                                                     | **Open in Paste**, which opens [Paste](./pastes) with the text as your draft             |

<Screenshot src="/screenshots/continuity/paste-file.webp" alt="A card under the dashboard bar for one pasted image, 80 KB, Public, Never expires, Unfiled, with an Upload button" caption="A pasted screenshot says where it will go before it uploads." />

Press <kbd>Enter</kbd> or choose the action, or press <kbd>Esc</kbd> or **×** to dismiss the card. Nothing you pasted leaves the page until you choose the action. The settings it shows are your account's current defaults, read again as the card opens (until they arrive it shows only the folder); the server applies the defaults in effect when each upload starts, so a change made in another tab at that moment still wins. To stop a stray paste and Enter from doing something you didn't mean, Enter does nothing for the first moment after the card appears.

Some pastes are handled more carefully:

- **Text is never shared from the card.** It always opens in Paste first, where you choose who can open it. If it looks like it holds a secret (a key, a token, or a link that carries one), the card says what it found, for example **Looks like a GitHub token**, shows no preview, and opens it in Paste as a private paste; that needs `pastes.create` and `files.share`, and without them the card only warns. Search does the same for long text.
- **A link that carries a password or token**, such as a password-reset link or one with `token=`, `code=`, `key=`, `pwd=` (a Zoom invite) or `ticket=` (also as `resetToken=` or in the `#` part) or a signature in it, is never shortened from the card or from search. The card shows it with its token hidden, says **This link carries a token**, and offers **Open in Links**, where making it public is a step you take yourself. When your role can't use Links, it offers **Open in Paste**, which starts the paste as private (this needs `pastes.create` and `files.share`); with neither, the card only warns. Pasted text that contains such a link is treated like text holding a secret: no preview, and a warning in Paste. Earlier builds of this card let a click shorten it.

Files dropped or pasted while **Files** has a folder open go into that folder when your role can organize folders (`folders.manage`), as dropping does. The card only offers what your role allows: without `links.create` a pasted address opens in Paste, and without `pastes.create` pasted text gets no card.

**Upload**, **Paste** and **Links** keep their own paste handling: pasting files on Upload uploads them, on Paste, paste into the editor (pasting elsewhere on that page does nothing), and pasting on Links fills in the link to shorten.

## A sheet for every file and link

Clicking a file anywhere in the dashboard opens its sheet: a card in **Files**, a search result, **Manage** in the notice after an upload, a row on **Upload**, or **Manage** after creating a paste. **Manage** appears when your role can view your files (a role that can only upload gets **Open**, the share page, instead), and after shortening a link when it can view links. The sheet slides in beside the page (full screen on a phone), so you stay where you were. Its address is the page's own with `?file=` added, so **Back** closes it, closing it doesn't leave it in your history, and the address opens it again.

<Screenshot src="/screenshots/continuity/file-sheet.webp" alt="A file sheet for canyon.jpg: the picture with Extract text on its corner, its link with Copy and Link, then Access with Public and Private, Password None with Add, Expires Goes private in 2 days with Change, Folder Wallpapers with Move, Tags None with Add, Activity 57 views, and Share page, Download and Delete" caption="Everything about a file, with each setting where you can change it." />

| Row      | What it shows                                        | What you can do                                                                                                                                                                                                                                | Needs                                                    |
| -------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Preview  | The picture, video, audio, document, table or code   | Choose a picture to open it full size                                                                                                                                                                                                          |                                                          |
| Link     | The share page's address                             | **Copy**, in the format chosen beside it (link, direct link or Markdown)                                                                                                                                                                       | `files.share`                                            |
| Access   | **Public** (anyone with the link) or **Private**     | Switch                                                                                                                                                                                                                                         | `files.share`                                            |
| Password | **None** or **Required** (public files)              | **Add**, **Change**, **Remove**; a field being edited has **Cancel**, and <kbd>Esc</kbd> closes the field, not the sheet                                                                                                                       | `files.share`                                            |
| Expires  | **Never**, or for example **Goes private in 2 days** | **Change** opens the choices under it: first **Then delete** or **Then make private**, then Never, 1 hour to 1 month, or a date; a time saves both, and a new outcome for the date already set waits for **Save** (shown in place of **Done**) | `files.update`, plus the permission of what happens then |
| Folder   | Its folder, which opens in Files                     | **Move** lists your folders; choose one                                                                                                                                                                                                        | `files.update` and `folders.manage`                      |
| Tags     | Its tags, each opening Files filtered by it          | **Add** or **Edit** lists your tags to tick, with **New tag…** or **Manage tags…**                                                                                                                                                             | `files.update` and `tags.manage`                         |
| Activity | Views and downloads                                  |                                                                                                                                                                                                                                                |                                                          |

On an image's corner, **Extract text** reads the text in it; an archive's preview has **Browse archive**. At the bottom: **Share page** (the public page, in a new tab), **Download**, and **Delete**. Every change saves at once and shows in **Files** too. Opening a sheet doesn't count a view. When you open a sheet from **Files**, <kbd>←</kbd> and <kbd>→</kbd> open the file before or after it there (a focused video or audio player seeks with them instead), and choosing a picture opens the full-screen viewer that steps through the library's images; a picture that isn't in the library's loaded files, such as one opened from search, opens full size in a new tab.

The card in **Files** keeps only the quick things in its **⋯** menu: **Browse archive** for archives, **Copy link**, **Download** and **Delete file**. Clicking a card with <kbd>Ctrl</kbd>, <kbd>⌘</kbd> or <kbd>Shift</kbd> held opens its share page instead, as a link does.

Short links have the same kind of sheet, opened from a row on **Links**, from search, or with **Manage** after shortening a pasted link. It's titled by the site the link leads to, and shows the short link with **Copy**, where it leads with **Change** (needs `links.create` and `links.delete`), its clicks, and its QR code with **Download**. Choosing where it leads opens it in a new tab without counting a click; **Delete** is at the bottom. A link row's **⋯** keeps **Open destination** and **Delete**.

<Screenshot src="/screenshots/continuity/link-sheet.webp" alt="A link sheet titled github.com, Short link made 12 days ago, the short link files.example.com/u/release-notes with Copy, Leads to the v3.1.0 release address with Change, Clicks 97, and a QR code with Download" caption="A short link's sheet: where it leads, its clicks, and its QR code." />

Share pages are the same for everyone, you included: what you see there is what the people you send the link to see.

## Moving between pages

Pages swap in place: the page you're on stays until the next one is ready, instead of blanking to a loading outline first. The places in the bar, the **Admin** menu and the account menu fetch their page as soon as you point at, focus or touch them, so by the time you click it's usually there. When a page takes longer than a moment, a thin line appears under its place in the bar until it arrives.

What you've already seen is drawn at once when you come back to it:

- **Files and Links** show your library and your links as you left them, including after a trip to another page, while Flare checks them. If something changed meanwhile, such as an upload from another device, the new files load first and then replace the old view in one step; a rename or tag change shows on the card it belongs to.
- **Profile** shows your sessions, sign-in history and security settings straight away, then refreshes them.
- **A file's sheet** opened from **Files** shows the card's file immediately and checks it in the background (pointing at or focusing a card also fetches the sheet itself, so even the first one opens without a wait), and <kbd>←</kbd>/<kbd>→</kbd> step without an "Opening…" wait. Closing the sheet or the full-screen viewer, including with **Back**, returns to the library exactly where it was, with nothing loaded again.

The first time something is fetched it can still need a loading outline. Those in **Files**, **Links**, **Paste**, **Profile**, a sheet and the full-screen viewer wait about a quarter of a second before fading in, so a quick answer never flashes one. What's kept lasts up to five minutes, belongs to one account and browser session, and is dropped as soon as you sign out or another account signs in here. Reloading the page starts fresh.

Earlier versions showed a loading outline of the whole page on every move between pages, and reloaded **Files** from scratch after a sheet was closed with **Back**. Nothing needs changing on upgrade.

## Change defaults where you use them

On **Upload** and **Paste**, the option buttons can save what you chose for later, from the same menu:

- The profile button's menu offers **Make Screenshots the default** for the profile you picked, or **Use no profile by default** for **No profile**. Your browser uploads, pastes and [screenshot tools](./screenshot-tools) then use it.
- The expiration button's menu offers **Save as account default** when what you picked is **Never** or **After 1 hour** to **1 month**, it differs from your account default, and saving it would actually change plain uploads. Plain uploads are the ones that pick nothing, so they get your default profile over your account settings: if your default profile sets the expiration or what happens then, saving wouldn't change them, and the menu says **Your default profile, Screenshots, decides expiry** instead and opens your profiles. A date picked with **Pick a date…** can't be saved as a default.

Each save shows a notice with **Undo**, which puts back what was there before. After a later change to the same default in that tab (from the chips, **Profile** or **Upload profiles**), an earlier notice's **Undo** does nothing and says **Nothing undone**, so it can't overwrite the newer choice. If **Undo** fails, its notice offers **Try again**, unless the server refused the old value (for example, a profile deleted since). **Save as account default** needs `profile.update`; **Make … the default** needs `uploadProfiles.manage`. See [the order of settings](./upload-profiles#understand-the-order-of-settings) for how account defaults and profiles combine.

The folder, tags and profile buttons appear whenever your role can use them, even before you have a folder, tag or profile. Their menus make the first one: **New folder…** creates a folder and selects it, **New tag…** opens the tag manager, and **New profile…** opens your profiles.

## Keyboard shortcuts

| Keys                                                             | Where                                   | Does                                                                                                     |
| ---------------------------------------------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd>                        | Any dashboard page                      | Opens search over the page, and closes it                                                                |
| <kbd>↓</kbd> / <kbd>↑</kbd>                                      | Search                                  | Moves through the list                                                                                   |
| <kbd>Enter</kbd> / <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Enter</kbd> | Search, on a row                        | Opens the result / copies a file's or link's address                                                     |
| <kbd>Enter</kbd>                                                 | The Files search field, no row chosen   | Keeps your words as the library's search                                                                 |
| <kbd>Backspace</kbd>                                             | The Files search field, when it's empty | Removes the last filter                                                                                  |
| <kbd>Esc</kbd>                                                   | Search                                  | Undoes what you typed, then closes it (the Files field: closes its list first, then undoes, then leaves) |
| <kbd>←</kbd> / <kbd>→</kbd>                                      | A file's sheet, opened from Files       | The file before / after                                                                                  |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>V</kbd>                        | Any dashboard page, no field focused    | Paste anywhere                                                                                           |
| <kbd>Enter</kbd> / <kbd>Esc</kbd>                                | The pasted card                         | Its action / dismiss                                                                                     |

Flare has no single-key shortcuts outside fields, so typing never triggers one by accident.

## Troubleshooting

- **Nothing happens when I paste.** A field, menu or dialog has focus, or you're on Upload, Paste or Links, which handle pastes themselves. Click an empty part of the page and paste again. Your role may also not allow what you pasted.
- **Search shows "Couldn't search."** The search request failed; pages and settings still appear. Choose **Try again**. A very fast typist can reach the limit of 120 searches a minute; wait a moment.
- **A sheet says "Couldn't open it".** The sheet's code didn't reach your browser, usually because the connection dropped. Choose **Try again**, or close the sheet and open the file or link again; either starts a fresh attempt.
- **A sheet says "This file isn't here".** It was deleted, or the address names another account's file.
