---
title: Plugins
description: Install plugins that check every upload before Flare saves it, set them up, put them in order, and see what they did.
---

# Plugins

A plugin is a short program that checks each upload before Flare saves it. Depending on what it was allowed at install, it can sort the upload into a folder, tag it, rename it, make it private, set it to expire, or refuse it with its own message. Plugins run for every account's uploads, in a sandbox on your server.

This version installs the plugins that come with Flare:

| Plugin               | What it does                                                                                                            | Settings                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| **Sort screenshots** | Moves files whose names start with `Screenshot`, `Screen Shot` or `CleanShot` into a folder, and tags them `screenshot` | **Folder**, `Screenshots` unless you change it                                    |
| **Block file types** | Refuses uploads whose extension is on its list                                                                          | **Extensions to refuse**, `exe msi bat cmd com scr`; **Message**, what people see |

Plugins live in **Admin → Plugins** (`/dashboard/plugins`). The page and everything on it need the `plugins.manage` permission, which only Administrator has until you [give it to a role](./roles#permission-reference). Give it only to people you would trust with the server: a plugin acts on everyone's uploads.

## Install a plugin

1. Open **Admin → Plugins** and choose **Add plugin**, or **Review** on a plugin under **No plugins yet**.
2. Read the review. **What it can do** says when the plugin runs and what it sees and can change, in Flare's words, from the permissions the plugin asks for. Fill in **Settings** if you want something other than the defaults.
3. Optionally choose **Run tests**. The plugin's own tests run as a simulation, with the settings you entered: nothing is uploaded, changed or saved. Each test shows the upload it tries and what it expects, then a check mark or what the plugin did instead.
4. Choose **Install and turn on**, or **Install off** to set it up first. Flare opens the plugin's page and confirms, for example **Sort screenshots installed**.

<Screenshot src="/screenshots/plugins/review.webp" alt="The review screen for Sort screenshots: What it can do says it runs for everyone's uploads before each upload is saved, sees the name, type, size, folder and visibility of every upload, and can rename, tag and move it but not into shared folders; Settings has Folder set to Screenshots; Tests says All 3 passed with Moves a screenshot, Uses the folder you set and Leaves other files alone; a bar at the bottom offers Install off and Install and turn on" caption="The review before installing, after Run tests, on a disposable demonstration instance." />

Installing records `plugin.create` in the [audit log](./audit). A plugin can be installed once; **Add plugin** marks one you already have **Installed** and leads to it. If Flare was upgraded while you had the review open and the plugin changed, installing stops with **This plugin changed since you opened it. Review it again.**

Opening the review runs nothing. **Run tests** runs one plugin's tests at a time for each person, for at most 10 seconds and 50 tests. Flare runs one simulation at a time with up to 8 waiting; past that, it answers **Flare is testing other plugins. Try again in a moment.**

## What a plugin can do

A plugin can do only what the permissions it was installed with allow, and the review lists them before you install. The permissions, and what each lets a plugin do to an upload:

| Permission       | Lets the plugin                                                                                                                                                       |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files:organize` | Rename the upload, keeping its extension; tag it, with up to 20 tags; and move it into a folder at the top of the uploader's library, created if it doesn't exist yet |
| `files:share`    | Make the upload private. No plugin can make an upload more public. With `files:organize`, set it to become private after a time, up to 366 days                       |
| `files:delete`   | With `files:organize`, set it to be deleted after a time, up to 366 days                                                                                              |
| `uploads:refuse` | Refuse the upload with its own message, up to 300 characters                                                                                                          |

Every plugin sees the upload's name, type, size, folder and visibility, and whether it has a password. No plugin sees the file's contents, its password, the uploader's other files, or anything about other accounts, and no plugin can reach the network or the server's files.

The uploader's role still applies. When it doesn't allow something a plugin asked for, the upload is saved without that change and the plugin's Activity says why:

- **Folders** need `folders.manage`, and a plugin never moves a file into a shared folder: **Not moved: folder is shared**.
- **Tags** need `tags.manage`.
- **An expiry** needs `files.delete` to delete or `files.share` to make private, and applies only to an upload that doesn't already expire.
- **Uploads whose settings were fixed in advance** keep their folder, visibility and expiry: an upload URL an [agent](/guide/agents) made, and uploads with a [token bound to an upload profile](/api/authentication#bind-uploads-to-a-profile). Plugins can still rename, tag or refuse them.
- **Files from an archive** keep the archive's folders. Each extracted file is checked on its own, and all of an archive's files share 30 seconds of checking.

A rename changes the file's name, and its link name follows unless [Randomize file URLs](/guide/upload-profiles#account-upload-defaults) gave the upload a random one.

## Put plugins in order

Upload checks run in the order of the list, numbered on each row. Each one sees the upload as the plugins before it left it, so a plugin that renames comes before one that sorts by name. When two plugins set the same thing, the later one wins; tags add up. The first refusal stops the rest.

To change the order, open a plugin, choose **⋯**, then **Move up** or **Move down**.

## Change a plugin's settings

Open the plugin from the list. Change a setting and choose **Save** in the **Unsaved changes** bar, or **Undo**. The next upload uses the saved values. A list, like **Extensions to refuse**, takes its items separated by commas. Emptying a text or folder setting puts back its default.

A plugin with a required setting that's empty can't be turned on: Flare says **Fill in … before turning it on.**

Saving records `plugin.update` with the names of the settings that changed, not their values.

## See what a plugin did

**Activity**, on each plugin's page, lists its recent runs, newest first: what came of each, the file's name and owner, when, and how long it took. Choose **Failed** to see failures only, and **Show older** for more.

| Mark   | Means                                                                                                                |
| ------ | -------------------------------------------------------------------------------------------------------------------- |
| Green  | It changed the upload, for example **Moved and tagged**                                                              |
| Grey   | **No change**                                                                                                        |
| Blue   | **Refused**                                                                                                          |
| Red    | **Failed**, with the reason, for example **Failed: ran too long**. The upload was saved without the plugin's changes |
| Yellow | **Not checked: busy** or **Not checked: time limit**. The upload was saved without this plugin's check               |

A change Flare didn't apply is noted under the run, for example **Not moved: folder is shared** or **Not tagged: the uploader’s role doesn’t allow it**.

<Screenshot src="/screenshots/plugins/plugins.webp" alt="Admin Plugins on desktop: the list on the left says Upload checks, in the order they run, with 1 Sort screenshots selected and 2 Block file types; the page shows Sort screenshots switched On, its Folder setting, and Activity with No change for setup.exe by Sam Rivera and harbour-dawn.png by Alex Morgan, then Moved and tagged for a CleanShot by Alex Morgan, opened to Moved to Screenshots, tagged screenshot" caption="A plugin's page. Alex opened a run on their own upload, which shows what the plugin chose." />

::: details The same page on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/plugins-phone.webp" alt="Sort screenshots on a phone: a Plugins back link, the plugin with its switch and menu, its Folder setting, and Activity with its first runs" caption="On a phone, the list and each plugin are separate screens." />
</div>
:::

### What Activity shows to whom

Activity names files and their owners, never their contents. What the plugin chose (the folder and tag names, a new name, its refusal message) and anything it logged appear only on runs for your own uploads; open one to see them. On someone else's run you see what kind of change it was, like **Moved and tagged**, and **What it chose and logged is shown only to** the uploader.

Flare keeps each plugin's runs for 14 days, and at most its last 500. Removing a plugin deletes its runs.

## When a plugin fails

A plugin that throws an error, runs too long, uses too much memory or returns something Flare can't use fails that run, and the upload is saved as if the plugin weren't there. Uploads never wait on a broken plugin. If Flare can't start the sandbox the plugins run in, each check fails with **Failed: the plugin host stopped** and uploads go ahead; Flare tries to start it again 30 seconds later.

A plugin with failures in the last day says so on its row, for example **3 failed today**. After 10 failures in a row, the row says **Failing: uploads aren’t being checked** and the page says its last checks failed. Each run that works, or turning it off and on, starts the count again. Open **Failed** in Activity to see why.

Limits on each run:

| Limit                                               | Value                                                    |
| --------------------------------------------------- | -------------------------------------------------------- |
| Processor time for one check                        | 1 second                                                 |
| Time for all of one file's checks, waiting included | 10 seconds                                               |
| Time spent checking all the files of one archive    | 30 seconds, not counting the time to save each file      |
| Memory                                              | 32 MB for the plugin, 48 MB for its whole sandbox        |
| Checks running at once, in each Flare process       | 3, with up to 32 waiting; more are **Not checked: busy** |
| What it logs                                        | 200 lines and 64 KB                                      |
| Its answer                                          | 64 KB                                                    |

## Turn a plugin off or remove it

The switch on a plugin's page turns it on and off, with no other change. **⋯ → Download** saves its source as a `.ts` file. **⋯ → Remove** asks first: the plugin stops checking uploads, and its settings and Activity are deleted. Files it already changed stay as they are. Each change is recorded as `plugin.update` or `plugin.delete`.

An upload that was being checked when you turned a plugin off or removed it gets none of that plugin's changes and isn't refused by it. The plugins after it still check the upload.

## Turn every plugin off

To stop all plugins without the dashboard, for example while you investigate a problem, set the environment variable `FLARE_PLUGINS=off` and restart Flare. No plugin runs, not even **Run tests**, and **Admin → Plugins** says **Plugins are off on this server**. You can still look at plugins, change their settings, install them off, turn them off and remove them, but not turn them on. Remove the variable and restart to go back. See [configuration](/hosting/configuration#plugins).

<Screenshot src="/screenshots/plugins/plugins-off.webp" alt="Admin Plugins with a warning above the list: Plugins are off on this server. FLARE_PLUGINS is set to off, so none run and none can be turned on" caption="With FLARE_PLUGINS=off, the page says so above every plugin." />

## In the audit log

Filter **Category** to `plugins` for installs, setting changes, turning on and off, moves and removals: `plugin.create`, `plugin.update` and `plugin.delete`, attributed to the administrator who made them. A folder or tag a plugin creates, and a tag it adds to a file, are recorded in their usual categories (`folder.create`, `tag.create`, `file_tag.createMany`) with the plugin's ID and name in the details, and without the folder or tag name. See [audit log](./audit#plugins).

## Upgrading from an earlier version

Upgrading adds the Plugins page and two tables, and changes nothing else: no plugin is installed until someone installs one, and uploads are saved as before. Administrator holds `plugins.manage` from the start. Add it to another role in **Admin → Roles** to delegate plugins.
