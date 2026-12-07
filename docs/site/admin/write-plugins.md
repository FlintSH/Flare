---
title: Write a plugin
description: Write a Flare plugin in the editor or with an agent, try it on a sample upload or one of your files, save it as a draft or install it, and share it as a link. With the full reference for plugin files.
---

# Write a plugin

A plugin is one TypeScript or JavaScript file. Write it in Flare's editor, try it on a sample, and install it after the same review as any other [plugin](./plugins). Writing and installing plugins needs `plugins.manage`. People with `plugins.suggest` write them in **Profile → Plugins** instead and send them to you for review, without **Try it**; see [suggest a plugin](/guide/plugins#suggest-a-plugin).

## Your first plugin

1. Open **Admin → Plugins**, choose **Add plugin**, then **Write one**. The editor opens on `/dashboard/plugins/new` with a small plugin, **Tag documents**, that tags PDFs as they're uploaded.
2. Change it, or keep it as it is. Flare reads the code a moment after you stop typing and says **No problems** above it, or what's wrong.
3. Under **Try it**, enter a sample upload, for example `invoice.pdf` with the type `application/pdf`, and choose **Try it** (or press Ctrl+Enter, ⌘+Enter on a Mac). Flare runs the code on the sample, then the plugin's own tests, and shows what would happen: **Done**, **Would be tagged document**, **Tests: all 2 passed**.
4. Choose **Review**. The review lists what the plugin can do, its settings, its tests and its source.
5. Choose **Install and turn on**, or **Install off**.

