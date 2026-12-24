---
description: A practical map of Flare's instance settings, administrator responsibilities, and day-to-day controls.
---

# Administer your instance

Flare gives administrators control over who can join, how files are stored, what the site looks like, and how account recovery works. Open the **Admin** menu at the end of the dashboard bar and choose **Settings** for instance-wide choices, **Users** for account management, **Roles** for reusable permission groups, or **Audit log** for instance activity. The menu lists only the pages your roles allow; when they allow just one, that page appears in the bar by itself. Each area and action follows your assigned permissions. Your own default upload settings, connections, and account preferences remain in **Profile**, in the account menu under your avatar. [Find your way around](/guide/#find-your-way-around) shows both menus.

## Find the right control

| Section                    | What you can do                                                                                                                                                                                                  | Detailed guide                                                          |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Settings → General**     | Check the installed version and updates, configure image and video search, show credits                                                                                                                          | [General](#general)                                                     |
| **Settings → Access**      | Open/close registration, set the closed-registration message, choose who can invite and member invite limits, configure OIDC, turn the MCP server for AI agents on or off                                        | [Users](/admin/users), [SSO](/admin/sso), [Agent access](/admin/agents) |
| **Settings → Storage**     | Select local/S3 storage (a provider change warns that existing files are not moved), set maximum file size (in MB, GB, TB, or **No limit**), keep data exports, enable storage quotas and set the per-user quota | [Storage](/hosting/storage)                                             |
| **Settings → Appearance**  | Brand the instance, design light/dark themes and share pages, import/export packs, edit legacy colors/favicon and custom CSS/HTML                                                                                | [Appearance](/admin/appearance)                                         |
| **Settings → Email**       | Configure SMTP, test delivery, enable recovery and verification, inspect the outbox                                                                                                                              | [Email](/admin/email)                                                   |
| **Settings → Maintenance** | Check PostgreSQL, storage, tools, and queues; scan for orphaned or missing objects; recalculate drifted quotas; clear caches; export redacted diagnostics                                                        | [Maintenance](/admin/maintenance)                                       |
| **Roles**                  | Create, organize, and combine permission groups; delegate account, content, or settings work                                                                                                                     | [Roles and permissions](/admin/roles)                                   |
| **Audit log**              | Search instance events and inspect actors, filenames, processing outcomes, and administrative changes; requires `audit.read`                                                                                     | [Audit log](/admin/audit)                                               |
| **Users**                  | Create/edit accounts, change roles, moderate content, remove avatars, inspect email access, review and revoke invite links                                                                                       | [Users and roles](/admin/users)                                         |

Settings lives at `/dashboard/settings`; Users at `/dashboard/users`; Roles at `/dashboard/roles`; Audit log at `/dashboard/audit`. Settings links can open a section directly, for example `/dashboard/settings?section=storage`. Older `section=about` links lead to General's instance information; `section=advanced` leads to Appearance's custom styles. Legacy bookmarks to `/dashboard/customize`, `/dashboard/integrations`, and `/dashboard/upload-profiles` redirect on the server to their current Settings or Profile sections before loading the dashboard application.

On phones and narrow windows, use the section menu at the top to see every Settings section. On desktop the section rail stays beside the form as you scroll. Switching sections keeps unfinished edits; sections with changes are marked **Unsaved changes** in the menu. This does not save or publish them.

Choose **Documentation** in the **Settings** header to open the handbook in a new tab. The link stays available in every settings section, including on phones, so you can read a guide while keeping unsaved changes in the original tab.

Stable builds open the archive for their installed release; rolling builds open the published rolling handbook. During setup, versions before 2.1.0 open their archive homepage for the original setup instructions; newer versions open the dedicated setup guide. Rolling documentation follows the latest published rolling commit, so it may be ahead of an older rolling installation. An unknown or other prerelease version opens [Versions](/versions) for you to choose. Custom builds use their package version and configured release channel; see [build identity](/hosting/configuration#core-environment-variables) if those do not match your source.

<Screenshot src="/screenshots/documentation-links/settings-desktop.webp" alt="Settings on desktop with a Documentation link above the General controls" caption="Open Documentation from the settings header without leaving your working form." />

::: details Find the link on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/documentation-links/settings-mobile.webp" alt="Settings on a phone with the Documentation link in its header" caption="The handbook is also one tap away in mobile settings." />
</div>
:::

## General

Reading instance settings needs `settings.read`; changing General needs `settings.general`. Access, SSO, and the [MCP server](/admin/agents) switch use `settings.security`, while [administration through MCP](/admin/agents#administration-through-mcp) needs Administrator; Storage uses `settings.storage`, Email uses `settings.email`, and instance appearance uses `appearance.manage`. Custom CSS/head HTML and running [Maintenance](/admin/maintenance) scans or repairs require Administrator. Give the read permission alongside the relevant edit permission when delegating dashboard settings work.

### Version

The first card in **General** shows the installed version. Choose **Check for updates** to check your release channel. On a phone, use the circular arrows beside the version. Official rolling images include a commit identity and check for newer rolling releases. A custom image needs the corresponding build metadata to show it accurately. Flare reuses each answer from GitHub for five minutes, so a new release can take that long to appear, and keeps showing the last answer while later requests to GitHub fail. Update notices are informational; deploy a new image through your hosting system to upgrade.

### Search

The **Search** card holds two switches that decide what people can search for besides file names, and the progress of indexing existing files.

#### Read text in images {#background-image-ocr}

OCR extracts text from uploaded images so it can be searched and used by OCR-based tag rules. It is enabled by default. Turn off **Read text in images** if you do not need it or want to reduce processing work on a small server.

OCR processing outcomes can be investigated in [Audit log](./audit); the audit details do not include extracted text. Changing this switch does not erase existing OCR text. Upload options can opt individual uploads out of OCR, and extracting text is asynchronous. A successful upload does not mean text recognition is already finished or that the image contains recognizable text.

Flare reads text with [PP-OCRv6](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx) small (Apache 2.0 licence), on your server. Like visual search, no file leaves it. The model is 31 MB, downloaded once from Hugging Face the first time Flare has an image to read, pinned to one revision and checked against its SHA-256. The card shows the download while it runs and its error if it fails; Flare tries again within 15 minutes, and images wait meanwhile. Servers without internet access can be given the files instead: see [`FLARE_OCR_MODEL_DIR`](/hosting/configuration#core-environment-variables).

It reads English and other languages written in the Latin alphabet, Chinese and Japanese, including dark-themed screenshots and slightly tilted photos of text. It does not read Cyrillic, Korean, Arabic or Thai. SVG images are not read.

What it costs:

- **Disk:** the 31 MB model, in `uploads/.models` next to the visual search model.
- **CPU:** one core while it reads: about half a second for a small screenshot and 1 to 2 seconds for a full-screen one.
- **Memory:** the model runs in a separate process that Flare starts when there is an image to read and stops after 5 idle minutes. It uses about 400 to 600 MB while it reads, and up to about 1 GB for a moment on a large photo. With visual search on too, both processes can run at once while existing files are indexed, so plan for about 1.5 GB at the peak.

Before PP-OCRv6, Flare read text with Tesseract. Text Tesseract read stays searchable after an update, and Flare reads nothing again on its own. **Index existing files** (below) reads those images again with PP-OCRv6, along with images uploaded while OCR was off and images whose text couldn't be read.

#### Visual search

**Visual search** lets people find images and videos by describing what they show, such as `dog on a beach` or `whiteboard`, even when the file is called `IMG_4102.jpg` and has no text in it. It is off by default. It works alongside OCR and file names, not instead of them: a search matches a file by its name, its text, or what it shows.

It runs inside Flare, on your server. No file or search leaves it, and there is no other service to run. Turning it on and saving downloads the model once: [CLIP ViT-B/32](https://huggingface.co/Xenova/clip-vit-base-patch32) (MIT licence), 156 MB, from Hugging Face, pinned to one revision and checked against its SHA-256 before it is used. The card shows the download while it runs, and its error if it fails; Flare tries again within 15 minutes. Servers without internet access can be given the files instead: see [`FLARE_VISUAL_SEARCH_MODEL_DIR`](/hosting/configuration#core-environment-variables).

Once the model is ready, new images and videos are indexed as they are uploaded, usually within 15 seconds. Flare reads an image once, and up to eight stills spread through a video (about one every ten seconds), so a video is found by any scene in it. SVG images and images over 64 MB are not read. Files uploaded before you turned it on are indexed only when you choose **Index existing files**.

What it costs:

- **Disk:** the 156 MB model, kept in `uploads/.models` (on the Docker volume) so updates don't download it again. About 0.5 KB in the database for each image and 4 KB for each video.
- **CPU:** one core while indexing: 100 to 150 ms an image, reading the file included, and under a second for a short video. Indexing 10,000 images takes roughly 15 to 25 minutes. Reading a search's words takes about 5 ms.
- **Memory:** the model runs in a separate process that Flare starts when there is something to index or search for and stops after 5 idle minutes. While it runs it uses about 350 MB, and the first search after it stops waits 1 to 2 seconds for it to start again. The web server also keeps the vectors of accounts that searched recently, about 0.5 KB an image and 4 KB a video, up to 128 MB in all. An account with more than that (roughly 230,000 images) is read from the database for each search instead.

Visual search understands English descriptions of things, scenes, colours and styles. It is weaker at people's identities, counting, and reading text (that is what OCR is for). It matches by resemblance, so a search can bring up a picture that only looks like what you described; each search shows at most the close matches, and nothing for words that match nothing well. Queries that look like file names or codes, such as `IMG_4102` or `report.pdf`, are matched by name only.

Flare scores a file by how much more it looks like the words than like any picture in general, so busy photos and screenshots don't come up for searches they have nothing to do with, and a file must clear one fixed bar to match. On a test library of 600 labelled photos and 150 screenshots, searched 107 ways, searches showed 136 wrong files where the first builds with visual search showed 470, and no screenshots where they showed 30, while finding about 70% of the right files they found. If a search misses a file you know shows the thing, describe the picture more plainly: `red car` rather than `vehicle`.

Turning visual search off stops new indexing and searches by what files show at once, and files waiting only for it leave the queue within about 15 seconds; choose **Index existing files** after turning it back on. The vectors already made stay in the database, so turning it on again needs no new indexing. Deleting a file deletes its vectors.

#### Index existing files

Under **Search**, open **Existing files** to start or pause indexing and see progress across accounts. It starts collapsed. Flare remembers your choice for your account in this browser. Closing the row leaves indexing running and keeps the remaining count or a download failure visible. Reopening checks the queue immediately, including work another administrator started or paused.

<Screenshot src="/screenshots/workspace/index-collapsed.webp" alt="The Search settings show Existing files collapsed with 48 left." caption="The remaining count stays visible when you close Existing files. This example uses a simulated queue." />

The progress bars cover every account on the instance:

- **Images and videos**: how many visual search has indexed.
- **Text in images**: how many images PP-OCRv6 has read. Images whose text Tesseract read are drawn as a paler part of the bar, with **N can be read again more accurately** under it.

New uploads are indexed automatically. To include older uploads, choose **Index existing files**. This queues every file that an enabled switch hasn't read yet, including images Tesseract read. Flare indexes them in the background, newest uploads first, one at a time. Files already queued keep their place, so choosing it again is safe. When nothing is left, the card shows **Every file is indexed.**

<Screenshot src="/screenshots/workspace/index-existing.webp" alt="The Search settings show one older image waiting for text extraction and the Index existing files button." caption="Choose Index existing files to include older uploads." />

While files wait, the card shows the work as it happens:

- **Indexing existing files**, with how many files are left, how many Flare finishes a minute (a file to be tried again doesn't count), about how long the rest will take, and a small chart of the last four minutes.
- **The file being read now** in each Flare process, with its account, and the step it is on: **Analyzing image** for visual search, then **Finding text** and **Found N lines**. A file that takes more than a few seconds shows how long it has taken. A process that stops mid-file, in a restart or an update, drops off within 30 seconds.
- **The last few files finished**, under **Just finished**, with how many lines of text each had, how many stills of a video were indexed, or whether it failed. It shows the last five files finished in the past 10 minutes, so it stays for a while after indexing ends.
- **By account**: the accounts the waiting files belong to, most waiting first, with how many of each account's files are waiting and how many failed. It shows ten accounts and counts the rest.

<Screenshot src="/evidence/modern-ocr/backfill-live-dark.webp" alt="Indexing existing files expanded on a phone, showing 48 left, a Pause button, Station map.png in progress, and the last file completed." caption="Simulated indexing activity in the live Settings panel. Open the row for file and account details." />

The card shows file names and accounts only, never what a file contains: no text that was read, and no previews. To look at an account's files, open it in [Users](./users). File names need `content.read` and accounts need `users.read`; without them the card says **An image** or **A video**. With motion reduced in the system settings, the counts change without animating.

The card keeps checking while you have it open, so indexing that another administrator starts shows up without reloading. An image that takes long to read keeps its process waiting for up to 10 minutes, so no other process starts it again; after that it stays counted as left and finishes in the background. A file that was being indexed when you chose **Index existing files** goes back in the queue if its text or its picture is still to be done. When the files are already waiting, the button answers **Files are already queued**.

**Pause** takes the waiting files off the queue. The file being read finishes, counting as done if it worked; nothing after it starts. Files already done stay done, so choosing **Index existing files** later continues with the rest.

Turning **Read text in images** or **Visual search** off drops that switch's waiting work within about 15 seconds, including files waiting to be tried again. Indexing that is running does no more of it after the file it is on, and stops waiting on a dropped reading of text within 2 minutes. Files left with nothing to do leave the queue without counting as indexed and keep any failure listed; once everything still switched on works for a file, an earlier failure of the switched-off kind is no longer listed. Uploads already in line to be read when OCR goes off are still read; images uploaded while it is off aren't. Images still waiting for their text when visual search comes back on have their picture looked at too. After turning a switch on, choose **Index existing files**. While indexing is running, the button shows once it finishes; to add the new kind sooner, choose **Pause** and then **Index existing files**.

The queue is kept in the database, so a restart or a new version continues where it stopped: a file that was being read when the process stopped is picked up again within 15 minutes. Several Flare processes sharing a database split the work without reading a file twice. The exception is a file still being read when **Pause** or a switch takes it off the queue: if it is queued again before that reading finishes, another process can read it too, which gives the same text. While a model is downloading, or after its download failed, files waiting for it stay queued, without counting as failures, until the model is there; the other kind of search keeps going. Reading text takes longer than visual search, about 1 to 2 seconds an image, so with both switches on, a large library takes longer: around 20 to 50 images a minute on one core. A re-read that fails keeps the image's earlier text.

When a file can't be indexed, the card lists it under **N files could not be indexed** with its account and the reason, ten at a time, newest first:

- **The file can't be read**, such as an image whose contents aren't JPEG, PNG, WebP, AVIF, GIF or TIFF, an image larger than 64 MB, a damaged image, or a video ffmpeg takes no frames from. The same bytes give the same answer, so Flare doesn't try again on its own.
- **Something else failed**, such as storage not answering or the model process crashing. A text reading after an upload or **Extract text** that fails this way is queued too, while **Read text in images** is on. A failed reading that indexing started is tried again only by indexing, so it stays paused after **Pause**. Flare tries the file again after 15, 30, 45 and 60 minutes; **Just finished** shows it as **Will try again** meanwhile. After 5 failed tries it stops and lists it as failed. If looking at the picture fails, its text is still read, and the other way round; while one part still waits, as for a model, the file stays queued without using up a try, and a failure of the other part is listed as one to be tried again.

If all text readers are busy or the same image failed in the last five minutes, Flare waits without using a retry. The previous failure and retry count stay visible until indexing finishes. A late failure from an older attempt won’t replace a newer success. Under **Just finished**, **Will try again** means another attempt is scheduled, **Paused** means the file left the queue before indexing began, and **Indexing failed** means Flare stopped trying. Check the failed files list or server log for the reason. It can include server paths.

**Index existing files** queues every failed file again with a fresh 5 tries, so after fixing the cause (installing ffmpeg, bringing storage back, replacing a damaged file) choose it once. A failure is removed from the list when the file indexes, and when the file is deleted. The server log has each failure as `Search indexing failed for a file` at `warn` from the `visual-search` component, with the file ID, the try, and the underlying error.

Starting and pausing indexing needs `settings.general` and is recorded in the [Audit log](./audit) as `search_index.queued` or `search_index.cleared`, with the number of files. Seeing the progress, the live view and the number of failed files needs `settings.read`. **By account** and the accounts in the live view also need `users.read`, and file names need `content.read`, the permissions for seeing other accounts and their files elsewhere in Flare; without them the card shows the counts only.

### Credits

The dashboard shows credits as a compact footer line; public pages retain their footer panel. **Show credits footer** controls the instance's Flare credit footer. Share pages can inherit that choice or explicitly show/hide their footer through the appearance studio; shared folders, file password pages, and the not-found page follow the share pages. The studio's footer text is a separate design field.

## Save changes deliberately

Most Settings forms maintain a working copy until you save. Changed fields are marked and can be discarded before saving. The appearance studio has its own **Save draft / Publish appearance** workflow, and Email has dedicated testing, policy review, and save behavior. A saved studio draft does not alter the live site.

When a save fails, Flare shows the server’s reason. If a reverse proxy or sign-in gateway returns a page instead, you’ll see a message such as **Couldn’t save the appearance.** in the appearance studio, **Couldn’t save this role.** in **Roles**, or **Couldn’t update user** in **Users**. Earlier versions showed a script error such as `Unexpected token '<'`.

Environment-managed email controls are read-only in the dashboard. Adjust the deployment override or remove it to restore the saved fallback. [Configuration precedence](/hosting/configuration#how-changes-take-effect) explains the distinction.

## A good first-day checklist

1. Complete [setup](/admin/setup) and keep a working local administrator login.
2. Confirm local persistence or S3 access with an upload/download/delete test.
3. Choose registration and quota policies before inviting users.
4. Set your public domain and verify generated links use it.
5. If enabling email, verify the administrator's recovery address before requiring verification for everyone.
6. Publish an appearance after checking light, dark, mobile, and protected-file previews.
7. Create and restore a [backup](/hosting/maintenance).

## What administration means for privacy

Accounts with `content.read`, including Administrator, can inspect private and password-protected files. Content changes and deletion have separate permissions. File privacy is an application access rule, not encryption that hides bytes from the server operator. When a visitor submits a file password on a share page, it travels in the page's address (`?password=…`), and once accepted, in the addresses of the page's preview and download requests too, so reverse-proxy access logs can record it. Signed-in accounts with `content.read` open protected files without the password form. Grant administrator roles only to people who should control the whole instance.

Every account inherits Everyone and can hold multiple additional roles. Assign narrowly scoped roles for moderation, account support, or appearance design. The [roles guide](/admin/roles) explains additive grants, hierarchy, immediate revocation, and recovery protection. There are no per-user numeric quota overrides or built-in account suspension states.
