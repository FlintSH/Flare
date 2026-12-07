---
title: Plugins
description: Turn on the plugins an administrator offers for your own files, fill in their settings, resume one that paused, and see what runs on your files.
---

# Plugins

Plugins are short programs an administrator installs. Some run on everyone's files. Others the administrator offers, and you turn them on for your own files, with your own settings. **Profile → Plugins** shows both. It appears once an administrator has turned a plugin on.

<Screenshot src="/screenshots/plugins/profile-plugins.webp" alt="Profile, Plugins: under Available to you, Post to Discord switched on, with its description, the line Runs after your new files are ready and when you pick Post to Discord. Can send their details to discord.com and copy text for you or show you a message., its Discord webhook URL shown as Saved and Only images on; Sort screenshots switched off, which runs before your uploads are saved and can rename, tag and move them; under Running for everyone, Block file types, which runs before your uploads are saved and can refuse an upload" caption="One plugin you turned on with your own webhook, one you haven't, and one that runs for everyone, on a disposable demonstration instance." />

::: details The same page on a phone

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/profile-plugins-phone.webp" alt="Profile, Plugins on a phone: the section menu at the top, then Post to Discord with its switch beside its name, its description and what it does to your files, then its saved webhook and Only images, then Sort screenshots" caption="On a phone, each switch stays beside its plugin's name." />
</div>
:::

## Turn a plugin on

1. Open **Profile → Plugins**.
2. Under **Available to you**, read what the plugin does to your files. The line under its description comes from what the administrator allowed it to do, not from the plugin's author, for example **Runs before your uploads are saved. Can rename, tag and move them.**
3. Switch it on. If it needs a setting first, such as a Discord webhook URL, its settings open with **Not on yet** and **Fill in Discord webhook URL to turn it on.** Fill it in and choose **Turn on**.

It runs from then on: on your new uploads, on your new files in the background, or as actions in your [file menus](./library#actions-from-plugins), depending on the plugin. Files you uploaded before aren't changed.

To change a setting, edit it and choose **Save**, or **Undo**. A secret, such as a webhook URL, shows **Saved** once it's saved and is never shown again, to you or anyone else; type a new one to replace it. A secret must be an `https://` address on one of the websites the plugin names, or Flare says which website it can't be.

Switch a plugin off to stop it. Runs still waiting for your files are skipped, and your settings are kept for when you turn it on again.

When you turn a plugin on or off or save its settings, the [audit log](/admin/audit#plugins) records it with the names of the settings you changed, never their values.

## When a plugin stops working for you

A plugin that keeps failing on your files stops trying, for you only. It keeps running for everyone else.

| What failed 10 times in a row | What you see                                                                                                      | What to do                                                                                                                                                    |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Checks of your uploads        | **Its last 10 checks of your uploads failed. They’re still saved, without its changes, until it works again.**    | Nothing: it keeps checking, and stops saying so once a check works.                                                                                           |
| Runs on your new files        | **Paused after its last 10 runs on your files failed.** New files are held until you resume it, for up to 7 days. | Fix the cause, such as a deleted webhook, by typing a new value. Then choose **Resume**, which saves it and runs the held files, or **Resume and skip them**. |
| Its actions                   | **Its actions failed 10 times in a row, so they’re left out of your file menus until you resume them.**           | Choose **Resume** to put them back.                                                                                                                           |

The plugin's page tells administrators how many people it's paused or failing for, but not who, and doesn't email them.

## Running for everyone

**Running for everyone** lists the plugins that run on every account's files, each with what it does to yours. They have no switch: only an administrator can turn them off.

## What administrators see

Administrators see how many people have each plugin on, and for how many it's paused or failing. They never see your settings and can't change them. Each plugin's Activity lists its runs on your files by file name: administrators see that a run happened and what kind of change it made, and only you see the names it chose and what it logged. See [what Activity shows to whom](/admin/plugins#what-activity-shows-to-whom).

## When a plugin changes

- **The administrator updates it.** Your settings carry over. If the new version can send to a website the old one couldn't, your saved secrets are cleared, since you weren't asked. If it then needs a setting you haven't filled in, it turns off for you until you fill it in and turn it on again.
- **The administrator makes it run for everyone.** It runs on every account's files with the administrator's settings, and moves to **Running for everyone**. Your settings are kept in case it's offered again.
- **The administrator turns it off or removes it.** It leaves your profile. Removing it deletes your settings too.

## If Plugins is missing from your profile

**Plugins** appears only while at least one plugin is on. If you expected one:

- No plugin may be on yet. Ask your administrator.
- The server may run with plugins turned off (`FLARE_PLUGINS=off`), which hides the section. See [turn every plugin off](/admin/plugins#turn-every-plugin-off).

Your plugins are only changed from the browser: `GET /api/plugins/mine` and `PATCH /api/plugins/mine/{id}` take a browser session, not an API token or an agent. See the [endpoint inventory](/api/endpoint-inventory).
