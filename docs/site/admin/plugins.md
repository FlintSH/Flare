---
title: Plugins
description: Install plugins that check uploads before Flare saves them, act on new files afterwards, or add actions to file menus, from Flare, a link or a file, then set them up, update them, put them in order, and see what they did.
---

# Plugins

A plugin is a short program that runs on people's files, in a sandbox on your server: for every account, or only for the people who [turn it on](#who-a-plugin-runs-for) in their profile. It can do three things, depending on how it was written:

- **Check each upload before Flare saves it.** It can sort the upload into a folder, tag it, rename it, make it private, set it to expire, or refuse it with its own message.
- **Act on each new file after it's saved**, in the background. It can tag or move the file, make it private, set it to expire, and send the file's details to the websites it names, such as a Discord channel.
- **Add actions to file menus.** Each person can pick one on their own files, such as **Copy as Markdown** on an image, and gets text to paste or a short message. An action can also send the file to a website the plugin names, such as **Post to Discord**, after asking them. See [actions in file menus](#actions-in-file-menus).

What a plugin may do is fixed when it's installed, and the review shows it first.

Flare comes with four plugins. You can also install one from a link or a file, [write your own](./write-plugins), or install a [draft](#drafts-waiting-for-review) that someone saved for review, that an agent wrote, or that someone [suggested](#suggestions-from-people).

| Plugin               | What it does                                                                                                            | Settings                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Sort screenshots** | Moves files whose names start with `Screenshot`, `Screen Shot` or `CleanShot` into a folder, and tags them `screenshot` | **Folder**, `Screenshots` unless you change it                                              |
| **Block file types** | Refuses uploads whose extension is on its list                                                                          | **Extensions to refuse**, `exe msi bat cmd com scr`; **Message**, what people see           |
| **Post to Discord**  | Posts the link to each new public image in a Discord channel, and lets people post one of their own images after asking | **Discord webhook URL**, required and kept secret; **Only images**, on unless you change it |
| **Copy as Markdown** | Adds **Copy as Markdown** to the menu of each image, which copies a Markdown image of it, ready for a README            | None                                                                                        |

Plugins live in **Admin → Plugins** (`/dashboard/plugins`). The page and everything on it need the `plugins.manage` permission, which only Administrator has until you [give it to a role](./roles#permission-reference). Give it only to people you would trust with the server: a plugin acts on everyone's files.

## Install a plugin

1. Open **Admin → Plugins** and choose **Add plugin**, or **Review** on a plugin under **No plugins yet**.
2. Choose where it comes from:
   - **Link**: paste the link to a plugin's file and choose **Review plugin**. See [from a link](#from-a-link).
   - **Choose a file**, or drop a `.js` or `.ts` file on the dialog, up to 1 MB.
   - **Write one** opens the editor. See [write a plugin](./write-plugins).
   - Under **Comes with Flare**, **Review** on one of Flare's own.
3. Read the review. Under the plugin's name, it says where the plugin came from: **Comes with Flare**, **From raw.githubusercontent.com**, **From a file, tag-documents.ts** or **Written here**. **What it can do** says when the plugin runs and what it sees and can change, in Flare's words, from the permissions the plugin asks for. **Runs for**, at its top, picks [who it runs for](#who-a-plugin-runs-for): **Everyone**, unless you choose **People who turn it on**. Fill in **Settings** if you want something other than the defaults. **Source** shows the plugin's code.
4. Optionally choose **Run tests**. The plugin's own tests run as a simulation, with the settings you entered: nothing is uploaded, changed, saved or sent. Each test shows the upload it tries and what it expects, then a check mark or what the plugin did instead.
5. Choose **Install and turn on**, or **Install off** to set it up first. Flare opens the plugin's page and confirms, for example **Sort screenshots installed**. For a plugin that only acts on new files, it adds **It runs for new files from now on.** Files already in Flare aren't sent to it.

<Screenshot src="/screenshots/plugins/add-plugin.webp" alt="The Add plugin dialog: a Link field with Review plugin, then Choose a file and Write one with the line Or drop a .js or .ts file here. Up to 1 MB., then Comes with Flare listing Sort screenshots and Block file types with Review, Post to Discord marked Installed, and Copy as Markdown with Review" caption="Add plugin, on a disposable demonstration instance." />

<Screenshot src="/screenshots/plugins/review.webp" alt="The review screen for Sort screenshots: What it can do starts with Runs for, set to Everyone, then says it runs before each upload is saved, sees the name, type, size, folder and visibility of every upload, and can rename, tag and move it but not into shared folders; Settings has Folder set to Screenshots; Tests says All 3 passed with Moves a screenshot, Uses the folder you set and Leaves other files alone; a bar at the bottom offers Install off and Install and turn on" caption="The review before installing, after Run tests, on a disposable demonstration instance." />

Installing records `plugin.create` in the [audit log](./audit). A plugin can be installed once, by its ID: **Add plugin** marks one of Flare's that you already have **Installed** and leads to it, and the review of any other says **… is already installed. Update it from its page.** If the plugin changed while you had the review open, for example because its link now has a new version, installing stops with **This plugin changed since you opened it. Review it again.** Choose **Review it again** to read it afresh.

Opening the review runs nothing. **Run tests** runs one plugin's tests at a time for each person, for at most 10 seconds and 50 tests. Flare runs one simulation at a time with up to 8 waiting; past that, it answers **Flare is testing other plugins. Try again in a moment.**

### From a link

Flare's server fetches the link when you choose **Review plugin**, and again when you install, so what you install is what you reviewed. The link must:

- start with `https://` and lead to a public address, not one on your own network;
- have no `?` part and no user name or password. Signed and tokened links carry their secret there; download the file and choose it instead;
- answer within 15 seconds with the plugin's file as text, at most 1 MB.

Flare follows up to 3 redirects, checking each the same way, so raw GitHub and gist links work. It keeps the link on the server, for **Check for update**, and shows only its website, for example **From raw.githubusercontent.com**, or **From gist.github.com via gist.githubusercontent.com** after a redirect. When it can't use a link, it says why under the field, for example **Use a link that starts with https://.**, **example.com answered 404.**, **This plugin is larger than 1 MB.** or **Flare can only fetch plugins from public addresses, and intranet.example isn’t one.**

A plugin's README can link straight to your Flare's install page, with the plugin's link after `#from=`:

```text
https://files.example.com/dashboard/plugins/install#from=https://raw.githubusercontent.com/you/flare-tag-documents/main/tag-documents.ts
```

The **Add plugin** page opens with the link filled in. Nothing is fetched until you choose **Review plugin**, and the part after `#` never reaches Flare's server or its logs.

### When a plugin has problems

A plugin Flare can't read isn't offered for install. Add plugin says **This plugin has problems** and lists them, for example **Line 5: version must look like 1.0.0**. For a file, **Open in editor** opens it in the editor with each problem marked, to fix it there.

### Post to Discord

1. In Discord, open the channel's settings, then **Integrations → Webhooks**. Create a webhook, or open one, and choose **Copy Webhook URL**.
2. In Flare, open **Admin → Plugins → Add plugin**, and **Review** on **Post to Discord**.
3. Paste the URL into **Discord webhook URL**. Turn off **Only images** to post every new public file, not just images.
4. Choose **Install and turn on**.

From then on, each new file that anyone with the link can open is posted to the channel as its link, which Discord shows with Flare's [embed](/guide/embeds). Private files and files with a password aren't posted, since there is no link to share. Mentions in a file name never ping anyone. Activity shows **Sent to discord.com** for each post. Flare needs its public address (`NEXTAUTH_URL`) to build links; without it, nothing is posted.

It also adds **Post to Discord** to the menu of each image, for its owner. That posts the image's share page whatever its visibility, after Flare asks **Post harbour-dawn.png to Discord?** A private file's page still opens only for its owner, and a page with a password asks for it, so posting doesn't change who can open the file. See [actions that send requests](#actions-that-send-requests).

<Screenshot src="/screenshots/plugins/discord-review.webp" alt="The review screen for Post to Discord 1.1.0: What it can do starts with Runs for, set to Everyone; after each new file is ready, in the background, it sees the name, type, size, folder and visibility of each new file and its link if anyone with the link can open it, can send these details to discord.com, and keeps its own data for each person; when someone picks Post to Discord on one of their own images, it sees that file's details, gets its links, even if it's private, but only the page of a file with a password, can send any of this to discord.com, after asking them, and can copy text for them or show them a message; Settings has the Discord webhook URL masked, with Discord's directions under it, and Only images switched on; Tests says All 9 passed, starting with Posts a public image, Skips a private image and Skips an image with a password; a bar at the bottom offers Install off and Install and turn on" caption="Reviewing Post to Discord after Run tests, on a disposable demonstration instance." />

### Secret settings

A setting like **Discord webhook URL** is a secret: a web address that works like a password. Flare keeps it encrypted and shows only **Saved** once it's set. It never appears on the plugin's page, in Activity or in the audit log. To change it, type a new one; to keep it, leave the field as it is. The plugin can send requests to it but can't read it, print it or store it.

A secret must start with `https://`, have no user name, password or port, and be on a website the plugin names. Otherwise saving says why, for example **Discord webhook URL: this plugin can only send to discord.com, not example.com**.

### Actions in file menus

An action is a command a plugin adds to file menus. Once a plugin with one is on, everyone sees it on their own files of the kinds it's for, for example **Copy as Markdown** on images. Nobody sees it on someone else's file, administrators included. How people use them is in [your file library](/guide/library#actions-from-plugins).

With **Copy as Markdown** installed, choosing it on `harbour.png` copies `![harbour.png](https://files.example.com/api/files/alex/harbour.png)`. The link works for whoever can open the file: for a private file, only its owner. A file with a password gets a link to its page instead, `[harbour.png](https://files.example.com/alex/harbour.png)`, which asks for the password. Links start with the address the person opened Flare at. Brackets in a file's name are escaped and parentheses in its link encoded, so the Markdown holds whatever the file is called.

An action runs while the person waits, for at most 30 seconds, and shows them what came of it: **Copied**, the plugin's own short message, or why it didn't work. It can't change the file or keep data, whatever permissions the plugin has, and it sends requests only after asking, as below. Each run is in the plugin's [Activity](#see-what-a-plugin-did).

<Screenshot src="/screenshots/plugins/copy-as-markdown-review.webp" alt="The review for Copy as Markdown, which comes with Flare: What it can do starts with Runs for, set to Everyone, then When someone picks Copy as Markdown on one of their own images, which sees that file’s name, type, size, folder and visibility, gets its links, even if it’s private, but only the page of a file with a password, and can copy text for them or show them a message; Tests says All 3 passed with Copies an image, Copies a private image, which opens only for you, and Copies a link to the page of an image with a password, each with the Markdown it copies; a bar at the bottom offers Install off and Install and turn on" caption="Reviewing Copy as Markdown after Run tests, on a disposable demonstration instance." />

### Actions that send requests

An action of a plugin that names websites in its network list can send requests to them, up to 5 a run, such as **Post to Discord** posting an image's link. The person who picked it decides, so Flare asks them first, every time, in words it makes from the action's title and the plugin's network list:

- **Post harbour-dawn.png to Discord?**
- **It can send this file’s details and link to discord.com.** followed by **Anyone with the link can open and download it.** for a public file without a password, or **Sending the link doesn’t change who can open the file.** for any other.

Nothing runs, and nothing is recorded, until they choose **Post**. **Cancel** sends nothing. What they see is in [your file library](/guide/library#actions-that-send-your-file).

<Screenshot src="/screenshots/plugins/action-question.webp" alt="The Files page dimmed behind a dialog: Post harbour-dawn.png to Discord? It can send this file’s details and link to discord.com. Anyone with the link can open and download it. with Cancel and Post" caption="Flare asks before Post to Discord sends anything, on a disposable demonstration instance." />

Their yes is for what the question was made from: the person, the action, the file and who can open it (its visibility, password and expiry), and the plugin's version and settings. It works once, within 2 minutes; after that, picking **Post** asks again.

- **The file's access changed before they answered:** Flare asks again and says what changed, for example **harbour-dawn.png is now private. Post it to Discord?**, **… now has a password.** or **… no longer has a password.**
- **The plugin was updated, or its settings changed:** Flare answers **Post to Discord was updated. Try again.**, and the next pick asks afresh.
- **Something changed while it ran:** just before each request leaves, Flare checks all of it again, and that the plugin is still on. If anything changed, that request and the rest aren't sent. The person sees **harbour-dawn.png changed. Try again.** or **Post to Discord was updated. Try again.**, and Activity says **Post to Discord stopped: the file or plugin changed after it was confirmed**. This never counts toward a pause.

Requests follow the [background rules](#what-a-plugin-can-do): HTTPS to the exact names listed, never a private or local address, and only the status code comes back. Unlike a background run, an action is never tried again: a website that refuses it, for example with 404, fails the action with **Post to Discord didn’t work.**, and Activity says **Post to Discord failed: discord.com answered 404**.

## Drafts waiting for review

A draft is a plugin, or a new version of one, saved for someone to review instead of installed. People who manage plugins save drafts with **Save draft** in the [editor](./write-plugins#save-a-draft), agents with [Write plugins](./write-plugins#write-plugins-with-an-agent), and people you let suggest plugins with **Send for review** in their profile; see [suggestions from people](#suggestions-from-people). Nothing in a draft runs until someone installs it, and only a person who manages plugins can install one, in the browser.

Drafts appear first on **Admin → Plugins**, under **Waiting for review**, newest first, for everyone who manages plugins. Each row shows the plugin's name, with the version when it would change an installed plugin, and who saved it, for example **Alex Morgan’s agent (Claude Code)**: the account whose agent saved it, then the name the agent gave itself when it connected. When Flare's run of its tests failed, the row says so instead, for example **1 of 3 tests failed**.

To review one:

1. Choose it under **Waiting for review**. Its review is the same as any plugin's: **Update …** with its **Changes** when it changes an installed plugin, otherwise the review before installing.
2. Under the name, the review says who saved it: **Written by Alex Morgan’s agent (Claude Code)**, **Saved by Alex Morgan** for a draft saved in the editor, or **Suggested by Sam Rivera**.
3. **Tests** shows Flare's own run of the plugin's tests, made when it was saved, for example **All 3 passed when it was saved**. An agent can't report results of its own. Choose **Run again** to run them with the settings you entered.
4. Choose **Install and turn on**, **Install off** or, for a new version, **Update**. Installing or updating takes the draft off the list. Or choose **Discard draft**: it goes, and nothing was installed.

To change it first, choose **Edit code**. The editor opens with the draft's code; **Review** from there installs your version, and **Save draft** saves your version for review instead, in both cases taking the original off the list.

If the plugin was updated after the draft was written, the review warns first, for example **Written for 1.0.0. 1.1.0 is installed now, so these changes also undo what changed since.** Read **Changes** before you update. A draft whose code is now the installed version's says **Nothing to update**; discard it. A draft Flare can no longer read, for example after an upgrade that reads plugins more strictly, says **Flare can’t read this draft any more.** with **Edit code**, to fix it in the editor, and **Discard draft**.

Saving a draft records `plugin_draft.upsert`, and discarding one `plugin_draft.deleteMany`. Installing from a draft records `plugin.create` or `plugin.update` as usual. A plugin installed or updated from an agent's draft says **Written by Alex Morgan’s agent (Claude Code)** where others say where they came from. Like one written here, it has nowhere to check for updates. Once someone changes it in the editor, it says **Edited here, based on 1.1.0 from Alex Morgan’s agent (Claude Code)**.

<Screenshot src="/screenshots/plugins/drafts-waiting.webp" alt="Admin Plugins on desktop: the list on the left starts with Waiting for review, holding Tag documents 1.1.0 by Alex Morgan’s agent (Claude Code) and Invoice folder with 1 of 3 tests failed in amber, both with dashed borders; under them, Upload checks, in the order they run, lists 1 Sort screenshots, selected, and 2 Tag documents; the page shows Sort screenshots switched On with its Folder setting, Activity and What it can do" caption="Two drafts an agent saved through the MCP server, above the installed plugins, on a disposable demonstration instance." />

<Screenshot src="/screenshots/plugins/draft-review.webp" alt="The review of a draft: Update Tag documents, Tags PDFs and Word files as documents., 1.0.0 → 1.1.0 · Written by Alex Morgan’s agent (Claude Code), with an Edit code button on the right; What it can do; Tests says All 3 passed when it was saved, with Run again, and lists Tags a PDF, Tags a Word file and Leaves images alone, each checked; Changes says 15 lines added, 3 removed, and shows the version, the description and the list of document types changed; a bar says Update to 1.1.0, Settings and activity are kept., with Discard draft and Update" caption="An agent’s draft of a new version, with Flare’s own run of its tests, on a disposable demonstration instance." />

::: details The review on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/draft-review-phone.webp" alt="The same draft review on a phone: a Plugins back link, Update Tag documents with its description and Written by Alex Morgan’s agent (Claude Code), an Edit code button under it, What it can do, and the bar at the bottom with Update to 1.1.0, Update and Discard draft" caption="On a phone, Edit code sits under the title." />
</div>
:::

### Suggestions from people

Give the **Suggest plugins** permission (`plugins.suggest`) to a role in **Admin → Roles**, and the people with it can write plugins for you to review. No role has it until you give it, Everyone included. They write a plugin under **Suggest a plugin** in **Profile → Plugins** and choose **Send for review**; see [suggest a plugin](/guide/plugins#suggest-a-plugin). They can't install anything, try their code on the server, or edit an installed plugin's code.

A suggestion is a draft like any other, under **Waiting for review**, with these differences:

- **It says Suggested by** and the person's name, in its row and its review.
- **Nothing in it has run.** Flare doesn't run a suggestion's tests when it's sent, so **Tests** says **Runs as a simulation. Nothing is changed.** until you choose **Run tests**. Read **Source** first: the tests run its code in the same sandbox as any plugin's, where nothing is sent or changed.
- **Runs for starts at People who turn it on** for a new plugin, so once installed it runs only for the people who switch it on in their profile, the person who suggested it among them. A required setting can stay empty, since each person fills in their own. Choose **Everyone** to run it on every account's files instead.
- **Edit code** makes your version your own draft. **Save draft** or installing from there takes the suggestion off their list, and the plugin no longer says it was suggested.
- **The person can change it or withdraw it** until you install or discard it. When they send a new version, it takes the old one's place, and a review you have open says **This plugin changed since you opened it. Review it again.** when you install.

Each person can have 20 drafts waiting, suggestions included, one for each plugin `id`, and each suggestion can be up to 256 KB. Since reading code takes the server's time, checks as they type and sends come out of a budget for each minute that a longer plugin spends faster: 120 checks or 20 sends of a plugin up to 16 KB. A suggestion whose `id` matches an installed plugin is reviewed as a new version of it. Installing or discarding it takes it off their list, and Flare doesn't tell them which. Once installed, a plugin says **Suggested by Sam Rivera** where others say where they came from, and **Edited here, based on 1.0.0 from Sam Rivera’s suggestion** after someone changes it in the editor.

<Screenshot src="/screenshots/plugins/suggestion-review.webp" alt="The review of a suggestion: Tag receipts, Tags receipts and invoices so they are easy to find., 1.0.0 · Suggested by Sam Rivera, with Edit code; What it can do starts with Runs for set to People who turn it on, then Before each upload is saved; Tests says All 3 passed after Run tests, listing Tags a receipt, Tags an invoice photo and Leaves other files alone; Source, 31 lines; a bar with Discard draft, Install off and Install and turn on" caption="A suggestion after Run tests, set to run for the people who turn it on, on a disposable demonstration instance." />

## What a plugin can do

A plugin can do only what it was installed with, and the review lists it before you install, under each place it runs:

| Where it runs                                                                  | When                                                                                |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| **Before each upload is saved** (an upload check)                              | While the upload waits. Its answer decides the upload; the uploader sees the result |
| **After each new file is ready, in the background**                            | Seconds after the file is saved, on its own. The uploader never waits for it        |
| **When someone picks Copy as Markdown on one of their own images** (an action) | When a person picks it in a file menu. They wait for its answer                     |

The permissions, and what each lets a plugin do to a file:

| Permission       | Lets the plugin                                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files:organize` | Rename the upload, keeping its extension, before it's saved; tag it, with up to 20 tags; and move it into a folder at the top of the uploader's library, created if it doesn't exist yet |
| `files:share`    | Make the upload private. No plugin can make an upload more public. With `files:organize`, set it to become private after a time, up to 366 days                                          |
| `files:delete`   | With `files:organize`, set it to be deleted after a time, up to 366 days                                                                                                                 |
| `uploads:refuse` | Refuse the upload with its own message, up to 300 characters                                                                                                                             |

Every plugin sees the file's name, type, size, folder and visibility, and whether it has a password. In the background it also gets the file's link when anyone with the link can open it, meaning a public file without a password. An action gets the links of the file it was picked on even when it's private, since only its owner can pick it, but for a file with a password only the link to its page. The review says so: **Gets its links, even if it’s private, but only the page of a file with a password**. No plugin sees the file's contents, its password, the uploader's other files, or anything about other accounts, and no plugin can read the server's files.

A background plugin can also:

- **Send requests to the websites it names**, and no others. The review says, for example, **Can send these details to discord.com**. Requests go over HTTPS to the exact names listed, never to a private or local address, and nothing they answer reaches the plugin except the status code.
- **Keep its own data for each person**, up to 1 MB each, such as a count or the last thing it sent. It sees only the data it kept for the file's owner.

Upload checks can't send requests or keep data. Actions can't keep data or change the file: the permissions apply to hooks only. An action can send requests to the plugin's websites only after the person who picked it says yes, and the review says so: **Can send any of this to discord.com, after asking them**. See [actions that send requests](#actions-that-send-requests). Its other power is what it hands back, **Can copy text for them or show them a message**.

The uploader's role still applies, as it is when the plugin runs. When it doesn't allow something a plugin asked for, the file is saved, or stays, without that change and the plugin's Activity says why:

- **Folders** need `folders.manage`, and a plugin never moves a file into a shared folder: **Not moved: folder is shared**.
- **Tags** need `tags.manage`.
- **In the background**, the file is already saved, so moving or tagging it also needs `files.update`, as it does when the owner does it themselves.
- **An expiry** needs `files.delete` to delete or `files.share` to make private, and applies only to an upload that doesn't already expire.
- **Uploads whose settings were fixed in advance** keep their folder, visibility and expiry through upload checks: an upload URL an [agent](/guide/agents) made, and uploads with a [token bound to an upload profile](/api/authentication#bind-uploads-to-a-profile). Upload checks can still rename, tag or refuse them. Once saved, they are the owner's to change like any file, and a background plugin can change them as the owner could.
- **Files from an archive** keep the archive's folders. Each extracted file is checked on its own, and all of an archive's files share 30 seconds of checking.

A rename changes the file's name, and its link name follows unless [Randomize file URLs](/guide/upload-profiles#account-upload-defaults) gave the upload a random one.

## Put plugins in order

Upload checks run in the order of the list, numbered on each row. Background plugins each run on their own once the file is saved, after every upload check, so their order doesn't matter. A plugin with only actions is listed under **In file menus**, and its actions appear in menus in the order it gives them. Each one sees the upload as the plugins before it left it, so a plugin that renames comes before one that sorts by name. When two plugins set the same thing, the later one wins; tags add up. The first refusal stops the rest.

To change the order, open a plugin, choose **⋯**, then **Move up** or **Move down**. Plugins that run for everyone always come first, before the ones [people turn on](#who-a-plugin-runs-for), so a plugin moves only among its own group.

## Change a plugin's settings

Open the plugin from the list. Change a setting and choose **Save** in the **Unsaved changes** bar, or **Undo**. The next upload uses the saved values. A list, like **Extensions to refuse**, takes its items separated by commas. Emptying a text or folder setting puts back its default.

A plugin with a required setting that's empty can't be turned on: Flare says **Fill in … before turning it on.**

Saving records `plugin.update` with the names of the settings that changed, not their values.

## Who a plugin runs for

A plugin runs for everyone until you change **Runs for** on its page:

- **Everyone**: it runs on every account's files, with the settings on its page.
- **People who turn it on**: it runs only for the people who turn it on in [**Profile → Plugins**](/guide/plugins), on their own files, with their own settings.

To change it, open the plugin, choose the option under **Runs for**, then **Change**. Flare asks first, since the change takes effect at once. You can also choose it in the review before you [install](#install-a-plugin) a plugin.

<Screenshot src="/screenshots/plugins/runs-for.webp" alt="Post to Discord on the Plugins page: Runs for set to People who turn it on, with On for 2 people beside it, and its list row saying On for 2 people; under Upload checks, Block file types is 1 and Sort screenshots is 2, saying Nobody has turned it on yet; under Settings, Each person who turns it on fills in their own. These are used if it runs for everyone again.; What it can do starts with Runs for the people who turn it on, on their own uploads" caption="A plugin that runs only for the people who turn it on, after the checks for everyone, on a disposable demonstration instance." />

While it runs only for the people who turn it on:

- **Nothing runs for anyone until they turn it on.** Runs that were waiting for everyone's files are skipped, and Activity says **Not run: it now runs only for people who turn it on**.
- **Its switch still decides whether it runs at all.** Off, it runs for nobody and profiles don't offer it.
- **Each person fills in its settings, secrets included.** The settings on its page are kept, and used if it runs for everyone again; a required one can stay empty. Administrators never see people's settings, and can't change them.
- **Its row says how many people have it on**, such as **On for 2 people**, and **Runs for** adds how many it's paused or failing for.
- **It runs after the plugins for everyone.** The list puts it after them, and **Move up** and **Move down** move it among the plugins people turn on. Its actions come after theirs in file menus too.
- **Its health is each person's own.** See [for people who turn it on](#for-people-who-turn-it-on).

Changing **Runs for** starts its health afresh, the plugin's and each person's: failure counts go back to zero and a pause ends. Back to **Everyone**, it runs on every account's files with the settings on its page, and needs each required one filled in while it's on. The settings people saved are kept, in case you change it again. Each change records `plugin.update`.

## See what a plugin did

**Activity**, on each plugin's page, lists its recent runs, newest first: what came of each, the file's name and owner, when, and how long it took. Choose **Failed** to see failures only, and **Show older** for more.

| Mark        | Means                                                                                                                                                                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Green       | It changed the file, for example **Moved and tagged**, sent it on, for example **Sent to discord.com**, or an action handed something back or sent, for example **Copy as Markdown: copied text** or **Post to Discord: sent to discord.com and showed a message**                         |
| Grey        | **No change**, or an action with **nothing to show**                                                                                                                                                                                                                                       |
| Blue        | **Refused**                                                                                                                                                                                                                                                                                |
| Red         | **Failed**, with the reason, for example **Failed: ran too long**, **Failed: discord.com answered 404** or, for an action, **Copy as Markdown failed: threw an error** or **Post to Discord stopped: the file or plugin changed after it was confirmed**. The file has none of the changes |
| Yellow      | Skipped: **Not checked: busy** or **Not checked: time limit** for an upload check, saved without it; **Not run: …** in the background                                                                                                                                                      |
| Hollow ring | Not finished: **Waiting**, **Running**, **Retrying in 5 min: discord.com answered 429**, or **Held**                                                                                                                                                                                       |

An action's run names the person who picked it as the owner. A change Flare didn't apply is noted under the run, for example **Not moved: folder is shared** or **Not tagged: the uploader’s role doesn’t allow it**. A background run, or an action that sends, also lists each request it sent, for example `POST discord.com · 204`: the method, the website and its answer, never the address or what was sent.

A background run is skipped as **Not run: the file was deleted** when the file is deleted before or while it runs (this never counts as a failure), **Not run: too many waiting** when the queue is full (see the limits below), **Not run: the plugin was updated** for runs still waiting when an update was applied, and **Not run: skipped while held** or **Not run: held for over 7 days** for held runs.

<Screenshot src="/screenshots/plugins/plugins.webp" alt="Admin Plugins on desktop: the list on the left says Upload checks, in the order they run, with 1 Sort screenshots selected and 2 Block file types; the page shows Sort screenshots switched On, its Folder setting, and Activity with No change for setup.exe by Sam Rivera and harbour-dawn.png by Alex Morgan, then Moved and tagged for a CleanShot by Alex Morgan, opened to Moved to Screenshots, tagged screenshot" caption="A plugin's page. Alex opened a run on their own upload, which shows what the plugin chose." />

::: details The same page on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/plugins-phone.webp" alt="Sort screenshots on a phone: a Plugins back link, the plugin with its switch and menu, its Folder setting, and Activity with its first runs" caption="On a phone, the list and each plugin are separate screens." />
</div>
:::

### What Activity shows to whom

Activity names files and their owners, never their contents. What the plugin chose (the folder and tag names, a new name, its refusal message, the text an action copied or showed) and anything it logged appear only on runs for your own files; open one to see them. On someone else's run you see what kind of change it was, like **Moved and tagged**, and **What it chose and logged is shown only to** the uploader.

Flare keeps each plugin's finished runs for 14 days, and at most its last 500; runs still waiting or held are kept until they finish. Removing a plugin deletes its runs.

## When a plugin fails

A plugin that throws an error, runs too long, uses too much memory or returns something Flare can't use fails that run. A plugin with failures in the last day says so on its row, for example **3 failed today**. Open **Failed** in Activity to see why.

### Upload checks

A failed check leaves the upload as if the plugin weren't there: it's saved, without the plugin's changes. Uploads never wait on a broken plugin. If Flare can't start the sandbox the plugins run in, each check fails with **Failed: the plugin host stopped** and uploads go ahead; Flare tries to start it again 30 seconds later.

After 10 failed checks in a row, the row says **Failing: uploads aren’t being checked** and the page says its last checks failed. The plugin keeps running, so it recovers on its own once it works again. Each check that works, or turning it off and on, starts the count again.

### In the background

A background run that fails for a reason that may pass is tried again, 5 times in all: after 1 minute, 5 minutes, 30 minutes and 2 hours. These are retried: an error the plugin throws, running out of time, a website that doesn't answer, and an answer of 408, 429 or 500 and above. When a website answers 429 with `Retry-After`, Flare waits at least that long, up to 2 hours. Meanwhile Activity says, for example, **Retrying in 10 min: discord.com answered 429**.

These fail at once, since trying again would give the same result: any other 400-range answer, such as **Failed: discord.com answered 404** for a deleted webhook; a request or change Flare refused; and the plugin ending the run itself.

Trying again means a request can repeat. If Flare stops, or a run runs out of time, after the plugin sent its request, the next try sends it again, so a channel can now and then get the same post twice.

After 10 background runs in a row fail for good, Flare pauses the plugin's background part, so a broken webhook doesn't pile up failures:

- The row says **Paused**, and the page says **Paused after its last 10 runs failed.** with **Resume**. Its upload check, if it has one, still runs.
- New files are **Held**: Flare keeps their runs, at most 7 days, until you decide.

Each background run that works, or turning the plugin off and on, starts the count again; turning it off and on doesn't resume a pause. Fix the cause, for example by pasting a new webhook URL in the plugin's settings, then choose **Resume**. Flare asks **Send N held runs?**: choose **Send** to run them now, or **Skip them**.

<Screenshot src="/screenshots/plugins/paused.webp" alt="Post to Discord on the Plugins page: the list on the left, under In the background, marks it Paused; a warning says Paused after its last 10 runs failed. 1 run is held until you resume it, with a Resume button; its settings show the Discord webhook URL as Saved; Activity lists a Held run for low-tide.png, then Failed: discord.com answered 404 for the files before it" caption="A paused plugin, after Discord refused a made-up webhook 10 times. Its Activity shows why it stopped." />

::: details The same page on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/paused-phone.webp" alt="Post to Discord paused, on a phone: a dot on the menu button, a Plugins back link, the plugin with its switch and menu, the warning Paused after its last 10 runs failed. 1 run is held until you resume it. with Resume under it, its settings, and the start of Activity" caption="On a phone, Resume sits under the warning." />
</div>
:::

### Actions

A failed action is never tried again: the person who picked it sees why, and can pick it again.

- **Copy as Markdown didn’t work.** when it threw an error, ran too long, returned something Flare can't use, or a website it sent to refused, for example **Post to Discord didn’t work.** when discord.com answered 404.
- **harbour-dawn.png changed. Try again.** or **Post to Discord was updated. Try again.** when something the person said yes to changed; see [actions that send requests](#actions-that-send-requests).
- The plugin's own words after its title, for example **Copy alt text: Add a description first**, when it ended the run itself with `Fail`.
- **Plugins are busy. Try again.** when Flare is running as many background runs and actions as it can. Background runs always leave one place free for actions, so this is rare. Nothing is recorded.
- **Too many requests** after 30 actions in a minute from one person.

After 10 actions in a row fail with an error, a refused request, running too long or returning something Flare can't use, Flare pauses the plugin's actions, and only them:

- They leave file menus. The row says **Paused**, and the page says **Copy as Markdown is paused after failing 10 times in a row. It’s left out of file menus until you resume it.** with **Resume**. Someone who still has a menu open sees **Copy as Markdown is paused.**
- Its upload check and background part keep running.

A run the plugin ends with `Fail` doesn't count toward the 10: that's the plugin answering, not breaking. Nor does a run Flare stopped because something changed after the yes. Each action that works, or turning the plugin off and on, starts the count again; turning it off and on doesn't resume a pause. Fix the plugin, for example with an [update](#update-a-plugin), then choose **Resume**.

<Screenshot src="/screenshots/plugins/actions-paused.webp" alt="Admin Plugins with Alt text selected under In file menus and marked Paused; a warning says Copy alt text is paused after failing 10 times in a row. It’s left out of file menus until you resume it., with Resume; Activity lists Copy alt text failed: threw an error for harbour-dawn.png by Alex Morgan, again and again" caption="A plugin whose action failed 10 times in a row, with a made-up bug, on a disposable demonstration instance." />

::: details The same page on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/actions-paused-phone.webp" alt="Alt text paused, on a phone: a dot on the menu button, a Plugins back link, the plugin with its switch and menu, the warning Copy alt text is paused after failing 10 times in a row. It’s left out of file menus until you resume it. with Resume under it, and Activity with its failed runs" caption="On a phone, Resume sits under the warning." />
</div>
:::

### For people who turn it on

A plugin that runs only for the [people who turn it on](#who-a-plugin-runs-for) counts failures for each person, the same way as above, and pauses for that person only:

- **Their uploads**: after 10 failed checks in a row, their profile says its last checks of their uploads failed. Their uploads are saved without its changes until it works again.
- **Their new files**: after 10 background runs in a row fail, it pauses for them, and their new files are held. Their profile says so, with **Resume**, which sends the held runs, and **Resume and skip them**.
- **Their actions**: after 10 failures in a row, its actions leave their file menus until they choose **Resume** in their profile.

It keeps running for everyone else. Administrators get no dot and no email: the plugin's row says, for example, **Paused or failing for 1 person**. A person's held runs are theirs to send or skip, so **Send N held runs?** on the plugin's page leaves them out. A pause for a person is recorded as `plugin_user.updateMany` by **System**.

### Who hears about it

When a plugin's upload check starts failing, or its background part or its actions pause, Flare tells everyone who manages plugins:

- **A dot** by **Admin** in the dashboard bar and by **Plugins** in its menu, saying **A plugin needs attention**, until the plugin works again or is resumed.
- **An email**, when [account email](./email#plugin-notices) is on: **Sort screenshots is failing**, **Post to Discord paused itself** or **Copy as Markdown’s actions paused themselves**, with a link to the plugin. Flare sends one per streak, not one per failure.

<Screenshot src="/screenshots/plugins/attention.webp" alt="The dashboard bar with a warning dot on Admin, and the Admin menu open: Users, Roles, Audit log, then Plugins with a dot on its icon and the line A plugin needs attention, then Settings" caption="The dot shows everyone who can manage plugins that one needs them." />

### Limits

| Limit                                            | Upload checks                                             | In the background                                                                                 | Actions                                                                 |
| ------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Processor time for one run                       | 1 second                                                  | 5 seconds                                                                                         | 2 seconds                                                               |
| Time for one run                                 | 10 seconds for all of one file's checks, waiting included | 60 seconds                                                                                        | 30 seconds                                                              |
| Time spent checking all the files of one archive | 30 seconds, not counting the time to save each file       | No limit; each file is its own run                                                                | Not applicable                                                          |
| Memory                                           | 32 MB for the plugin, 48 MB for its whole sandbox         | The same                                                                                          | The same                                                                |
| Running at once, in each Flare process           | 3, with up to 32 waiting; more are **Not checked: busy**  | 3, less one kept for actions; the rest wait in the database                                       | The background's 3; when none is free, **Plugins are busy. Try again.** |
| Waiting runs                                     | None                                                      | 200 for each person, 1,000 for each plugin, 10,000 in all; more are **Not run: too many waiting** | None                                                                    |
| Runs for each person                             | No limit                                                  | No limit                                                                                          | 30 a minute                                                             |
| Requests in one run                              | None                                                      | 20, each up to 256 KB, answered within 15 seconds                                                 | 5, after asking, each as in the background                              |
| Changes to the file in one run                   | Its one answer                                            | 10                                                                                                | None                                                                    |
| Kept data                                        | None                                                      | 1 MB for each person, 100 writes in one run                                                       | None                                                                    |
| What it logs                                     | 200 lines and 64 KB                                       | The same                                                                                          | The same                                                                |
| Its answer                                       | 64 KB                                                     | The same                                                                                          | Text to copy, up to 10,000 characters, or a message, up to 120          |
| Actions in one plugin                            | Not applicable                                            | Not applicable                                                                                    | 5                                                                       |

## Update a plugin

Each update shows you what changes before anything does. Updates come from three places:

- **A plugin that comes with Flare.** When a newer Flare brings a newer copy, its row says **Update available** and its page says **Version 1.1.0 is available.** Choose **Review update**.
- **A plugin from a link.** Choose **⋯ → Check for update**. Flare fetches the link again: if nothing changed it says **… is up to date**, otherwise it opens the update's review. The same works for a plugin that comes with Flare.
- **Your own changes.** Choose **⋯ → Edit code**, change the code in the editor and choose **Review**. See [write a plugin](./write-plugins#edit-an-installed-plugin).

A plugin from a file, or one written or edited here, has nowhere to check: to bring in a new version, open **⋯ → Edit code** and paste it in.

The update's review is titled **Update …** and shows the versions, for example **1.0.0 → 1.1.0 · From raw.githubusercontent.com**:

- When the new version asks for more, a warning says so first, for example **1.1.0 also wants to make files private. 1.0.0 keeps running until you update.** What's new is marked **New** under **What it can do**. A new action counts too: **1.1.0 also wants to add Copy alt text to the file menu.** When it stops running somewhere, the review says so, for example **No longer checks uploads before they’re saved** or **No longer adds Copy as Markdown to the file menu**.
- **Settings to check** lists only the settings this version needs you to look at: ones the installed version didn't have, ones it now requires that have no value, and ones whose saved value it no longer accepts, for example a number above its new maximum, or a secret for a website it no longer sends to. Those start from the default, or empty, and the review names them: **This version doesn’t accept the saved Limit.** Every other setting keeps its value. A plugin that's on can't be updated until each required setting is filled in.
- **Changes** shows the code that changed, with 3 lines around each change. Two versions too different to compare line by line show the new source, and one that differs only in line endings says **Only line endings changed**.
- The bar at the bottom says **Update to 1.1.0** with what happens: **Settings and activity are kept.** (or **Activity and the other settings are kept.** when a saved value starts again), the number of runs still waiting that updating cancels, and, for your own changes to a plugin from a link or from Flare, **It won’t get updates from where it came from any more.** Choose **Update**, or **Not now**.

<Screenshot src="/screenshots/plugins/update-review.webp" alt="The review of an update to Tag documents, 1.0.0 → 1.1.0 · Edited here: a warning says 1.1.0 also wants to make files private. 1.0.0 keeps running until you update.; What it can do marks Can make it private and Can set it to become private later, if it has no expiry as New; Tests lists Tags a PDF and Leaves images alone; Changes says 4 lines added, 4 removed, and shows the version, the permissions, the line that returns the tags and the test's expectation changed, each removed line in red and added line in green; a bar says Update to 1.1.0, Settings and activity are kept., with Not now and Update" caption="Reviewing an edit that also makes PDFs private, on a disposable demonstration instance." />

Updating changes the plugin in place:

- It keeps its place in the order, whether it's on or off, its Activity, and each setting that's still valid. A setting the new version dropped, or whose saved value it no longer accepts, goes back to its default.
- Runs still waiting for the old version are skipped as **Not run: the plugin was updated**, so new code never runs a job the old code was given. A run already in progress finishes with the old code, and if it would be tried again it's skipped the same way. New files go to the new version.
- When a background plugin may now send to a website it couldn't before, what it kept for each person is deleted, so nothing it gathered goes to the new website. If you have a secret saved, such as a webhook URL, the review asks first: **Your saved Discord webhook URL could also be sent to hooks.example.org.** Choose **Keep it** or **Enter a new one**, and type the new one there. A plugin that's on and needs the secret can't be updated without one.
- Its failure counts start again. A paused plugin stays paused until you choose **Resume**.
- For a plugin that runs only for the [people who turn it on](#who-a-plugin-runs-for), the bar also says how many have it on: **2 people have it on, and their settings carry over.** Their settings carry over as yours do. Since only you answer the question about saved secrets, when the new version may send to a new website, each person's saved secrets are cleared, and the bar says so: **Saved secrets are cleared for all of them, since it can send to new websites.** If a setting it requires is then empty for someone, it turns off for them until they fill it in and turn it on again: **It turns off for 1 of them until they fill in a setting it now requires.** A required setting on its own page can stay empty.

Updating records `plugin.update`. If the plugin changed again while you had the review open, for example someone else updated it or changed its settings, updating stops with **This plugin changed since you opened it. Review it again.**

## Turn a plugin off or remove it

The switch on a plugin's page turns it on and off, with no other change. A plugin that's off adds nothing to file menus. **⋯ → Download** saves its source as a `.ts` file. **⋯ → Remove** asks first: the plugin stops running, and its settings, the settings people saved for it, kept data and Activity are deleted, waiting runs included. Files it already changed stay as they are. Drafts of new versions stay under **Waiting for review**, as new plugins. Each change is recorded as `plugin.update` or `plugin.delete`.

Turning a background plugin off holds the runs that were waiting, and new files aren't queued for it while it's off. When you turn it back on, the page asks **Send N held runs?**, as after a pause.

An upload that was being checked when you turned a plugin off or removed it gets none of that plugin's changes and isn't refused by it. The plugins after it still check the upload.

## Turn every plugin off

To stop all plugins without the dashboard, for example while you investigate a problem, set the environment variable `FLARE_PLUGINS=off` and restart Flare. No plugin runs, not even **Run tests**, no new file is queued for a background plugin, and file menus show no actions. Runs already waiting stay waiting and go ahead when plugins run again, and **Admin → Plugins** says **Plugins are off on this server**. You can still look at plugins, change their settings, install them off, turn them off and remove them, but not turn them on. Remove the variable and restart to go back. See [configuration](/hosting/configuration#plugins).

<Screenshot src="/screenshots/plugins/plugins-off.webp" alt="Admin Plugins with a warning above the list: Plugins are off on this server. FLARE_PLUGINS is set to off, so none run and none can be turned on" caption="With FLARE_PLUGINS=off, the page says so above every plugin." />

## In the audit log

Filter **Category** to `plugins` for installs, setting changes, turning on and off, resuming, moves and removals: `plugin.create`, `plugin.update` and `plugin.delete`, attributed to the administrator who made them. Drafts saved and discarded are `plugin_draft.upsert` and `plugin_draft.deleteMany`, attributed to the person who saved or discarded them, suggestions sent and withdrawn included; an agent's save is attributed to the account it acts for, beside its `mcp.save_plugin_draft` call. A pause, of a background part or of actions, is `plugin.updateMany` by **System**. Turning a plugin on or off in **Profile → Plugins**, or saving settings there, is `plugin_user.create` or `plugin_user.update`, attributed to that person, with the names of the settings that changed and never their values; a pause for one person is `plugin_user.updateMany` by **System**. Each time someone picks an action, the request is recorded as `http.post` in the `requests` category, with its route `/api/plugins/[id]/actions/[action]` and whether it worked, never what the action handed back. An action that asks first is two of these: the question, and the yes. The question itself is kept only until it's answered or expires, and isn't audited. A folder or tag a plugin creates, a tag it adds to a file, and a file it makes private or sets to expire are recorded in their usual categories (`folder.create`, `tag.create`, `file_tag.createMany`, `file.update`) with the plugin's ID and name in the details, attributed to the file's owner, and without the folder or tag name. See [audit log](./audit#plugins).

## Upgrading from an earlier version

Upgrading adds the Plugins page and its tables, and changes nothing else: no plugin is installed until someone installs one, and uploads are saved as before. Administrator holds `plugins.manage` from the start. Add it to another role in **Admin → Roles** to delegate plugins.

Plugins installed before background plugins arrived keep working as they were. **Post to Discord** appears under **Add plugin**. A plugin written for a newer Flare can't be installed and says what it needs.

Upgrading to this version adds actions: plugins with `actions` can be installed, **Copy as Markdown** appears under **Add plugin**, and the review lists each action. Plugins already installed have none, so file menus don't change until you install one.

Upgrading to this version also lets actions send requests, after asking. **Post to Discord** 1.1.0 comes with it. Where 1.0.0 is installed, its row says **Update available**, and the update's review says **1.1.0 also wants to add Post to Discord to the file menu. 1.0.0 keeps running until you update.** Nothing changes until you choose **Update**; its webhook and Activity are kept. Plugins whose actions use `fetch`, which earlier versions refused, can now be installed. The upgrade adds a table for questions waiting for an answer, which Flare clears as it goes; see [configuration](/hosting/configuration#plugins).

<Screenshot src="/screenshots/plugins/discord-update-review.webp" alt="Update Post to Discord, 1.0.0 → 1.1.0 · Comes with Flare: a warning says 1.1.0 also wants to add Post to Discord to the file menu. 1.0.0 keeps running until you update.; What it can do lists what it does after each new file is ready, then When someone picks Post to Discord on one of their own images, marked New, with Can send any of this to discord.com, after asking them" caption="The update to Post to Discord 1.1.0, on a disposable demonstration instance." />

Upgrading to this version adds drafts: **Waiting for review** on the Plugins page, **Save draft** in the editor, and the **Write plugins** permission for agents, which only appears where [administration through MCP](./agents#administration-through-mcp) is on. Nothing changes for plugins already installed.

From this version, **Add plugin** also installs from a link or a file, and **⋯** on a plugin adds **Edit code**, and **Check for update** for plugins from a link or from Flare. Plugins installed earlier say **Comes with Flare**, and show **Update available** when a later Flare brings a newer copy. Installing from a link makes Flare's server fetch it; see [configuration](/hosting/configuration#plugins) if your server can only reach some websites.

Upgrading to this version adds **Runs for**. Every plugin already installed runs for everyone, as before, and keeps its settings, health and Activity. People get **Plugins** in their profile once a plugin is on, listing what runs on their files; there is nothing for them to turn on until you set a plugin to run for the [people who turn it on](#who-a-plugin-runs-for). The official image applies one migration, `20261211000000_plugin_people`, which adds the `audience` column to `Plugin`, set to everyone for each installed plugin, and an empty `PluginUser` table; see [configuration](/hosting/configuration#plugins).

Upgrading to this version adds **Suggest plugins** (`plugins.suggest`), which no role holds until you give it to one, and **Runs for** in the review before installing, set to **Everyone** unless you change it. The official image applies one migration, `20261212000000_plugin_suggestions`, which adds the `suggested` column to `PluginDraft`, false for every draft already saved; see [configuration](/hosting/configuration#plugins).
