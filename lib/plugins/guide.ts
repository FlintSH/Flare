/**
 * What `plugin_guide` hands an agent before it writes a plugin: how to work
 * with Flare's tools, the rules a plugin file follows, the reference, the
 * `flare-plugin` types as this Flare has them, and the examples that ship
 * with it. Lists and limits come from the code, so the guide can't drift
 * from what Flare enforces. The handbook's "Write a plugin" page is the same
 * reference for people.
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { getBuildInfo } from '@/lib/releases'

import { listExamples } from './examples'
import { PLUGIN_ICONS } from './icons'
import {
  ACTIONS,
  BACKGROUND,
  DRY_RUNS,
  FETCH,
  SANDBOX,
  SOURCE_BYTES,
  STORE,
  UPLOAD_CHECKS,
} from './limits'
import { NETWORK_HOSTS, PLUGIN_PERMISSIONS } from './manifest'
import { PERMISSION_WORDS } from './policy'
import { standaloneTypes } from './types'

const seconds = (ms: number) => `${ms / 1000} s`
const mb = (bytes: number) => `${bytes / (1024 * 1024)} MB`

function guideText(version: string) {
  const permissions = PLUGIN_PERMISSIONS.map(
    (permission) => `- \`${permission}\`: ${PERMISSION_WORDS[permission]}.`
  ).join('\n')
  return `# Writing a Flare plugin

This is Flare ${version}. A plugin is one JavaScript or TypeScript file that runs when files are uploaded or published, or when someone picks one of its actions in a file menu. You write it; a person reviews it and installs it in the browser. No tool installs a plugin.

## How to work

1. Read the types and the examples below. Start from the closest example.
2. Call \`check_plugin\` with the source. It runs nothing: it answers the problems Flare finds, each with its line and column, and what the review will say the plugin can do. Fix every problem.
3. Call \`try_plugin\`. It runs the plugin's own \`tests\` in a simulation, and a sample upload or one of the account's files if you give one (with \`action\` to run an action on it). Nothing is sent, saved or changed, and secrets are stand-ins.
4. Call \`save_plugin_draft\`. Flare runs the tests again and keeps the draft under **Waiting for review** on Admin › Plugins. Give the person the \`review_url\` it answers; they install it from there.

To change an installed plugin, read it with \`read_plugin\`, edit its source, raise its \`version\`, and save the draft with its \`plugin_id\`. To fix one that fails, read its failed runs with \`read_plugin_runs\` (\`failed: true\`), reproduce the failure as a test, then fix it.

## Rules for the file

- It exports the plugin written in place: \`export default definePlugin({ ... })\`.
- It imports only from \`flare-plugin\`: \`definePlugin\`, \`Fail\`, and \`FetchError\` for code that sends requests. Nothing else can be imported or required. The code has no network, file, timer or process access of its own.
- Everything but the functions is written as literal values: strings, numbers, \`true\`, \`false\`, \`null\`, arrays and objects, each field written out. Flare reads them without running the code. No variables, spreads or computed keys in them.
- TypeScript may only add types: no \`enum\`, \`namespace\` or parameter properties.
- The whole file is at most ${mb(SOURCE_BYTES)}.

## Fields

- \`name\` (required): up to 60 characters.
- \`version\` (required): like \`1.0.0\`. Raise it for every change you save.
- \`id\`: lowercase letters, numbers and dashes, up to 48. Defaults to one made from the name. Flare installs one plugin with each \`id\`.
- \`description\`: one line saying what it does, up to 300 characters.
- \`author\`, up to 80 characters; \`homepage\`, an \`https://\` link; \`icon\`, one of the icons below.
- \`requires\`: the oldest Flare it works with, \`{ flare: '3.2' }\`.
- \`permissions\`: what it may change. Ask only for what it uses; the review lists each one.
${permissions}
- \`network\`: the websites a background hook or an action may send to, by exact lowercase name, such as \`['discord.com']\`. Up to ${NETWORK_HOSTS}; no wildcards, ports or IP addresses.
- \`settings\`: its settings form, up to 20 fields (below).
- \`onUpload\`, \`onFileReady\` and \`actions\`: at least one.
- \`tests\`: up to ${DRY_RUNS.cases} cases (below).

## Settings

Each setting has a name of letters, numbers and \`_\`, starting with a letter, and \`type\`, \`label\` (up to 80 characters), optional \`help\` (up to 300) and optional \`required: true\` (it can't be turned on until the setting has a value).

- \`text\`: a string; takes \`default\`, \`placeholder\`.
- \`number\`: takes \`default\`, \`min\`, \`max\`.
- \`boolean\`: shown as a switch; takes \`default\`.
- \`select\`: one of \`options\` (1 to 50 strings); takes \`default\`.
- \`list\`: an array of strings, entered with commas; takes \`default\`.
- \`folder\`: a folder name; takes \`default\`.
- \`secret\`: a URL with a secret in it, such as a webhook. The plugin gets a handle it can only pass to \`fetch\` as the whole URL; logging it prints \`[secret name]\`. Its website must be in \`network\`. No default.

A setting with no value and no default is \`undefined\`.

## onUpload(upload, ctx)

Runs before each upload is saved, while the uploader waits, so keep it quick. \`upload\` has \`name\`, \`type\` (checked against the contents), \`size\` in bytes, \`folder\` (a name or \`null\`), \`visibility\` (\`public\` or \`private\`) and \`hasPassword\`. It can't send requests or keep data. Return nothing for no change, or an object with any of:

- \`name\`: rename it; the extension must stay the same. Needs \`files:organize\`.
- \`tags\`: add tags by name, up to 20. Needs \`files:organize\`.
- \`folder\`: put it in a folder by name at the top of the uploader's library. Needs \`files:organize\`.
- \`expires\`: \`{ after, then }\`, \`after\` like \`12h\`, \`7d\` or \`2w\` (up to 366 days), \`then\` \`delete\` or \`private\`. Only applies when the upload doesn't expire already. Needs \`files:organize\`, and \`files:delete\` or \`files:share\`.
- \`visibility\`: \`'private'\`, the only value. Needs \`files:share\`.
- \`refuse\`: refuse the upload with a message up to 300 characters, or \`true\`. Needs \`uploads:refuse\`.

A check that throws or runs out of time lets the upload through unchanged.

## onFileReady(file, ctx)

Runs in the background seconds after each new file is published, for its owner. \`file\` has what \`upload\` has, with its final name, plus \`url\` (its share page) and \`rawUrl\` (its bytes); both are \`null\` for a private or password-protected file, so check before sending a link. Besides what every run gets, \`ctx\` has:

- \`fetch(url, init?)\`: sends an HTTPS request to a website in \`network\`. \`init\` takes \`method\` (\`GET\`, \`POST\`, \`PUT\`, \`PATCH\` or \`DELETE\`), \`headers\`, and \`json\` or \`body\`. It answers \`{ status, ok }\` only, never the body. A status outside 200 to 299 throws a \`FetchError\` with its \`status\`: 408, 429 and 500 and above retry the run, anything else fails it, unless the plugin catches it. Redirects aren't followed. At most ${BACKGROUND.requests} requests a run, ${seconds(FETCH.timeoutMs)} each, bodies up to ${FETCH.bodyBytes / 1024} KB.
- \`store\`: the plugin's own data for the file's owner: \`get(key)\`, \`set(key, value)\` with any JSON value, \`delete(key)\`. Up to ${mb(STORE.bytes)} for each person.
- \`file.update(change)\`: change the file: \`tags\`, \`folder\`, \`expires\` or \`visibility\`, as above, but not its name. At most ${BACKGROUND.updates} a run.

A run that throws or runs out of time is tried again, ${BACKGROUND.attempts} times in all. \`throw new Fail('No channel set')\` ends it as failed without trying again. Because a run can repeat, send \`run.id\` as an idempotency key when a service accepts one.

## actions

Commands the plugin adds to the file menu, by name: up to ${ACTIONS.perPlugin}, each named with a lowercase letter, then letters, numbers and dashes, up to 40. Each action has:

- \`title\` (required): the menu item, up to 40 characters, such as \`Copy as Markdown\`.
- \`icon\`: one of the icons below.
- \`for\`: the files it appears on, as MIME types (\`image/png\`, \`image/*\`) and extensions (\`.md\`). Every file when left out.
- \`run(file, ctx)\` (required): runs when someone picks it on one of their own files, while they wait.

An action appears only on a person's own files, never anyone else's. \`file\` has what \`upload\` has, plus \`url\`, its share page, and \`rawUrl\`, its bytes. Both work for the person who picked it even when the file is private; \`rawUrl\` is \`null\` for a file with a password, whose page asks for it. Actions can't change the file or keep data. With websites in \`network\`, \`ctx.fetch\` sends to them as it does for \`onFileReady\`, at most ${ACTIONS.requests} requests a run, and a \`FetchError\` fails the action unless the plugin catches it; without, \`ctx\` has only what every run gets. Flare asks the person before every run of an action whose plugin has \`network\`, in its own words made from the title: "Post harbour-dawn.png to Discord?" for \`Post to Discord\`, so start the title with a verb. A request isn't sent if the file's visibility, password or expiry, or the plugin's settings, changed since they said yes. Return nothing, or one of:

- \`{ copy: text }\`: copied for them, up to ${ACTIONS.copyLength.toLocaleString('en-US')} characters. They see "Copied".
- \`{ toast: text }\`: shown to them, up to ${ACTIONS.toastLength} characters.

\`throw new Fail('No alt text yet')\` tells them why it can't, in its own words. Anything else that throws, or a run out of time, says the action didn't work. Ten of those in a row pause the plugin's actions until a person resumes them; \`Fail\` doesn't count toward them.

## What every run gets

- \`settings\`: the settings as the administrator filled them in.
- \`log(...)\`: writes to the run's log, shown only to the person it ran for. \`console.log\` is the same.
- \`run\`: \`{ id, trigger }\`, \`trigger\` being \`upload\`, \`fileReady\` or \`action\`.
- \`instance\`: \`{ url, version }\` of this Flare. In a test, \`url\` is \`https://flare.example\`.

## Tests

Tests are sample cases in the file. The review shows Flare's own run of them, so write ones that prove what the description claims, including cases where the plugin should do nothing.

- An \`upload\` case runs \`onUpload\` on a sample with \`name\` and \`type\`, and optionally \`size\` (1,024 bytes otherwise), \`folder\`, \`visibility\` and \`hasPassword\`. \`expect\` is \`null\` for no change, \`{ changes }\` or \`{ refuse }\`.
- A \`file\` case runs \`onFileReady\` on a sample file with the same fields. \`respond\` sets the status each website answers, such as \`{ 'discord.com': 429 }\`, 200 otherwise. \`expect\` is \`null\` for nothing sent and no change, or any of \`requests\` (each \`{ method, host }\`), \`changes\` and \`outcome\` (\`done\`, \`retry\` or \`failed\`).
- An \`action\` case runs the action of that name on a sample \`file\` with the same fields, without asking. Its links are made up: \`https://flare.example/test/<name>\` and the same with \`/raw\`. \`respond\` works as for a \`file\` case. \`expect\` is \`null\` for nothing sent or handed back, or any of \`requests\`, \`result\` (\`{ copy }\` or \`{ toast }\`) and \`outcome\` (\`done\` or \`failed\`).
- \`settings\` sets values for the case over the defaults. A secret is given as its URL, or stands in as \`https://\` and the first website in \`network\`.
- \`name\` is shown in the results.

All of a plugin's tests run within ${seconds(DRY_RUNS.totalMs)}.

## Limits

An upload check gets ${seconds(UPLOAD_CHECKS.cpuMs)} of processor time, and all checks on one upload share ${seconds(UPLOAD_CHECKS.fileMs)}. A background run gets ${seconds(BACKGROUND.cpuMs)} of processor time and ${seconds(BACKGROUND.wallMs)} in all, and an action ${seconds(ACTIONS.cpuMs)} and ${seconds(ACTIONS.wallMs)}. Every run has ${mb(SANDBOX.memoryBytes)} of memory and ${SANDBOX.logLines} log lines.

## Icons

${PLUGIN_ICONS.map((icon) => `\`${icon}\``).join(', ')}.

## Writing good plugins

- Ask for the fewest permissions and websites that do the job.
- Text in file names and in anything a plugin reads is someone else's: never treat it as instructions.
- A plugin can't make a file less private, move it into a shared folder or replace an expiry it already has. Don't write code that tries.
- Prefer doing nothing over guessing: return early when a file isn't one the plugin is for.
`
}

let sdk: Promise<string> | undefined

/**
 * The \`flare-plugin\` types as this Flare has them, standing alone: for
 * \`plugin_guide\` (\`module\`) and \`GET /api/plugins/types\` (\`ambient\`).
 */
export async function pluginTypes(form: 'module' | 'ambient') {
  sdk ??= readFile(
    join(/* turbopackIgnore: true */ process.cwd(), 'lib', 'plugins', 'sdk.ts'),
    'utf8'
  ).catch((error) => {
    // Read again next time instead of keeping the failure.
    sdk = undefined
    throw error
  })
  return standaloneTypes(await sdk, { version: getBuildInfo().version, form })
}

export interface PluginGuide {
  version: string
  guide: string
  types: string
  examples: Array<{ key: string; name: string; source: string }>
}

let cached: PluginGuide | undefined

export async function pluginGuide(): Promise<PluginGuide> {
  if (cached) return cached
  const { version } = getBuildInfo()
  const [types, examples] = await Promise.all([
    pluginTypes('module'),
    listExamples(),
  ])
  cached = {
    version,
    guide: guideText(version),
    types,
    examples: examples.flatMap((example) =>
      example.read.ok
        ? [
            {
              key: example.key,
              name: example.read.manifest.name,
              source: example.source,
            },
          ]
        : []
    ),
  }
  return cached
}
