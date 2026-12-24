---
title: Search, sheets and paste anywhere
description: Search with Ctrl K, manage a file or link from its sheet, and paste files and text across the dashboard.
---

# Search, sheets and paste anywhere

Flare works the same way wherever you are in the dashboard. One search finds anything: files, links, folders, pages and settings. Every file and short link has one sheet that shows it and holds everything you can change about it.

<Screenshot src="/screenshots/continuity/find-files.webp" alt="Search open over the Upload page with canyon typed: four image files with thumbnails, age, size and visibility, the first one chosen, then the Canyon trip folder and a short link with its destination" caption="Search opens over the page you're on. Files come first, with what tells them apart." />

## Search everything

Press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd> on a Mac) on any dashboard page and search opens over it. **Search** in the account menu does the same without a keyboard, as does **Search** at the top of the navigation menu on a phone, where search fills the screen. Closing it puts you back where you were, on the button or field you came from.

1. Type what you're after: a file's name or words in a screenshot, a short link's ending or destination, a folder, or a setting by the words you'd use for it, such as `sharex`, `vanity`, `2fa`, `token`, `webhook`, `quota` or `invite`.
2. Move with the arrow keys and press <kbd>Enter</kbd>. A file or a short link opens its [sheet](#a-sheet-for-every-file-and-link), a folder opens in **Files**, and a page or setting opens at that card.
3. To copy a file's or link's address instead, press <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (<kbd>⌘</kbd>+<kbd>Enter</kbd>).

<kbd>Esc</kbd> undoes what you typed; press it again, or click outside, and search closes. After you open a result, the next time you open search (within five minutes) it starts from that search, with the result you opened chosen and the words selected, so the next match is a key away and typing starts afresh.

With nothing typed, search lists your newest files. Pages, settings and actions appear as you type. Words that name a library filter, such as `png`, `images`, `public`, a tag's name or `today`, offer that filter under **Filters** and open **Files** with it.

What search lists follows your roles: a page or setting your role can't open isn't offered. If your instance has switched a feature off, such as the [MCP server for agents](./agents), administrators who can turn it on see it marked **Off** with where to turn it on; other people don't see it at all.

Earlier builds put search in the dashboard bar: a magnifier at the end of the bar's buttons turned the bar into the search field, and Files had no field of its own. The bar is navigation only now, and <kbd>Ctrl</kbd>+<kbd>K</kbd> opens the same search.

When five or more files match, choose **All files matching “…”** after the files to see the full list. This works from **Files** too. The row tells you if it will leave a folder or clear filters. Links, detected secrets and long or multiline text never get this option.

<Screenshot src="/screenshots/timeline/files-global-search.webp" alt="Global search on Files with five Highland results and a row to see all matches that warns it will leave Unfiled and clear the filter" caption="Choose the last row to search across folders." />

On **Files**, typing in <kbd>Ctrl</kbd>+<kbd>K</kbd> or dismissing it leaves the library unchanged. Pressing <kbd>Enter</kbd> on a file opens its sheet. Use the library’s own field for **Filters**. Choosing **Files** in the list closes it and leaves the library as it is, and a folder opens with the library's filters still on and its search words taken out, as a folder chosen in the library's own field does. The folder that's already open works like **Files**: choosing it closes the list and changes nothing, your search words included. To search or filter the library itself, use its own field.

### Start something from search

Type what you want to make, in your own words, and search offers to start it. Most rows open the form where that thing lives, already open, so <kbd>Enter</kbd> takes you straight to filling it in:

| Type, for example                                     | Row                                                   | What it does                                                                     | Needs                                                     |
| ----------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `upload`                                              | **Upload files**                                      | Opens **Upload**                                                                 | `files.upload`                                            |
| `new paste`, `new snippet`                            | **New paste**                                         | Opens **Paste**                                                                  | `pastes.create`                                           |
| `new link`                                            | **Shorten a link**                                    | Opens **Links**                                                                  | `links.create`                                            |
| `new folder`, `create directory`                      | **New folder**                                        | Opens **Files**, naming a new folder inside the folder that's open               | `folders.manage`                                          |
| `new tag`, `add tag rule`                             | **New tag**                                           | Opens the tag manager over the page, on a new tag                                | `tags.manage`                                             |
| `new token`, `create api key`, `generate token`       | **New API token**                                     | Opens **New connection** in **Profile → Integrations** with **API token** chosen | `tokens.manage`                                           |
| `connect sharex`, `set up flameshot`                  | **Connect ShareX**, **Connect Flameshot**             | Opens **New connection** with your tool already selected                         | `tokens.manage` and `files.upload`                        |
| `connect an ai agent`, `connect claude`, `set up mcp` | **Connect an AI agent**                               | Opens **New connection** in **Profile → Integrations** on **AI agent**           | `tokens.manage`, and the [MCP server](./agents) turned on |
| `new upload profile`, `create preset`                 | **New upload profile**                                | Opens **New profile** in **Profile → Uploads**                                   | `uploadProfiles.manage`                                   |
| `new webhook`, `add hook`                             | **New webhook**                                       | Opens **New webhook** in **Profile → Integrations**                              | `webhooks.manage`                                         |
| `invite someone`                                      | **Invite someone**                                    | Opens a new invite, in **Users → Invites** or **Profile → Invites**              | `invites.create`                                          |
| `new user`, `add member`                              | **New user**                                          | Opens a new account in **Users**                                                 | `users.create`                                            |
| `new role`                                            | **New role**                                          | Opens a new role in **Roles**                                                    | `roles.manage`                                            |
| `dark mode`, `switch to light`                        | **Switch to dark theme** or **Switch to light theme** | Switches your theme at once and saves it to your account                         | `appearance.personal`                                     |

The words that start something are `new`, `create`, `add` and `make`, plus `generate` for a token, `connect` and `set up` for a screenshot tool or an agent, `install` for a screenshot tool, `invite`, `shorten`, and `switch` or `change` for the theme. `new connection` lists the token, tool and agent starts together. Typing only what it is, such as `token` or `webhook`, lists the start under the page or setting it belongs to. `token` and `sharex` find **Connections**, and so does `agent` while the MCP server is on.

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

While the list is open, <kbd>Esc</kbd> puts it away and keeps your words. Pressed again, it undoes the words you typed since you entered the field, and once more leaves the field. When you enter a web address, the library keeps the search it had, and shows it again once you leave the field. Links to Files with `?search=` still work.

### What search looks through, and what it never sends

Pages and settings are matched in your browser. Your own files, links and folders are searched on the server once you've typed two characters, after a short pause, five of each at most:

| Kind    | Matches                                                                                                                                                                                                                                                           |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files   | The name; from three characters, also the text found in images ([OCR](./library#read-text-in-images-with-ocr)), listed after name matches, then, with [visual search](../admin/#visual-search) on, images and videos that look like what you typed, closest first |
| Links   | The ending and the destination. Needs `links.read`.                                                                                                                                                                                                               |
| Folders | The name. Needs `files.read`, as files do.                                                                                                                                                                                                                        |

Search never reads the contents of pastes. Some things you type are not sent at all, and on **Files** they don't become the library's search either:

- **Something that looks like a secret**, such as an API key or token. Search warns you that it skipped the search. The value stays in your browser.
- **A web address** such as `https://example.com`, `www.example.com` or `example.com/page`. You can still search for filenames such as `canyon.jpg` or `notes.md`.
- **Text on several lines, or longer than 200 characters**: search offers **Open this text in Paste**.

Clicking away from the field on **Files** keeps what you typed as the library's search. The list's own lookups go to your own instance in the request body, so they don't appear in web server access logs. On **Files**, though, the words you type become the library's search: they go in the page's address (`?search=`) and in the library's list requests, so they can appear in browser history and access logs there. Typing replaces the address in place instead of adding a history step for each letter, so **Back** leaves the search rather than undoing it a letter at a time. Secrets, links and long text never reach either. A key typed by hand is sent a few characters at a time until it looks like a key; the check is meant for keys you paste. Search is for signed-in browsers only. API tokens use the [file](../api/files) and [short link](../api/short-links) list endpoints instead.

## Paste anywhere

Copy files or text and press <kbd>Ctrl</kbd>+<kbd>V</kbd> (<kbd>⌘</kbd>+<kbd>V</kbd>) on the dashboard while no field has focus. A standalone web address opens no card. To shorten it, paste it in [Links](./short-links).

| You paste             | The card shows                                                                                                                             | Its action                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Files or a screenshot | How many, their size, and what they'll get from your Default: visibility, expiration, folder, tags, and the profile's name when it has one | **Upload**, with those settings                                              |
| Other text            | Its lines, the name it would get, and a preview                                                                                            | **Open in Paste**, which opens [Paste](./pastes) with the text as your draft |

<Screenshot src="/screenshots/continuity/paste-file.webp" alt="A card under the dashboard bar for one pasted image, 80 KB, Public, Never expires, Unfiled, with an Upload button" caption="A pasted screenshot says where it will go before it uploads." />

Press <kbd>Enter</kbd> or choose the action, or press <kbd>Esc</kbd> or **×** to dismiss the card. Nothing you pasted leaves the page until you choose the action. The settings it shows are your [Default](./upload-profiles#account-upload-defaults) as it is now, read again as the card opens (until they arrive it shows only the folder); the server applies the Default in effect when each upload starts, so a change made in another tab at that moment still wins. To stop a stray paste and Enter from doing something you didn't mean, Enter does nothing for the first moment after the card appears.

**Text is never shared from the card.** It always opens in Paste first, where you choose who can open it. If it looks like it holds a secret (a key, a token, or a link that carries one), the card says what it found, for example **May contain a GitHub token**, shows no preview, and opens it in Paste as a private paste; that needs `pastes.create` and `files.share`, and without them the card only warns. Search does the same for long text.

Files dropped or pasted while **Files** has a folder open go into that folder when your role can organize folders (`folders.manage`), as dropping does. Anywhere else, they go where your Default says: its folder, or unfiled. Pasted text needs `pastes.create`.

**Upload** takes pasted files immediately with the settings on the page. Pasted text gets the same card as elsewhere. On **Paste**, paste into the editor. On **Links**, pasting a web address fills in the link to shorten.

## A sheet for every file and link

Clicking a file anywhere in the dashboard opens its sheet: a card in **Files**, a search result, **Manage** in the notice after an upload, a row on **Upload**, or **Manage** after creating a paste. **Manage** appears when your role can view your files (a role that can only upload gets **Open**, the share page, instead), and after shortening a link when it can view links. The sheet slides in beside the page (full screen on a phone), so you stay where you were. Its address is the page's own with `?file=` added, so **Back** closes it, closing it doesn't leave it in your history, and the address opens it again.

When you open a file or link from the dashboard, press <kbd>Esc</kbd> or use **Back** to close its sheet. Once the sheet closes, focus returns to the item you opened if it’s still there. This also works if the sheet shows an error. With reduced motion enabled on your device, the sheet appears and disappears without sliding.

Choose **[Rename](./library#rename-a-file)** beside the filename to change the name people see and download. The address stays the same.

<Screenshot src="/screenshots/continuity/file-sheet.webp" alt="A file sheet for canyon.jpg: the picture with Extract text on its corner, its link with Copy and Link, then Access with Public and Private, Password None with Add, Expires Goes private in 2 days with Change, Folder Wallpapers with Move, Tags None with Add, Activity 57 views, and Share page, Download and Delete" caption="Everything about a file, with each setting where you can change it." />

| Row      | What it shows                                        | What you can do                                                                                                                                                                                                                                                                                                         | Needs                                                    |
| -------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Preview  | The picture, video, audio, document, table or code   | Choose a picture to open it full size                                                                                                                                                                                                                                                                                   |                                                          |
| Link     | The share page's address                             | **Copy**, in the format chosen beside it (link, direct link or Markdown)                                                                                                                                                                                                                                                | `files.share`                                            |
| Access   | **Public** (anyone with the link) or **Private**     | Switch                                                                                                                                                                                                                                                                                                                  | `files.share`                                            |
| Password | **None** or **Required** (public files)              | **Add**, **Change**, **Remove**; a field being edited has **Cancel**, and <kbd>Esc</kbd> closes the field, not the sheet                                                                                                                                                                                                | `files.share`                                            |
| Expires  | **Never**, or for example **Goes private in 2 days** | **Change** opens the choices under it: first **Then delete** or **Then make private**, then Never, 1 hour to 1 month, or a date; a time saves both, and a new outcome for the date already set waits for **Save** (shown in place of **Done**). <kbd>Esc</kbd> closes the choices, not the sheet                        | `files.update`, plus the permission of what happens then |
| Folder   | Its folder, which opens in Files                     | **Move** lists your folders, with **Unfiled** first and a find field once you have six or more; choose one and the file moves. **New folder** names a folder, creates it and moves the file into it; a name that is already a folder moves it there. <kbd>Esc</kbd> while naming takes the name back and keeps the list | `files.update` and `folders.manage`                      |
| Tags     | Its tags, each opening Files filtered by it          | **Add** or **Edit** lists your tags to tick. Type a name that doesn't exist yet and press <kbd>Enter</kbd>, or choose **Create “…”**, to make the tag and add it                                                                                                                                                        | `files.update` and `tags.manage`                         |
| Activity | Views and downloads                                  |                                                                                                                                                                                                                                                                                                                         |                                                          |

On an image's corner, **Extract text** reads the text in it; an archive's preview has **Browse archive**. At the bottom: **Share page** (the public page, in a new tab), **Download**, and **Delete**. Every change saves at once and shows in **Files** too. Opening a sheet doesn't count a view. When you open a sheet from **Files**, <kbd>←</kbd> and <kbd>→</kbd> open the file before or after it there (a focused video or audio player seeks with them instead), and choosing a picture opens the full-screen viewer that steps through the library's images; a picture that isn't in the library's loaded files, such as one opened from search, opens full size in a new tab.

The card in **Files** keeps only the quick things in its **⋯** menu: **Browse archive** for archives, a copy item, **Download** and **Delete file**. The copy item follows the format you last chose beside **Copy**: **Copy link**, **Copy direct link** or **Copy Markdown**. Clicking a card with <kbd>Ctrl</kbd>, <kbd>⌘</kbd> or <kbd>Shift</kbd> held opens its share page instead, as a link does.

Short links have the same kind of sheet, opened from a row on **Links** or from search. It's titled by the site the link leads to, and shows the short link with **Copy**, where it leads with **Change** (needs `links.create` and `links.delete`), its clicks, and its QR code with **Download**. Choosing where it leads opens it in a new tab without counting a click; **Delete** is at the bottom. A link row's **⋯** keeps **Open destination** and **Delete**.

<Screenshot src="/screenshots/continuity/link-sheet.webp" alt="A link sheet titled github.com, Short link made 12 days ago, the short link files.example.com/u/release-notes with Copy, Leads to the v3.1.0 release address with Change, Clicks 97, and a QR code with Download" caption="A short link's sheet: where it leads, its clicks, and its QR code." />

Share pages are the same for everyone, you included: what you see there is what the people you send the link to see.

## Moving between pages

Pages swap in place: the page you're on stays until the next one is ready, instead of blanking to a loading outline first. The places in the bar, the **Admin** menu and the account menu fetch their page as soon as you point at, focus or touch them, so by the time you click it's usually there. When a page takes longer than a moment, a thin line appears under its place in the bar until it arrives. When the move changes the page's title, as from the sign-in form to **Reset your password**, screen readers read the new title out.

Flare also reads a page again without leaving it, for example after an upload finishes or a setting is saved. What you've typed or chosen there stays: unsaved **Settings** and **Profile** edits, the choices in the bar on **Upload**, and the step you're on in setup.

What you've already seen is drawn at once when you come back to it:

- **Files and Links** show your library and your links as you left them, including after a trip to another page, while Flare checks them. If something changed meanwhile, such as an upload from another device, the new files load first and then replace the old view in one step; a rename or tag change shows on the card it belongs to.
- **Profile** shows your sessions, sign-in history and security settings straight away, then refreshes them.
- **A file's sheet** opened from **Files** shows the card's file immediately and checks it in the background (pointing at or focusing a card also fetches the sheet itself, so even the first one opens without a wait), and <kbd>←</kbd>/<kbd>→</kbd> step without an "Opening…" wait. Closing the sheet or the full-screen viewer, including with **Back**, returns to the library exactly where it was, with nothing loaded again.

Other pages, such as **Settings** and **Upload**, are read again when a link opens them, so they show changes made elsewhere in the meantime. **Back** and **Forward** show a page again without reading it, unless another account has signed in or your roles have changed since.

The first time something is fetched it can still need a loading outline. Those in **Files**, **Links**, **Paste**, **Profile**, a sheet and the full-screen viewer wait about a quarter of a second before fading in, so a quick answer never flashes one. What's kept lasts up to five minutes, belongs to one account and browser session, and is dropped as soon as you sign out or another account signs in here, in this tab or another. When your roles change, what's kept for other pages is dropped too, so they open with your new access, and the page you're on keeps your unsaved edits. Reloading the page starts fresh.

Earlier versions showed a loading outline of the whole page on every move between pages, and reloaded **Files** from scratch after a sheet was closed with **Back**. Nothing needs changing on upgrade.

A tab keeps the version of Flare it loaded. If Flare is updated while the tab is open, the next page you open that the tab hasn't shown yet loads from the updated Flare in a full page load, which looks like a reload; **Couldn’t load this page** can show for a moment first. If an upload is still running or a paste isn't saved, the browser asks first; choose to stay and the page shows **Couldn’t load this page** instead, with **Try again** for when you're ready.

## Change defaults where you use them

On **Upload** and **Paste**, the **Profile** chip's menu saves what the chips show now, without leaving the page:

- **Save as profile…** asks for a name and saves the chips as a new [upload profile](./upload-profiles), which becomes the one in use.
- **Save as default** saves them as your [Default](./upload-profiles#account-upload-defaults), which uploads, pastes, drops, pastes on other pages and connections without settings of their own use. It appears when that would change the Default.
- **Manage profiles** opens your profiles over the page, so the chips keep what you chose.

Without `uploadProfiles.manage`, the **Expires** menu ends with **Save as default** instead, which saves the expiry you picked (needs `profile.update`).

Each save of the Default shows a notice with **Undo**, which puts back what was there before. After a later change to the Default in that tab (from the chips or **Profile**), an earlier notice's **Undo** does nothing and says **Nothing undone**, so it can't overwrite the newer choice. If **Undo** fails, its notice offers **Try again**, unless the server refused the old value (for example, a profile deleted since). See [the order of settings](./upload-profiles#understand-the-order-of-settings) for how the Default, profiles and one-off choices combine.

The folder, tags and profile chips appear whenever your role can use them, even before you have a folder, tag or profile. Their lists make the first one: **New folder** creates a folder and selects it, typing a new tag's name offers **Create “…”**, and **Save as profile…** saves your first profile.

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

- **Nothing happens when I paste.** For a web address, open **Links**. For files or text, a field, menu or dialog may have focus. Paste and Links handle pastes themselves. Click an empty part of the page and paste again. Your role may also not allow what you pasted.
- **Search shows "Couldn't search."** The search request failed; pages and settings still appear. Choose **Try again**. A very fast typist can reach the limit of 120 searches a minute; wait a moment.
- **A page says "Couldn’t load this page".** Its code didn't reach your browser, usually because the connection dropped or Flare was updated after you opened the tab. Choose **Try again**, which loads the page from the server again, or open another page from the bar.
- **A sheet says "Couldn’t open it".** The sheet's code didn't reach your browser, usually because the connection dropped or Flare was updated after you opened the tab. Choose **Try again**. If you're online and the code still can't be loaded, Flare reloads the page and opens the sheet from the version now running; an unsaved paste or a running upload makes the browser ask before leaving.
- **A sheet says "Couldn’t open this file".** Check your connection and choose **Try again**.
- **A sheet says "File unavailable".** The file may have been deleted or belong to another account. Check the link and the account you’re signed in to.