To finish later, or to leave it for someone else to review, choose **Save draft** instead of **Review**; see [save a draft](#save-a-draft).

<Screenshot src="/screenshots/plugins/editor.webp" alt="The plugin editor on desktop: the title New plugin with Not saved under it, and Save draft and Review buttons; on the left, Code says No problems above the code of Tag documents, with Ctrl+Enter tries it. and Download types and Plugin reference links under the code; on the right, Try it says Before an upload is saved, with Name invoice.pdf, Type application/pdf and MB 1, the line Nothing is changed or sent., a Try it button, and the result: Done with the time it took, Would be tagged document, Tests: all 2 passed" caption="Trying the starting plugin on a sample PDF, on a disposable demonstration instance." />

::: details The editor on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/plugins/editor-phone.webp" alt="The plugin editor on a phone: New plugin with Save draft and Review buttons, then tabs Code and Try it with Try it selected, showing Before an upload is saved, the sample upload invoice.pdf, application/pdf, 1 MB, a Try it button and the result Done, Would be tagged document, Tests: all 2 passed" caption="On a phone, Code and Try it are tabs." />
</div>
:::

Nothing is saved until you install it or choose **Save draft**. Until then, the code lives only in this browser tab: going back from the review to the editor keeps it, and closing or reloading the tab after a change, in the editor or its review, asks first. To keep a copy, install the plugin off, or copy the code somewhere.

## The editor

**Problems.** When Flare can't read the plugin, the line it stopped at is marked and the problems are listed under the code, for example **Line 5: version must look like 1.0.0**. Choose one to go to its line. **Review** waits until there are none. It's the same check every install runs.

**Try it** runs the code as it stands, unsaved, as a simulation:

- **When**, for a plugin with more than one hook or action, picks what runs. **Before an upload is saved** runs `onUpload` on a sample you describe: its name, its type, and its size in MB. **After a file is ready** runs `onFileReady` on **Your file**, one of your 25 newest files, with its real name, type, size, folder and visibility, and its link if it has a public one. **When someone picks Copy as Markdown** runs that action on **Your file**, one of your 25 newest files that it's for, with the links it would get: even a private file's, and only the page of a file with a password.
- **Settings** are the plugin's settings for this run, starting from their defaults. A secret setting stands in as `https://` and the first website in `network`; Try it never uses a saved secret.
- The result says how the run ended (**Done**, **Would refuse it:** and the message, **Would be tried again later**, or **Failed** with the line), what an action would hand back (**Would copy** and the text, **Would show “…”**, or **Hands back nothing**), what it would change, the requests it would send with their method, address and body (a secret's path shows as `/…`), what it logged, and how its own tests went, for example **Tests: all 2 passed**, or **Tests: 3 of 5 passed, 2 not run** when the tests reached their time limit.

Nothing is uploaded, changed, saved or sent: every request gets `200`, an action that would ask first doesn't, and what the plugin keeps lasts only for the run. Try it runs one simulation at a time for each person, like **Run tests**; while Flare is busy with others, it says **Flare is testing other plugins. Try again in a moment.** With `FLARE_PLUGINS=off`, nothing runs.

<Screenshot src="/screenshots/plugins/editor-action.webp" alt="Editing Copy as Markdown: the code on the left with its markdown action; on the right, Try it says When someone picks Copy as Markdown, with Your file set to floor-plan.png, and the result Done, Would copy and the Markdown image link for floor-plan.png, then Tests: all 3 passed" caption="Trying an action on one of your own images. Only files it's for are offered." />

**Plugin reference**, under the code, opens this page for the version of Flare you run. **Download types** saves `flare-plugin.d.ts`, for writing plugins in your own editor; see [write plugins on your machine](#write-plugins-on-your-machine).

## Edit an installed plugin

Open the plugin, choose **⋯ → Edit code**, change it and choose **Review**. The review shows what changed, and applying it updates the plugin in place; see [update a plugin](./plugins#update-a-plugin). A plugin that came from a link or with Flare stops getting updates from there once you edit it. Code you left for a review comes back in the editor only while the plugin is unchanged: once it's updated, **Edit code** opens the new version.

## Save a draft

**Save draft**, beside **Review**, keeps the code under **Waiting for review** on **Admin → Plugins** without installing anything: to finish later, or for someone else who manages plugins to review. Flare reads it first, and when it has problems, marks them in the code and saves nothing. Then it runs the plugin's tests, keeps the results with the draft, and opens the Plugins page with **Draft saved**. When Flare is busy testing other plugins, the draft is saved without them, and the review offers **Run tests**.

- **One draft of each plugin for each person.** Saving a plugin with the same `id` again replaces your earlier draft of it. Other people's drafts of it stay theirs.
- **From Edit code**, the draft is a new version of that plugin. A new plugin's draft whose `id` matches an installed plugin is reviewed as a new version of it.
- **Up to 20 drafts each**: past that, **You have 20 drafts waiting. Install or discard some first.**
- **Unchanged code isn't saved**: saving the installed version's own code says **This is the installed version already. Change something first.**

To pick a draft up again, open it under **Waiting for review** and choose **Edit code**. The editor says **Waiting for review** under the title until you change the code. Saving your changes as a draft, or installing them, takes the draft you started from off the list, unless someone saved it again in the meantime: then theirs stays, beside yours. When that newer save is of your own draft, for example by your agent, **Save draft** stops with **This draft was saved again since you opened it. Open it again to see the new version.** rather than overwrite it. See [drafts waiting for review](./plugins#drafts-waiting-for-review) for the review itself.

## Write plugins with an agent

An agent connected to Flare's [MCP server](/guide/agents) can write a plugin, test it and save it as a draft for you to review. It can't install one, turn one on or change its settings, and it never sees secret settings.

1. An administrator turns on [administration through MCP](./agents#administration-through-mcp). **Write plugins** is one of its permissions.
2. Give the agent **Write plugins**: tick it under **Administration** when you connect the agent with **Custom**, or on a token with **Agent access**. Your role needs `plugins.manage`. As with every administration permission, a connection that holds it ends after 30 days, and a token must expire within 90 days. See [administer the instance](/guide/agents#administer-the-instance).
3. Ask for the plugin you want. For example:

   ```text
   Write a Flare plugin that moves uploads named like invoice-*.pdf into a folder called Invoices
   and tags them invoice. Call plugin_guide first, test it with try_plugin, and save a draft
   when every test passes. Then give me the review link.
   ```

4. Open the link the agent gives you, or **Admin → Plugins**, and choose the draft under **Waiting for review**. The review says who wrote it, for example **Written by Alex Morgan’s agent (Claude Code)**, and shows Flare's own run of its tests.

What the agent does, with the [plugin tools](/api/mcp#plugins):

- `plugin_guide` gives it this page's reference for the Flare you run: the rules, the `flare-plugin` types, the limits and the plugins that come with Flare.
- `check_plugin` reads its code as installing would and answers each problem with its line, and what the review will say the plugin can do. It runs nothing.
- `try_plugin` runs the plugin's tests, and a sample upload, or a hook or action on one of your files, as a simulation, like **Try it** in the editor. Nothing is sent, saved or changed. Trying one of your files also needs **Read files**.
- An agent that can run commands can also run the tests itself with [`npx --no flare-plugin test`](#write-plugins-on-your-machine) before it saves.
- `save_plugin_draft` saves it under **Waiting for review** and answers the review link. Flare runs the tests again as it saves; the review shows that run, not what the agent reported.
- To change or fix an installed plugin, `read_plugin` gives it the plugin's source and settings, without secret values, and `read_plugin_runs` its recent runs, newest first, or only the failed ones. It saves the new version as a draft with the plugin's `plugin_id`.

Review an agent's draft as you would any plugin from someone else: read **What it can do** and the code. Text in file names and in the files an agent read can steer it, so a draft can do more than you asked for. What it may do is fixed when you install it, and only you install it.

## Write plugins on your machine

Write plugins in your own editor, with completion and type errors, and run their tests in a terminal the way **Run tests** does.

**Types.** In the plugin editor, **Download types** saves `flare-plugin.d.ts`, the `flare-plugin` types of the Flare you run. It's the file `GET /api/plugins/types` answers, which needs `plugins.manage` or `plugins.suggest` and a browser session. Put it beside your plugin files with this `tsconfig.json`, and TypeScript, and editors that use it, check `import { definePlugin } from 'flare-plugin'` against it with nothing installed:

```json
{
  "compilerOptions": {
    "target": "es2022",
    "module": "nodenext",
    "strict": true
  }
}
```

Without a `tsconfig.json` they don't read the file, and report `Cannot find module 'flare-plugin'`. Without `target`, they check against old JavaScript and flag `async` and `includes`. The package below has the same types and works with the same `tsconfig.json`; without `module`, TypeScript can't find it.

**Tests.** The `flare-plugin` package runs a plugin's tests with Flare's own code. It isn't on npm yet: build it in a checkout of Flare at the version your server runs, with pnpm, then install it from that folder where you keep your plugins. Running it needs Node.js 22.13 or later.

```sh
cd ~/Flare
pnpm install
pnpm build:plugin-package

cd ~/my-plugins
npm install --save-dev ~/Flare/packages/flare-plugin/dist
npx --no flare-plugin test sort-screenshots.ts
```

`--no` keeps npx from downloading a package of that name from npm when this one isn't installed: Flare doesn't publish one there.

```text
Sort screenshots 1.0.0

  ✓ Moves a screenshot
  ✓ Uses the folder you set
  ✓ Leaves other files alone

Tests: all 3 passed
```

- It reads the plugin as installing does. A problem is printed with its line, such as `tag-documents.ts:7:3: permissions.0: Invalid option: expected one of "files:organize"|"files:share"|"files:delete"|"uploads:refuse"`, and nothing runs.
- Then it runs the [tests](#tests) in the same sandbox as **Run tests**, with the same limits. Nothing is sent, kept or changed: each request gets the status its case names, 200 otherwise, and a secret stands in as `https://` and the first website in `network`. Settings start from their defaults, with each case's own over them.
- A failed case shows what it expected, what the plugin did, and what it logged:

  ```text
    ✗ Tags a PDF
      a.pdf → Tagged document
      Got: Tagged doc
      log: saw a.pdf
    ✓ b.png

  Tests: 1 of 2 failed
  ```

- It exits with `0` when every test passed, `1` when one failed or didn't run in time, or the plugin has a problem, and `2` when it can't read the file or doesn't know the command. `--json` prints the results as **Run tests** answers them in the API, with the plugin's `id`, `name` and `version`.
- The package's version is the Flare version it was built from, and so are its types and checks: a plugin whose `requires.flare` is newer is refused, as that Flare would refuse it.

When its tests pass, bring the plugin into Flare: choose the file under **Add plugin** (see [install a plugin](./plugins#install-a-plugin)), paste it into the editor, or have an agent save it as a draft. Someone who suggests plugins pastes it into **Suggest a plugin** and sends it for review.

## What a plugin looks like

This is **Post to Discord**, which comes with Flare: a background hook that sends each new public image's link to a webhook kept as a secret setting.

```ts
import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Post to Discord',
  version: '1.0.0',
  description: 'Posts a link to each new public image in a Discord channel.',
  icon: 'message-square',
  network: ['discord.com'],
  settings: {
    webhook: {
      type: 'secret',
      label: 'Discord webhook URL',
      help: 'In Discord: Edit Channel › Integrations › Webhooks › Copy Webhook URL.',
      required: true,
    },
    imagesOnly: { type: 'boolean', label: 'Only images', default: true },
  },

  async onFileReady(file, { settings, fetch }) {
    // Private or password-protected: there is no link to post.
    if (!file.url) return
    if (settings.imagesOnly && !file.type.startsWith('image/')) return
    await fetch(settings.webhook, {
      method: 'POST',
      json: { content: file.url, allowed_mentions: { parse: [] } },
    })
  },

  tests: [
    {
      name: 'Posts a public image',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg' },
      expect: { requests: [{ method: 'POST', host: 'discord.com' }] },
    },
    {
      name: 'Tries again when Discord is busy',
      file: { name: 'harbour-dawn.jpg', type: 'image/jpeg' },
      respond: { 'discord.com': 429 },
      expect: { outcome: 'retry' },
    },
  ],
})
```

A plugin file follows these rules:

- It exports the plugin written in place: `export default definePlugin({ ... })`.
- It imports only from `flare-plugin`: `definePlugin`, and `Fail` and `FetchError` for background hooks and actions. Nothing else can be imported or required, and the code has no network, file or process access of its own.
- Everything but the functions is written as literal values: strings, numbers, `true`, `false`, `null`, arrays and objects, with each field written out. Flare reads them without running the code, which is how the review knows what a plugin does before it runs.
- TypeScript may only add types. Use a union of strings instead of an `enum`, and a plain object instead of a `namespace`.
- The whole file is at most 1 MB.

## Reference

### Fields

| Field         | Required | What it is                                                                                                                                                  |
| ------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | Yes      | Shown everywhere the plugin is. Up to 60 characters                                                                                                         |
| `version`     | Yes      | Like `1.0.0`. Raise it when you share a new version: the update review shows the change, for example **1.0.0 → 1.1.0**                                      |
| `id`          | No       | Lowercase letters, numbers and dashes, up to 48. Defaults to one made from the name. Flare installs one plugin with each `id`                               |
| `description` | No       | One line, up to 300 characters                                                                                                                              |
| `author`      | No       | Up to 80 characters                                                                                                                                         |
| `homepage`    | No       | An `https://` link                                                                                                                                          |
| `icon`        | No       | One of the [icons](#icons). A puzzle piece otherwise                                                                                                        |
| `requires`    | No       | The oldest Flare it works with: `{ flare: '3.2' }`                                                                                                          |
| `permissions` | No       | What it may change, from `files:organize`, `files:share`, `files:delete` and `uploads:refuse`; see [what a plugin can do](./plugins#what-a-plugin-can-do)   |
| `network`     | No       | The websites `onFileReady` and actions may send to, by exact name, such as `['discord.com']`. Up to 10, lowercase, with no wildcards, ports or IP addresses |
| `settings`    | No       | The plugin's settings form, up to 20 fields; see [settings](#settings)                                                                                      |
| `onUpload`    | At least | The upload check; see [onUpload](#onupload)                                                                                                                 |
| `onFileReady` | one of   | The background hook; see [onFileReady](#onfileready)                                                                                                        |
| `actions`     | these    | Commands for file menus, up to 5; see [actions](#actions)                                                                                                   |
| `tests`       | No       | Up to 50 sample cases; see [tests](#tests)                                                                                                                  |

### Settings

Each setting has a name of letters, numbers and `_`, starting with a letter, and these fields:

| Field      | What it is                                                          |
| ---------- | ------------------------------------------------------------------- |
| `type`     | One of the types below                                              |
| `label`    | The form label, up to 80 characters                                 |
| `help`     | A line under the field, up to 300 characters                        |
| `required` | `true`: the plugin can't be turned on until the setting has a value |

| Type      | The plugin gets                          | Also takes                       |
| --------- | ---------------------------------------- | -------------------------------- |
| `text`    | A string                                 | `default`, `placeholder`         |
| `number`  | A number                                 | `default`, `min`, `max`          |
| `boolean` | `true` or `false`, shown as a switch     | `default`                        |
| `select`  | One of its options                       | `options` (1 to 50), `default`   |
| `list`    | An array of strings, entered with commas | `default`                        |
| `folder`  | A folder name                            | `default`                        |
| `secret`  | A handle to pass to `fetch` as the URL   | Nothing: a secret has no default |

A setting that isn't filled in and has no default is `undefined`. A `secret` is a URL with a secret in it, such as a webhook: the administrator enters it, Flare keeps it encrypted, and the plugin can only pass it to `fetch` as the whole URL. Logging it prints `[secret webhook]`. Its website must be in `network`. See [secret settings](./plugins#secret-settings).

### onUpload

```ts
onUpload(upload, { settings, log, run, instance }) {
  if (upload.name.endsWith('.exe')) return { refuse: 'Programs can’t be uploaded here.' }
  if (upload.type.startsWith('image/')) return { tags: ['image'] }
}
```

Runs before each upload is saved, while the uploader waits. It gets the upload's `name`, `type` (checked against its contents), `size` in bytes, `folder` (a name, or `null`), `visibility` (`public` or `private`) and `hasPassword`. It can't send requests or keep data between runs.

It returns nothing for no change, or an object with any of:

| Return       | Does                                                                                                                                                    | Needs                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `name`       | Renames the upload; the extension must stay the same                                                                                                    | `files:organize`                                      |
| `tags`       | Adds tags by name, up to 20, creating missing ones                                                                                                      | `files:organize`                                      |
| `folder`     | Puts it in a folder by name at the top of the uploader's library                                                                                        | `files:organize`                                      |
| `expires`    | `{ after, then }`: `after` is like `12h`, `7d` or `2w`, up to 366 days; `then` is `delete` or `private`. Only for an upload that doesn't expire already | `files:organize`, and `files:delete` or `files:share` |
| `visibility` | `'private'`, the only value                                                                                                                             | `files:share`                                         |
| `refuse`     | Refuses the upload: a message up to 300 characters, or `true` for Flare's own                                                                           | `uploads:refuse`                                      |

The uploader's role still applies; see [what a plugin can do](./plugins#what-a-plugin-can-do).

### onFileReady

```ts
async onFileReady(file, { settings, fetch, store, file: current, log, run }) {
  if (!file.url) return
  await fetch(settings.webhook, { method: 'POST', json: { content: file.url } })
  await store.set('sent', ((await store.get('sent')) ?? 0) + 1)
}
```

Runs in the background seconds after each new file is published. It gets what `onUpload` gets, with the file's final name, plus `url` (its share page) and `rawUrl` (its bytes), which are `null` for a private file or one with a password. Besides `settings`, `log`, `run` and `instance`, it gets:

- **`fetch(url, init?)`** sends a request to a website in `network`, over HTTPS. `init` takes `method` (`GET`, `POST`, `PUT`, `PATCH` or `DELETE`), `headers`, and `json` or `body`. It answers `{ status, ok }` only, never the body. A status outside 200 to 299 throws a `FetchError` with its `status`, which retries the run for 408, 429 and 500 and above, and fails it for anything else, unless the plugin catches it. Redirects aren't followed. At most 20 requests a run.
- **`store`** keeps the plugin's own data for the file's owner between runs: `get(key)`, `set(key, value)` with any JSON value, and `delete(key)`. Up to 1 MB for each person. An update that lets the plugin send to a new website clears it.
- **`file.update(change)`** changes the file: `tags`, `folder`, `expires` or `visibility`, as in `onUpload`, but not its name. Up to 10 changes a run.

A run that throws, or runs out of time, is tried again, 5 times in all. Throw `Fail` to end it as failed without trying again: `throw new Fail('No channel set')`. Because a run can repeat, send `run.id` as an idempotency key when a service accepts one; it's the same on every try. See [in the background](./plugins#in-the-background).

### actions

```ts
actions: {
  markdown: {
    title: 'Copy as Markdown',
    icon: 'clipboard-copy',
    for: ['image/*'],
    run: (file) => {
      // Brackets in a file's name would end the Markdown early.
      const name = file.name.replace(/[\\[\]]/g, '\\$&')
      return {
        copy: file.rawUrl ? `![${name}](${file.rawUrl})` : `[${name}](${file.url})`,
      }
    },
  },
},
```

Each action has a name, here `markdown`: a lowercase letter, then letters, numbers and dashes, up to 40 characters. Tests name the action by it, and Activity finds the action's title by it, so keep it from one version to the next. A plugin has at most 5.

| Field   | Required | What it is                                                                                                                          |
| ------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `title` | Yes      | The menu item, up to 40 characters                                                                                                  |
| `icon`  | No       | One of the [icons](#icons), shown beside the title. The plugin's own otherwise                                                      |
| `for`   | No       | The files it appears on, 1 to 20 of: a type (`image/png`), a kind of type (`image/*`) or an extension (`.md`). Every file otherwise |
| `run`   | Yes      | `run(file, ctx)`, which runs when someone picks it                                                                                  |

It appears on each person's own files that match `for`, never on anyone else's, and runs while they wait. `file` has what `onUpload` gets, plus `url`, its share page, and `rawUrl`, its contents. Both work for the person who picked it even when the file is private, since they own it. `rawUrl` is `null` for a file with a password, whose link would have to carry it: link to `url`, which asks for the password. Both start with the address the person opened Flare at.

An action can't change the file or keep data. Without `network`, `ctx` has only [what every run gets](#what-every-run-gets). With it, `ctx` also has `fetch`, as in [onFileReady](#onfileready), for at most 5 requests a run:

```ts
actions: {
  post: {
    title: 'Post to Discord',
    for: ['image/*'],
    async run(file, { settings, fetch }) {
      await fetch(settings.webhook, {
        method: 'POST',
        json: { content: file.url, allowed_mentions: { parse: [] } },
      })
      return { toast: 'Posted to Discord' }
    },
  },
},
```

Flare asks the person before every run of an action whose plugin has `network`, in its own words: **Post harbour-dawn.png to Discord?** **It can send this file’s details and link to discord.com.** It puts the file's name after the title's first word and uses that word as the button, so start the title with a verb: `Post to Discord`, `Send to Slack`, `Share on Mastodon`. A request isn't sent if the file's visibility, password or expiry, or the plugin's version or settings, changed since they said yes. A status outside 200 to 299 throws a `FetchError`, which fails the action unless the plugin catches it: actions are never tried again. See [actions that send requests](./plugins#actions-that-send-requests).

An action returns nothing, or one of:

| Return            | Does                                                                   |
| ----------------- | ---------------------------------------------------------------------- |
| `{ copy: text }`  | Copies the text for them, up to 10,000 characters. They see **Copied** |
| `{ toast: text }` | Shows them the message, up to 120 characters                           |

Returning nothing shows **Done**. To tell them why it can't, throw `Fail`: `throw new Fail('Add a description first')` shows **Copy alt text: Add a description first**. Anything else that throws, runs too long or returns something else shows **Copy alt text didn’t work.**, and the reason is in Activity. Ten of those in a row pause the plugin's actions; `Fail` doesn't count toward them. See [when a plugin fails](./plugins#actions).

### What every run gets

| Name       | What it is                                                                                     |
| ---------- | ---------------------------------------------------------------------------------------------- |
| `settings` | The settings, as the administrator filled them in                                              |
| `log(...)` | Writes to the run's log, shown in Activity to the person it ran for. `console.log` is the same |
| `run`      | `{ id, trigger }`, where `trigger` is `upload`, `fileReady` or `action`                        |
| `instance` | `{ url, version }`: this Flare's address, such as `https://files.example.com`, and version     |

### Tests

Tests are sample cases the plugin carries with it. They run as simulations under **Run tests** on the review, and after each **Try it**, so whoever installs the plugin can see it works.

```ts
tests: [
  {
    name: 'Moves a screenshot',
    upload: { name: 'Screenshot 2026-12-06.png', type: 'image/png' },
    expect: { changes: { folder: 'Screenshots', tags: ['screenshot'] } },
  },
  {
    name: 'Uses the folder you set',
    upload: { name: 'CleanShot 2026-12-06.png', type: 'image/png' },
    settings: { folder: 'Captures' },
    expect: { changes: { folder: 'Captures', tags: ['screenshot'] } },
  },
  { upload: { name: 'invoice.pdf', type: 'application/pdf' }, expect: null },
]
```

- An `upload` case runs `onUpload`. Its sample has `name` and `type`, and optionally `size` (1,024 bytes otherwise), `folder`, `visibility` and `hasPassword`. `expect` is `null` for no change, `{ changes }`, or `{ refuse }`.
- A `file` case runs `onFileReady` on a sample file with the same fields. `respond` sets the status each website answers, such as `{ 'discord.com': 429 }`, 200 otherwise. `expect` is `null` for nothing sent and no change, or any of `requests` (each `{ method, host }`), `changes` and `outcome` (`done`, `retry` or `failed`).
- An `action` case runs the action of that name on a sample `file` with the same fields. Its links are made up, so a case can expect them exactly: `https://flare.example/test/` and the file's name for `url`, and the same with `/raw` for `rawUrl`. `respond` works as for a `file` case, and nothing is asked or sent. `expect` is `null` for nothing handed back and nothing sent, or any of `result` (`{ copy }` or `{ toast }`, compared exactly), `requests` and `outcome` (`done` or `failed`).

  ```ts
  {
    name: 'Copies a link to the page of an image with a password',
    action: 'markdown',
    file: { name: 'draft-cover.png', type: 'image/png', hasPassword: true },
    expect: { result: { copy: '[draft-cover.png](https://flare.example/test/draft-cover.png)' } },
  }
  ```

- `settings` sets values for the case, over the defaults. A secret is given as its URL, or stands in as `https://` and the first website in `network`.
- `name` is shown in the results; the sample's name otherwise.
- `instance.url` is `https://flare.example` in a test, like the sample links, so a test passes the same on every Flare and [on your machine](#write-plugins-on-your-machine).

All of a plugin's tests run within 10 seconds.

### Icons

`puzzle`, `folder`, `folder-input`, `folder-tree`, `tag`, `tags`, `image`, `images`, `camera`, `film`, `music`, `file`, `file-text`, `file-code`, `file-archive`, `files`, `shield`, `shield-check`, `shield-alert`, `ban`, `lock`, `eye-off`, `clock`, `timer`, `calendar`, `trash`, `send`, `share`, `link`, `globe`, `bell`, `message-square`, `mail`, `webhook`, `clipboard-copy`, `copy`, `sparkles`, `wand`, `zap`, `bot`, `scan`, `search`, `filter`, `sort`, `archive`, `box`, `database`, `cloud`, `upload`, `download`, `hash`, `type`, `pen`, `palette`, `star`, `heart`, `flag`, `bookmark`, `check`, `list`, `layers`, `workflow`, `monitor`, `code`.

### Limits

A run has the [limits](./plugins#limits) of where it runs: for example 1 second of processor time for an upload check, 5 for a background run and 2 for an action, and 32 MB of memory.

## Share a plugin

1. Put the plugin's file at an `https://` link anyone can open, such as a file in a public GitHub repository opened as **Raw**. **⋯ → Download** on an installed plugin saves its source.
2. Others install it from **Add plugin** by pasting the link; see [install from a link](./plugins#from-a-link). A link with `?` in it isn't accepted, since signed and tokened links carry their secret there.
3. To let people install it in one step, link to their Flare's install page with your link after `#from=`, for example in a README:

   ```text
   https://files.example.com/dashboard/plugins/install#from=https://raw.githubusercontent.com/you/flare-tag-documents/main/tag-documents.ts
   ```

   Flare fills in the link and fetches nothing until they choose **Review plugin**.

To share a new version, raise `version` and replace the file at the same link. Each Flare that installed it finds the new version with **⋯ → Check for update** and shows the changes before applying them.

Keep secrets out of the file: anyone with the link can read it. Ask for a webhook or key with a `secret` setting instead.
