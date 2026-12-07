---
title: Plugins
description: Turn on the plugins an administrator offers for your own files, fill in their settings, resume one that paused, see what runs on your files, and suggest a plugin of your own.
---

# Plugins

Plugins are short programs an administrator installs. Some run on everyone's files. Others the administrator offers, and you turn them on for your own files, with your own settings. **Profile → Plugins** shows both. It appears once an administrator has turned a plugin on, or has let you [suggest plugins](#suggest-a-plugin).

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

## Suggest a plugin

If an administrator lets you suggest plugins, **Profile → Plugins** has a **Suggest a plugin** card. You write a plugin, and an administrator reads it, runs its tests, and decides whether to install it. None of its code runs on the server before that.

1. Choose **Write a plugin**. The editor opens with **Not sent** under its title and a small plugin, **Tag documents**, that tags PDFs.
2. Write your plugin, or paste one in. Flare reads it a moment after you stop typing and says **No problems** above it, or marks what's wrong. Choose a problem to go to its line. **Plugin reference**, under the code, is the [same reference](/admin/write-plugins#reference) administrators use. Checks come out of a budget for each minute, which a long plugin spends faster; once it runs out, Flare says **Checked too often. Flare checks it again shortly.** and checks it on its own when the minute is up, so you don't need to change anything.
3. Choose **Send for review**. Flare reads it once more and, if it has no problems, saves it and takes you back to your profile with **Sent for review**. It's listed under **Waiting for review**.

<Screenshot src="/screenshots/plugins/suggest-editor.webp" alt="Suggest a plugin on desktop: a Profile link back, the title Suggest a plugin with Not sent under it and a Send for review button; Code says No problems above the code of Tag receipts, which tags files named like receipts or invoices, with three tests; under the code, Test it on your computer, Download types and Plugin reference" caption="A plugin ready to send, on a disposable demonstration instance." />

::: details The same page on a phone

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/suggest-editor-phone.webp" alt="Suggest a plugin on a phone: the title and Send for review side by side, then the code of Tag receipts under No problems" caption="On a phone, the code scrolls sideways inside the editor." />
</div>
:::

There's no **Try it** here: Flare never runs a suggestion's code for you, not even its tests. To run them, choose **Test it on your computer**, which explains how to [test plugins on your machine](/admin/write-plugins#write-plugins-on-your-machine). **Download types** saves the types for your own editor.

<Screenshot src="/screenshots/plugins/profile-suggestions.webp" alt="Profile, Plugins: Available to you lists Sort screenshots, switched off; under it, the Suggest a plugin card with Write a plugin, and under Waiting for review, Tag receipts 1.0.0, Sent just now, with Edit and Withdraw" caption="A suggestion waiting for an administrator." />

While it waits:

- **Edit** opens it again, with **Waiting for review** under the title. Once you change the code it says **Changed since you sent it · Not sent**, until you choose **Send for review** again. Administrators then see the new version in place of the old one.
- **Withdraw** deletes it, after asking: **Administrators won’t see it anymore, and its code is deleted.**
- Sending a plugin with the same `id` as one you already sent replaces it. You can have up to 20 waiting, each up to 256 KB; past that, Flare says **You have 20 plugins waiting for review. Withdraw some first.**
- A plugin whose `id` matches one that's installed is reviewed as a new version of it, and shows **A new version of** and that plugin's name. You can't open an installed plugin's code to change it.

Administrators see it under **Waiting for review** on **Admin → Plugins**, marked **Suggested by** and your name. What happens next:

- **They install it.** It leaves your list. A new plugin you suggested starts out running only for [people who turn it on](#turn-a-plugin-on), unless the administrator chooses everyone, so once they turn it on, it shows under **Available to you** for you to switch on, or under **Running for everyone**. Its page in **Admin → Plugins** says it was suggested by you.
- **They discard it**, or edit its code into a draft of their own. It leaves your list. Flare doesn't tell you, so ask them if you want to know why.

Only people with the **Suggest plugins** permission (`plugins.suggest`) see the card, and not while plugins are turned off on the server. Agents can't suggest plugins for you; writing plugins with an agent is for administrators. See [roles](/admin/roles#permission-reference).

## If Plugins is missing from your profile

**Plugins** appears only while at least one plugin is on, or while you can suggest plugins. If you expected it:

- No plugin may be on yet. Ask your administrator.
- The server may run with plugins turned off (`FLARE_PLUGINS=off`), which hides the section. See [turn every plugin off](/admin/plugins#turn-every-plugin-off).

Your plugins and suggestions are only changed from the browser: `GET /api/plugins/mine`, `PATCH /api/plugins/mine/{id}`, and the routes that save and withdraw a suggestion take a browser session, not an API token or an agent. See the [endpoint inventory](/api/endpoint-inventory).
