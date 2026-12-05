---
description: A practical map of Flare's instance settings, administrator responsibilities, and day-to-day controls.
---

# Administer your instance

Flare gives administrators control over who can join, how files are stored, what the site looks like, and how account recovery works. Open the **Admin** menu at the end of the dashboard bar and choose **Settings** for instance-wide choices, **Users** for account management, **Roles** for reusable permission groups, or **Audit log** for instance activity. The menu lists only the pages your roles allow; when they allow just one, that page appears in the bar by itself. Each area and action follows your assigned permissions. Your own upload defaults, tokens, and account preferences remain in **Profile**, in the account menu under your avatar. [Find your way around](/guide/#find-your-way-around) shows both menus.

## Find the right control

| Section                   | What you can do                                                                                                                                                           | Detailed guide                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Settings → General**    | Enable background image OCR, show credits, inspect installed version and update information                                                                               | [General](#general)                                                     |
| **Settings → Access**     | Open/close registration, set the closed-registration message, choose who can invite and member invite limits, configure OIDC, turn the MCP server for AI agents on or off | [Users](/admin/users), [SSO](/admin/sso), [Agent access](/admin/agents) |
| **Settings → Storage**    | Select local/S3 storage, set maximum file size, enable storage quotas                                                                                                     | [Storage](/hosting/storage)                                             |
| **Settings → Appearance** | Brand the instance, design light/dark themes and share pages, import/export packs, edit legacy colors/favicon and custom CSS/HTML                                         | [Appearance](/admin/appearance)                                         |
| **Settings → Email**      | Configure SMTP, test delivery, enable recovery and verification, inspect the outbox                                                                                       | [Email](/admin/email)                                                   |
| **Roles**                 | Create, organize, and combine permission groups; delegate account, content, or settings work                                                                              | [Roles and permissions](/admin/roles)                                   |
| **Audit log**             | Search instance events and inspect actors, filenames, processing outcomes, and administrative changes; requires `audit.read`                                              | [Audit log](/admin/audit)                                               |
| **Users**                 | Create/edit accounts, change roles, moderate content, remove avatars, inspect email access, review and revoke invite links                                                | [Users and roles](/admin/users)                                         |

Settings lives at `/dashboard/settings`; Users at `/dashboard/users`; Roles at `/dashboard/roles`; Audit log at `/dashboard/audit`. Settings links can open a section directly, for example `/dashboard/settings?section=storage`. Older `section=about` links lead to General's instance information; `section=advanced` leads to Appearance's custom styles.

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

Reading instance settings needs `settings.read`; changing General needs `settings.general`. Access, SSO, and the [MCP server](/admin/agents) switch use `settings.security`, while [administration through MCP](/admin/agents#administration-through-mcp) needs Administrator; Storage uses `settings.storage`, Email uses `settings.email`, and instance appearance uses `appearance.manage`. Custom CSS/head HTML requires Administrator because it can execute browser code. Give the read permission alongside the relevant edit permission when delegating dashboard settings work.

### Search

The **Search** card holds two switches that decide what people can search for besides file names, and the progress of indexing existing files.

#### Read text in images {#background-image-ocr}

OCR extracts text from uploaded images so it can be searched and used by OCR-based tag rules. It is enabled by default. Turn off **Read text in images** if you do not need it or want to reduce processing work on a small server.

OCR processing outcomes can be investigated in [Audit log](./audit); the audit details do not include extracted text. Changing this switch does not erase existing OCR text. Upload options can opt individual uploads out of OCR, and extracting text is asynchronous. A successful upload does not mean text recognition is already finished or that the image contains recognizable text.

Images uploaded while OCR was off, or whose text couldn't be read, are read when you choose **Index existing files** (below).

#### Visual search

**Visual search** lets people find images and videos by describing what they show, such as `dog on a beach` or `whiteboard`, even when the file is called `IMG_4102.jpg` and has no text in it. It is off by default. It works alongside OCR and file names, not instead of them: a search matches a file by its name, its text, or what it shows.

It runs inside Flare, on your server. No file or search leaves it, and there is no other service to run. Turning it on and saving downloads the model once: [CLIP ViT-B/32](https://huggingface.co/Xenova/clip-vit-base-patch32) (MIT licence), 156 MB, from Hugging Face, pinned to one revision and checked against its SHA-256 before it is used. The card shows the download while it runs, and its error if it fails; Flare tries again within 15 minutes. Servers without internet access can be given the files instead: see [`FLARE_VISUAL_SEARCH_MODEL_DIR`](/hosting/configuration#core-environment-variables).

Once the model is ready, new images and videos are indexed as they are uploaded, usually within 15 seconds. Flare reads an image once, and up to eight stills spread through a video (about one every ten seconds), so a video is found by any scene in it. SVG images and images over 64 MB are not read. Files uploaded before you turned it on are indexed only when you choose **Index existing files**.

What it costs:

- **Disk:** the 156 MB model, kept in `uploads/.models` (on the Docker volume) so updates don't download it again. About 0.5 KB in the database for each image and 4 KB for each video.
- **CPU:** one core while indexing: 100 to 150 ms an image, reading the file included, and under a second for a short video. Indexing 10,000 images takes roughly 15 to 25 minutes. Reading a search's words takes about 5 ms.
- **Memory:** the model runs in a separate process that Flare starts when there is something to index or search for and stops after 5 idle minutes. While it runs it uses about 350 MB, and the first search after it stops waits 1 to 2 seconds for it to start again. The web server also keeps the vectors of accounts that searched recently, about 0.5 KB an image and 4 KB a video, up to 128 MB in all. An account with more than that (roughly 230,000 images) is read from the database for each search instead.

Visual search understands English descriptions of things, scenes, colours and styles. It is weaker at people's identities, counting, and reading text (that is what OCR is for). It matches by resemblance, so a search can bring up a picture that only looks like what you described; each search shows at most the close matches, and nothing for words that match nothing well. Queries that look like file names or codes, such as `IMG_4102` or `report.pdf`, are matched by name only.

Turning visual search off stops new indexing and searches by what files show at once. The vectors already made stay in the database, so turning it on again needs no new indexing. Deleting a file deletes its vectors.

#### Index existing files

Below the switches, **Existing files** shows how many images and videos visual search has indexed, and how many images OCR has read, for every account on the instance. **Index existing files** queues every file that an enabled switch hasn't read yet. Flare indexes them in the background, newest uploads first, one at a time, and the counts update while it works. Files already queued keep their place, so choosing it again is safe. While files wait, the button becomes **Stop**, which takes the waiting files off the queue; the file being read finishes, and nothing after it starts. Choose **Index existing files** again to continue later.

While files wait, **By account** lists the accounts they belong to, most waiting first, with how many of each account's files are waiting and how many failed. It shows ten accounts and counts the rest.

The queue is kept in the database, so a restart or a new version continues where it stopped: a file that was being read when the process stopped is picked up again within 15 minutes. Several Flare processes sharing a database split the work without reading a file twice. While the model is downloading, or after its download failed, OCR keeps reading text from images; files waiting for visual search stay queued, without counting as failures, until the model is there. Text reading through OCR is slower than visual search, about 1 to 3 seconds an image, so with both switches on, a large library takes longer.

When a file can't be indexed, the card lists it under **N files could not be indexed** with its account and the reason, ten at a time, newest first:

- **The file can't be read**, such as an image whose contents aren't JPEG, PNG, WebP, AVIF, GIF or TIFF, an image larger than 64 MB, a damaged image, or a video ffmpeg takes no frames from. The same bytes give the same answer, so Flare doesn't try again on its own.
- **Something else failed**, such as storage not answering, the model process crashing, or the OCR queue being full. Flare tries the file again after 15, 30, 45 and 60 minutes; the list shows it as **Will try again** meanwhile. After 5 failed tries it stops and lists it as failed.

**Index existing files** queues every failed file again with a fresh 5 tries, so after fixing the cause (installing ffmpeg, bringing storage back, replacing a damaged file) choose it once. A failure is removed from the list when the file indexes, and when the file is deleted. The server log has each failure as `Search indexing failed for a file` at `warn` from the `visual-search` component, with the file ID, the try, and the underlying error.

Starting and stopping indexing needs `settings.general` and is recorded in the [Audit log](./audit) as `search_index.queued` or `search_index.cleared`, with the number of files. Seeing the progress and the number of failed files needs `settings.read`. **By account** also needs `users.read`, and the failed files' names need `content.read`, the permissions for seeing other accounts and their files elsewhere in Flare; without them the card shows the counts only.

### Credits

The dashboard shows credits as a compact footer line; public pages retain their footer panel. **Show credits footer** controls the instance's Flare credit footer. Share pages can inherit that choice or explicitly show/hide their footer through the appearance studio; shared folders, file password pages, and the not-found page follow the share pages. The studio's footer text is a separate design field.

### Version

View the installed version and release channel. Official rolling images include a commit identity and check for newer rolling releases. A custom image needs the corresponding build metadata to show it accurately. Update notices are informational; deploy a new image through your hosting system to upgrade.

## Save changes deliberately

Most Settings forms maintain a working copy until you save. Changed fields are marked and can be discarded before saving. The appearance studio has its own **Save draft / Publish appearance** workflow, and Email has dedicated testing, policy review, and save behavior. A saved studio draft does not alter the live site.

When a save fails, its message gives Flare's reason. If something between your browser and Flare, such as a reverse proxy or a sign-in gateway, answers with its own page instead, the screen shows its usual failure message, for example **Appearance could not be saved.** in the appearance studio, **Could not save this role.** in **Roles**, or **Failed to update user** in **Users**. Earlier versions showed a script error such as `Unexpected token '<'` on those screens.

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
