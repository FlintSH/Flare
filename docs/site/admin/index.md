---
description: A practical map of Flare's instance settings, administrator responsibilities, and day-to-day controls.
---

# Administer your instance

Flare gives administrators control over who can join, how files are stored, what the site looks like, and how account recovery works. Open the **Admin** menu at the end of the dashboard bar and choose **Settings** for instance-wide choices, **Users** for account management, **Roles** for reusable permission groups, or **Audit log** for instance activity. The menu lists only the pages your roles allow; when they allow just one, that page appears in the bar by itself. Each area and action follows your assigned permissions. Your own upload defaults, tokens, and account preferences remain in **Profile**, in the account menu under your avatar. [Find your way around](/guide/#find-your-way-around) shows both menus.

## Find the right control

| Section                   | What you can do                                                                                                                                                                                     | Detailed guide                                                          |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **Settings → General**    | Turn features off, choose what signed-out visitors see, write Terms, Privacy and Contact pages, enable background image OCR, show credits, export or import settings, inspect the installed version | [General](#general)                                                     |
| **Settings → Access**     | Open/close registration, set the closed-registration message, choose who can invite and member invite limits, configure OIDC, turn the MCP server for AI agents on or off                           | [Users](/admin/users), [SSO](/admin/sso), [Agent access](/admin/agents) |
| **Settings → Storage**    | Select local/S3 storage, set maximum file size, set Everyone's file size and storage limits                                                                                                         | [Storage](/hosting/storage)                                             |
| **Settings → Appearance** | Brand the instance, design light/dark themes and share pages, import/export packs, edit legacy colors/favicon and custom CSS/HTML                                                                   | [Appearance](/admin/appearance)                                         |
| **Settings → Email**      | Configure SMTP, test delivery, enable recovery and verification, inspect the outbox                                                                                                                 | [Email](/admin/email)                                                   |
| **Roles**                 | Create, organize, and combine permission groups; set upload limits per role; delegate account, content, or settings work                                                                            | [Roles and permissions](/admin/roles)                                   |
| **Audit log**             | Search instance events and inspect actors, filenames, processing outcomes, and administrative changes; requires `audit.read`                                                                        | [Audit log](/admin/audit)                                               |
| **Users**                 | Create/edit accounts, change roles, moderate content, remove avatars, inspect email access, review and revoke invite links                                                                          | [Users and roles](/admin/users)                                         |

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

### Features

The **Features** card turns parts of Flare off for the whole instance: **Pastes**, **Short links**, **Folder sharing**, and **Webhooks**. All four start on, and upgrading keeps them on. Turn one off when nobody on the instance uses it, for example short links on a team instance that shares only files.

<Screenshot src="/screenshots/preferences/settings-features.png" alt="The Features card in Settings, General: Pastes, Short links, Folder sharing and Webhooks, each with a switch and a one-line description, Short links and Webhooks off, and a note that saving cancels webhook deliveries not yet sent" caption="Settings → General → Features. The note appears when a save would turn webhooks off." />

While a feature is off, nobody can make anything new with it, administrators included, through the dashboard, the API, or MCP. Its creating controls disappear, and requests answer `403` with `code` `feature_off` (see [errors](/api/endpoint-inventory#feature-off)). Roles keep their permissions, so turning the feature back on restores exactly what each role had.

| Feature            | Off stops                                                         | Keeps working                                                                         |
| ------------------ | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Pastes**         | Creating pastes; the **Paste** page and its places in the menus   | Existing pastes, which are files: their links, the library, editing and deleting them |
| **Short links**    | Creating links and changing where one leads                       | Existing links redirect; the **Links** page lists, shows clicks, and deletes          |
| **Folder sharing** | A new public link for a folder                                    | Existing folder links; their owners can still disable them                            |
| **Webhooks**       | Adding, turning on, testing and retrying webhooks; sending events | The webhook list, with **Pause** and **Delete**, and delivery history                 |

Saving with **Webhooks** off cancels every delivery not yet sent; delivery history shows them as **Cancelled: webhooks turned off**. A delivery already on its way when you save can still arrive. Turning webhooks back on sends new events only: nothing that happened while they were off is replayed, though each cancelled delivery can be sent again with **Retry**. See [webhooks](/api/webhooks#when-webhooks-are-turned-off).

Moderators remove individual pastes, links and shared folders as before; turning a feature off never removes anything.

### Front door

**Signed-out visitors see** decides what someone who opens your instance's address without signing in gets at `/`:

- **Sign-in page**, the default and what every instance showed before this setting existed. `/` sends them to `/auth/login`.
- **Welcome page**: the instance name, logo and tagline from the published [appearance](/admin/appearance#identity), a **Sign in** button, and **Create an account** while [registration](/admin/users#open-or-close-registration) is open. While it is closed, the page shows your closed-registration message instead, or **Registration is closed. Contact your administrator for an account.** when you haven't written one.

Signed-in people still go straight to the dashboard. To see the welcome page yourself, choose **Preview it** under the setting; it opens `/?preview=welcome` in a new tab, which works before you switch and while you're signed in. The page holds nothing a visitor couldn't already see.

<Screenshot src="/screenshots/preferences/settings-front-door.png" alt="The Front door card in Settings, General: Signed-out visitors see, set to Welcome page, with a line saying the welcome page shows the brand and tagline from Appearance and a Preview it link" caption="Settings → General → Front door." />

<Screenshot src="/screenshots/onboarding/welcome-page.png" alt="A welcome page for an instance named Harbor: the flame logo, Harbor, the tagline Screenshots and files for the Harbor crew, Sign in and Create an account buttons, and Terms, Privacy and Contact links at the bottom" caption="The welcome page, with the brand and tagline from the published appearance." />

### Instance pages

**Instance pages** holds your **Terms**, **Privacy** and **Contact** pages, served at `/terms`, `/privacy` and `/contact` to anyone, signed in or not. Write them as plain text, up to 20,000 characters each: a blank line starts a new paragraph, a single line break stays a line break, and web addresses (`https://…`) and email addresses become links. Punctuation right after an address ends the sentence, not the link, except a closing parenthesis the address opened, as in `https://en.wikipedia.org/wiki/Flare_(software)`. There is no other formatting, so nothing you type can change how the page behaves.

A page with no text isn't served (its address answers **404**) and isn't linked. Once one has text:

- The footer on the dashboard, the not-found page and the instance pages lists it, whenever that footer is shown (see [Credits](#credits)).
- The sign-in, registration, password recovery and email verification pages, and the welcome page, list it under their card.
- **Contact** also adds a small **Report** link under every shared file and shared folder, so a visitor can tell you about a file. Share pages link nothing else.

Flare doesn't record whether anyone read or accepted the pages. Clear a page's text to take it down.

<Screenshot src="/screenshots/preferences/settings-instance-pages.png" alt="The Instance pages card: a line explaining plain text, blank lines and links, then Terms, Privacy and Contact text boxes filled with short example text, and under Contact the note Shared files and folders link here as Report" caption="Settings → General → Instance pages." />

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

Turning visual search off stops new indexing and searches by what files show at once, and files waiting only for it leave the queue within about 15 seconds; choose **Index existing files** after turning it back on. The vectors already made stay in the database, so turning it on again needs no new indexing. Deleting a file deletes its vectors.

#### Index existing files

Below the switches, **Existing files** shows how far each enabled kind of search has got, for every account on the instance:

- **Images and videos**: how many visual search has indexed.
- **Text in images**: how many images PP-OCRv6 has read. Images whose text Tesseract read are drawn as a paler part of the bar, with **N can be read again more accurately** under it.

**Index existing files** queues every file that an enabled switch hasn't read yet, including images Tesseract read. Flare indexes them in the background, newest uploads first, one at a time. Files already queued keep their place, so choosing it again is safe. When nothing is left, the card shows **Every file is indexed.**

While files wait, the card shows the work as it happens:

- **Indexing existing files**, with how many files are left, how many Flare finishes a minute (a file to be tried again doesn't count), about how long the rest will take, and a small chart of the last four minutes.
- **The file being read now** in each Flare process, with its account, and the step it is on: **Looking at the picture** for visual search, then **Finding text** and **Found N lines**. A file that takes more than a few seconds shows how long it has taken. A process that stops mid-file, in a restart or an update, drops off within 30 seconds.
- **The last few files finished**, under **Just finished**, with how many lines of text each had, how many stills of a video were indexed, or whether it failed. It shows the last five files finished in the past 10 minutes, so it stays for a while after indexing ends.
- **By account**: the accounts the waiting files belong to, most waiting first, with how many of each account's files are waiting and how many failed. It shows ten accounts and counts the rest.

<Screenshot src="/evidence/modern-ocr/backfill-live-dark.webp" alt="The Search card while indexing: Indexing existing files with 48 left, 32 a minute, about 2 minutes, a small throughput chart and a Pause button; ui-3.webp from Mira Chen being read, Found 13 lines; the Text in images bar at 6 of 55 with 49 that can be read again more accurately; five files under Just finished with their line counts; and By account listing Mira Chen with 32 waiting and Sam Okafor with 17" caption="Indexing existing files in Settings → General. Each file shows its name and account, never its contents." />

The card shows file names and accounts only, never what a file contains: no text that was read, and no previews. To look at an account's files, open it in [Users](./users). File names need `content.read` and accounts need `users.read`; without them the card says **An image** or **A video**. With motion reduced in the system settings, the counts change without animating.

The card keeps checking while you have it open, so indexing that another administrator starts shows up without reloading. An image that takes long to read keeps its process waiting for up to 10 minutes, so no other process starts it again; after that it stays counted as left and finishes in the background. A file that was being indexed when you chose **Index existing files** goes back in the queue if its text or its picture is still to be done. When the files are already waiting, the button answers **Files are already queued**.

**Pause** takes the waiting files off the queue. The file being read finishes, counting as done if it worked; nothing after it starts. Files already done stay done, so choosing **Index existing files** later continues with the rest.

Turning **Read text in images** or **Visual search** off drops that switch's waiting work within about 15 seconds, including files waiting to be tried again. Indexing that is running does no more of it after the file it is on, and stops waiting on a dropped reading of text within 2 minutes. Files left with nothing to do leave the queue without counting as indexed and keep any failure listed; once everything still switched on works for a file, an earlier failure of the switched-off kind is no longer listed. Uploads already in line to be read when OCR goes off are still read; images uploaded while it is off aren't. Images still waiting for their text when visual search comes back on have their picture looked at too. After turning a switch on, choose **Index existing files**. While indexing is running, the button shows once it finishes; to add the new kind sooner, choose **Pause** and then **Index existing files**.

The queue is kept in the database, so a restart or a new version continues where it stopped: a file that was being read when the process stopped is picked up again within 15 minutes. Several Flare processes sharing a database split the work without reading a file twice. The exception is a file still being read when **Pause** or a switch takes it off the queue: if it is queued again before that reading finishes, another process can read it too, which gives the same text. While a model is downloading, or after its download failed, files waiting for it stay queued, without counting as failures, until the model is there; the other kind of search keeps going. Reading text takes longer than visual search, about 1 to 2 seconds an image, so with both switches on, a large library takes longer: around 20 to 50 images a minute on one core. A re-read that fails keeps the image's earlier text.

When a file can't be indexed, the card lists it under **N files could not be indexed** with its account and the reason, ten at a time, newest first:

- **The file can't be read**, such as an image whose contents aren't JPEG, PNG, WebP, AVIF, GIF or TIFF, an image larger than 64 MB, a damaged image, or a video ffmpeg takes no frames from. The same bytes give the same answer, so Flare doesn't try again on its own.
- **Something else failed**, such as storage not answering or the model process crashing. A text reading after an upload or **Extract text** that fails this way is queued too, while **Read text in images** is on. A failed reading that indexing started is tried again only by indexing, so it stays paused after **Pause**. Flare tries the file again after 15, 30, 45 and 60 minutes; **Just finished** shows it as **Will try again** meanwhile. After 5 failed tries it stops and lists it as failed. If looking at the picture fails, its text is still read, and the other way round; while one part still waits, as for a model, the file stays queued without using up a try, and a failure of the other part is listed as one to be tried again.

A file whose text can't be read yet because every place for reading text is taken, as during a burst of uploads, or because the same image failed in the last 5 minutes, waits and is tried again without using up a try; tries it already used, and their reason, stay listed until the whole file is done. If an older try fails after a newer one already finished the file, its failure isn't listed. **Just finished** shows **Will try again**, **Paused**, in plain text, for a file Pause took off the queue before it worked, or **Could not be indexed**, without the reason, which can name paths on the server; the list of failed files and the server log have it.

**Index existing files** queues every failed file again with a fresh 5 tries, so after fixing the cause (installing ffmpeg, bringing storage back, replacing a damaged file) choose it once. A failure is removed from the list when the file indexes, and when the file is deleted. The server log has each failure as `Search indexing failed for a file` at `warn` from the `visual-search` component, with the file ID, the try, and the underlying error.

Starting and pausing indexing needs `settings.general` and is recorded in the [Audit log](./audit) as `search_index.queued` or `search_index.cleared`, with the number of files. Seeing the progress, the live view and the number of failed files needs `settings.read`. **By account** and the accounts in the live view also need `users.read`, and file names need `content.read`, the permissions for seeing other accounts and their files elsewhere in Flare; without them the card shows the counts only.

### Credits

The dashboard shows credits as a compact footer line; public pages retain their footer panel. **Show credits footer** controls the instance's Flare credit footer. Share pages can inherit that choice or explicitly show/hide their footer through the appearance studio; shared folders, file password pages, and the not-found page follow the share pages. The studio's footer text is a separate design field.

### Settings file

Administrators can move settings between instances as one JSON file. **Export** downloads `flare-settings.json` with every setting a settings file can hold:

- Access: **Allow registrations**, the closed-registration message, and the three invite limits for members.
- General: the four [Features](#features), the [front door](#front-door), the three [instance pages](#instance-pages), and the two [Search](#search) switches.
- Storage: the maximum upload size, and Everyone's file size limit, storage limit and [defaults for new uploads](/hosting/storage).

It never holds secrets, storage provider or S3 settings, single sign-on, the MCP server, email, appearance, custom code, roles or accounts. Move appearance with [packs](/admin/appearance) and set the rest up on each instance.

<Screenshot src="/screenshots/preferences/settings-file.png" alt="The Settings file card: a line listing what the file holds, then Export and Import buttons" caption="Settings → General → Settings file, for administrators." />

**Import…** reads a settings file and lists each setting it would change, with the current and new value, before anything is saved. Text such as a page is shown in full, saved text first. Choose **Import** to save them all at once. Settings the file leaves out stay as they are, so a file can hold only the few settings you want to copy. A file with a setting it can't hold, such as `general.storage.provider` or a mistyped `units` inside a size, or a value Settings wouldn't accept, is refused with the setting's name, and nothing is saved. A file that matches the saved settings changes nothing and says **Nothing to import**.

<Screenshot src="/screenshots/preferences/settings-import.png" alt="The Import 4 changes dialog: Active invites per person 5 to 3, Pastes On to Off, and Privacy shown in full, Now empty and After import with two paragraphs, with Cancel and Import buttons" caption="Import lists every change before saving." />

```json
{
  "version": 1,
  "settings": {
    "general": {
      "features": { "pastes": false },
      "storage": { "uploadDefaults": { "visibility": "PRIVATE" } }
    }
  }
}
```

To keep these settings in version control instead, give the file to Flare at startup as a [config file](/hosting/configuration#config-file). Settings a config file holds show a lock and **Set by config file** in their card and can't be changed in Settings, through the API or by an agent until the file stops setting them. Import refuses a file that would change one of them.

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
4. Write a [Contact page](#instance-pages), so shared files carry a **Report** link to you.
5. Set your public domain and verify generated links use it.
6. If enabling email, verify the administrator's recovery address before requiring verification for everyone.
7. Publish an appearance after checking light, dark, mobile, and protected-file previews.
8. Create and restore a [backup](/hosting/maintenance).

## What administration means for privacy

Accounts with `content.read`, including Administrator, can inspect private and password-protected files. Content changes and deletion have separate permissions. File privacy is an application access rule, not encryption that hides bytes from the server operator. When a visitor submits a file password on a share page, it travels in the page's address (`?password=…`), and once accepted, in the addresses of the page's preview and download requests too, so reverse-proxy access logs can record it. Signed-in accounts with `content.read` open protected files without the password form. Grant administrator roles only to people who should control the whole instance.

Every account inherits Everyone and can hold multiple additional roles. Assign narrowly scoped roles for moderation, account support, or appearance design. The [roles guide](/admin/roles) explains additive grants, hierarchy, immediate revocation, and recovery protection. There are no per-user numeric quota overrides or built-in account suspension states.
