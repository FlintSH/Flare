---
title: Screenshot tools and scripts
description: Connect ShareX, iTake, Flameshot, Spectacle, a Bash uploader or your own script from Profile → Integrations, each with its own token and upload settings, or use Ember on Android.
---

# Screenshot tools and scripts

Capture, upload and copy a link without opening your browser. Every tool you connect is a connection under **Profile → Integrations → Connections**, with its own token and its own [upload settings](./upload-profiles). Deleting one never affects the others.

Connecting a screenshot tool needs `tokens.manage` and `files.upload`. Your account's [roles](/admin/roles) also apply to files you downloaded earlier: if your role loses `files.upload`, they stop uploading until it is given back.

<Screenshot src="/screenshots/preferences/profile-upload-tools.png" alt="New connection dialog with ShareX chosen under What to connect, the Name ShareX, the Upload settings chips Default, Public, Never expires, Folder, Tags and More, and a Download config button" caption="Download a configuration or script with your instance address and this connection’s token already included." />

## Choose your tool

| Your workflow                           | Choose under **What to connect**                   |
| --------------------------------------- | -------------------------------------------------- |
| Capture and upload on Windows           | **ShareX**, a `.sxcu` configuration.               |
| Screenshots and recordings on macOS     | **iTake**, an `.itup` configuration.               |
| Annotated screenshots on Linux          | **Flameshot**, a Bash script.                      |
| Screenshots and recordings on KDE       | **Spectacle**, a Bash script.                      |
| Upload an existing file from a terminal | **Bash script**.                                   |
| Your own app or script                  | [**API token**](#api-tokens-for-your-own-scripts). |
| Share, paste, and sync from Android     | [Ember](#ember-on-android), a separate app.        |

## Connect a tool

1. Open **Profile → Integrations** and choose **New connection**. To skip the tool picker, search for `set up flameshot` and choose **Connect Flameshot**. This works for ShareX, iTake, Spectacle and Bash too.
2. Choose your tool under **What to connect**. On a phone, open the menu at the top of the form. It starts on **API token** unless you picked a specific tool in search. The dialog says where the tool runs and what to do with its file.
3. Check **Name**. It starts as the tool's name; give each computer its own, such as **ShareX (work laptop)**, so you can tell them apart later.
4. Set the tool's own switches, if it has any. They are described under each tool below.
5. Under **Upload settings**, leave the chips alone to follow your Default, or pick a **Profile** and change chips for this tool. See [what a connection's settings do](#what-a-connections-settings-do).
6. Choose **Download config** or **Download script**. The file downloads, a notice such as **ShareX config downloaded** confirms it, and the connection appears in the list.
7. Import or run the file as described for your tool.

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/preferences/profile-tool-picker.webp" alt="New connection on a phone with Flameshot selected, its environment switches, upload settings and Download script button" caption="Search opens the tool you picked. Use the menu above Name to switch tools." />
</div>

Each download is named after your account name, for example `alex-morgan-sharex.sxcu`, `alex-morgan-flameshot.sh`, or `alex-morgan-spectacle-recording.sh`.

Every download is a new connection with its own token. Set up ShareX on two computers and you have two connections, which you can change or delete one at a time. Connections count toward the 50 tokens an account can have; at the limit, Flare says **Delete a connection you no longer use before creating another (limit 50).** Delete one you no longer use first.

::: warning Downloads contain a credential
The dialog says **The file includes this connection’s token. Keep it private.** Do not commit these files to a public repository or attach them to a support issue. Anyone with the file can upload as you until you delete its connection. Flare sends every download with `Cache-Control: private, no-store`, so browsers and proxies don't cache a copy. Delete downloaded files you no longer use.
:::

## What a connection's settings do {#what-a-connections-settings-do}

Each connection row ends with **Uploads:** and what its files get, such as **Uploads: Public · Never expires · Unfiled · Receipts, Work and 2 more** (tags are named in alphabetical order, two at most, then **and N more**).

- **Left alone,** a connection follows your [Default](./upload-profiles#account-upload-defaults) as it is when each file arrives. Change your Default and the tool changes with it.
- **With a profile picked or a chip changed,** the connection always uploads with those settings. A setting you didn't change comes from the profile you picked, or your Default when you picked none.
- **A request that asks for different settings is refused.** Flare answers `403` with **This token cannot override its upload settings.**, or **This token cannot override its upload profile.** when a profile is picked. The files Flare generates never ask, so this matters for scripts you edit and for [API tokens](#api-tokens-for-your-own-scripts).

To change them, choose the connection's row. **Edit connection** says **The file you downloaded keeps working.** Change the chips and choose **Save**; **Connection saved** confirms it. The next upload uses the new settings without a new download.

Deleting a [profile](./upload-profiles#edit-or-delete-a-profile) that a connection uses copies the profile's settings onto the connection as its own, so it goes on uploading exactly as before and still refuses requests for other settings. Its row then shows those settings and no profile.

A connection still bound to a profile that no longer exists says **Its upload profile was deleted, so uploads fail.** Choose **Use the Default** to fix it, or open it and save new settings.

A role without `uploadProfiles.manage` cannot read a bound profile's settings: the connection's row and **Edit connection** show the profile's name (such as **Screenshots profile**), with **Use the Default** to switch it back to your Default.

## Download again, rename or delete {#download-again-rename-or-remove}

Choose a connection's row to open **Edit connection**:

- **Name** renames it. For iTake, the uploader keeps the name it was imported with until you download again.
- **Download again** makes a new file for the same connection, with the switches you choose again. The dialog says **Makes a new file. The one you downloaded before stops working.** Use **Back** or <kbd>Esc</kbd> to return to the edit form without making a new file. Use **Download again** when you lost the file or want different switches; the connection's settings stay as they are.
- **Delete** asks **Delete …?** first and says the tool **stops uploading with the file you downloaded**. Your other connections keep working.

A screenshot tool's connection only uploads files and doesn't expire, so it has no **Allowed actions** and no **Token expires**. Flare refuses to change its permissions with **A screenshot tool connection only uploads files, so its permissions cannot change.**

## ShareX on Windows

1. Install and open ShareX.
2. In Flare, [connect a tool](#connect-a-tool) and choose **ShareX**, then **Download config**.
3. Open the downloaded `.sxcu` file to import it into ShareX.
4. Select the imported custom uploader for the relevant file or image destination in ShareX.
5. Capture or upload a small test file, then open the returned link.

ShareX controls which captures upload and which after-upload actions run. Enable its copy-URL action if you want the link placed on your clipboard. Flare's configuration supplies the upload endpoint and response parsing; see the [ShareX custom uploader documentation](https://getsharex.com/docs/custom-uploader) for the tool's destination and import controls.

For different behavior on different tasks, connect ShareX more than once, each with its own **Upload settings**, and pick the uploader you want in ShareX.

## iTake on macOS

[iTake](https://github.com/SerStars/iTake) is an open-source menu-bar capture application for screenshots and screen recordings. Its published requirements are macOS 15 or later on Apple Silicon or Intel.

1. Install iTake using its [installation instructions](https://github.com/SerStars/iTake#installing), open it, and allow screen-recording access when prompted.
2. In Flare, [connect a tool](#connect-a-tool), choose **iTake**, and choose **Download config**.
3. Open the `.itup` download and confirm **Import** in iTake. Replacing an older config? Remove its uploader in iTake first.
4. In **Preferences → Uploader**, select **Flare — ** followed by the connection's name, such as **Flare — iTake**.
5. Enable **Upload Automatically** and keep **Auto Copy Link** enabled for automatic sharing.
6. Capture a screenshot or finish a recording. If iTake requests access to its uploader credential in Keychain, approve it so uploading can proceed.

Both images and recordings follow your Flare upload limits and the connection's settings. If your instance address changes, choose **Download again**, remove the old uploader in iTake, and import the new file.

## Flameshot on Linux

Choose **Flameshot**, set its two switches under **Environment settings**, and choose **Download script**:

- **Wayland clipboard support** copies the link with `wl-copy` instead of `xsel`.
- **Hyprland compatibility** sets `XDG_CURRENT_DESKTOP=sway` before capturing. Flameshot doesn't detect Hyprland, and this is the usual workaround.

The generated script checks for `flameshot`, `curl`, `jq`, and its clipboard tool: `xsel`, or `wl-copy` with Wayland clipboard support. The dialog lists the same commands for the options you choose. Follow the installation notes at the top of the file, then run it with Bash:

```sh
bash ./your-flameshot-script.sh
```

You can also make the file executable and bind its path to a desktop keyboard shortcut. Keep the script in a private location because it contains the connection's token.

Flare's generated Flameshot script supports Linux only. Use the iTake integration for the documented macOS capture workflow.

## Spectacle on KDE

Choose **Spectacle**, then under **Script type** select **Screenshot** or **Screen recording**.

- **Capture mode**, for screenshots: **Full desktop**, **Current monitor**, **Active window**, or **Select region**.
- **Recording mode**, for recordings: **Current monitor recording**, the whole screen under the pointer, or **Select region recording**. Scripts downloaded with the former **Full desktop recording** mode keep working.
- **Environment settings**: **Wayland clipboard support** and **Include mouse pointer**.

The button names the script it makes: **Download screenshot script** or **Download recording script**. For both, connect Spectacle twice. The generated script checks for `spectacle`, `curl`, `jq`, and its clipboard tool: `xsel`, or `wl-copy` with Wayland clipboard support. Read the script's setup notes, then run it with Bash. The available capture and recording behavior also depends on your installed Spectacle version and desktop session.

<Screenshot src="/screenshots/preferences/profile-spectacle-options.png" alt="Spectacle script configuration with screenshot and recording modes" caption="Choose the capture mode and desktop environment before downloading the Spectacle script." />

## Bash: upload any file

Choose **Bash script** and **Download script** to send an existing file from the terminal. The script requires `curl`, `jq`, and `file`.

Run the actual filename you downloaded, passing a path to one file:

```sh
bash ./your-flare-script.sh ./screenshot.png
bash ./your-flare-script.sh "./recordings/product demo.mp4"
```

The script prints the share-page URL. It also tries available clipboard utilities: `wl-copy`, `xsel`, `xclip`, or `pbcopy`. If none is available, copy the printed URL manually.

This script uses a regular multipart upload. It is useful for simple terminal uploads; it does not provide the browser's chunked-upload workflow or a resumable transfer interface. For a more specialized integration, use an API token.

## API tokens for your own scripts

For your own app or script, create a token instead of downloading a file:

1. Open **Profile → Integrations**, choose **New connection**, and choose **API token**. Search finds it with `new token` or `create api key`.
2. Enter a **Name**, such as **Backup script**.
3. Under **Allowed actions**, tick only what the script needs. **Upload files** is ticked to start (when your role allows uploading), with **Upload settings** under it, which work as they do for a tool: left alone, uploads follow your Default; set, they are fixed. Untick **Upload files** for a token that doesn't upload.
4. Choose when the token expires under **Token expires**: **In 30 days**, **In 90 days**, **In 1 year**, or **Never**.
5. Choose **Create token**. **Save your API token** shows it once, with an **Upload a file** example for an uploading token. Copy it, then choose **Done**.

Choose a token's row to rename it, change its **Allowed actions**, **Upload settings** and expiry, **Replace token** (which makes a new token and stops the old one; **Back** or <kbd>Esc</kbd> returns to the edit form from its confirmation), or **Delete** it. The [API authentication guide](../api/authentication) covers scopes, limits and requests.

## Older setups

Some configurations and scripts upload with your **account upload token** instead of a connection's own token. They keep working, with your Default or with the profile they were downloaded for, and they are not in the **Connections** list.

To see that token, open **Older setups** at the bottom of **Connections**. It shows **Account upload token** with a show button, **Copy token**, and **Replace token**. **Replace your upload token?** warns that tools set up with it stop uploading until you connect them again or paste in the new token; the connections in the list keep working. **Upload token replaced** confirms it.

To move an older setup to its own connection:

1. [Connect the tool](#connect-a-tool) again and import or run the new file.
2. Remove the old uploader from the tool, or delete the old script.
3. Once every older setup is replaced, choose **Replace token** under **Older setups** so the old files stop working.

If Flare can't load or replace the token, **Couldn’t load upload token** or **Couldn’t replace upload token** shows the server's reason when it gives one. For example, **Too many requests** means requests from your address replaced the token, or created or revoked invites, more than 60 times within a minute; wait a minute and try again. Otherwise it says **Please try again.**

## Ember on Android

[Ember](https://github.com/FlintSH/Ember) is the Android app for Flare. It adds **Upload to Flare** to Android's share menu, turns selected text into a paste, shortens links, and keeps folders such as Camera and Screenshots synced: new files upload on their own, and a screenshot can copy its link as soon as it uploads.

Ember does not use the downloads on this page. It needs Android 8.0 or newer and Flare 3.0 or later.

1. Install Ember from its [latest release](https://github.com/FlintSH/Ember/releases/latest).
2. In Flare, [create an API token](#api-tokens-for-your-own-scripts) named **Ember** with at least **Upload files** under **Allowed actions**.
3. In Ember, choose **Connect to Flare** and enter your instance address and that token.

Ember's [getting started guide](https://github.com/FlintSH/Ember/blob/main/docs/getting-started.md) covers the other scopes, servers on a home network, and private certificates.

## Troubleshooting

| Symptom                                                                     | Check                                                                                                                                                                                                                                                    |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture succeeds but upload fails                                           | Test a browser upload; check the instance URL, quota, and file-size/type limits. Check that the connection is still listed and not **Revoked** or **Expired**.                                                                                           |
| A tool stopped after **Download again**                                     | The file it used was replaced. Import or run the new file.                                                                                                                                                                                               |
| Tools stopped after **Replace token** under **Older setups**                | They used the account upload token. Connect each tool again, or paste the new token into its script.                                                                                                                                                     |
| Link was created but clipboard is empty                                     | Check ShareX/iTake's copy action, or install the clipboard utility required by the script and desktop session.                                                                                                                                           |
| `This token cannot override its upload settings.` or `…its upload profile.` | The connection has settings of its own and the request asked for others. Remove the setting from the request, or change the connection's **Upload settings**.                                                                                            |
| **Its upload profile was deleted, so uploads fail.**                        | Choose **Use the Default** in the connection's row, or open it and save new settings.                                                                                                                                                                    |
| A download fails with `Upload profile not found.`                           | The profile you picked was deleted, perhaps in another tab. Reload the page and pick another profile.                                                                                                                                                    |
| A screenshot tool connection has no **Download again** button               | The connection was made for a tool this version of Flare does not know, so it can't build a new file for it. Delete it and connect the tool again.                                                                                                       |
| An older setup fails with a profile error                                   | It names a profile that was deleted. Connect the tool again.                                                                                                                                                                                             |
| The generated URL uses an old host                                          | Ask the administrator to correct the instance's public URL, then choose **Download again** on the connection.                                                                                                                                            |
| Upload succeeds but recipients cannot open it                               | Review visibility, password, and expiration. The copied link does not grant access to a private file.                                                                                                                                                    |
| Linux script exits with a missing-command error                             | Install the command it names. Scripts check for `xsel`, or for `wl-copy` when Wayland clipboard support was selected.                                                                                                                                    |
| A script prints `Upload failed: Network error or invalid URL`               | curl could not reach Flare. Check your connection, any TLS certificate error, and the address on the script's `API_URL` line.                                                                                                                            |
| A download fails with `Invalid server URL configuration`                    | The instance has no usable public address. Ask the administrator to set `NEXTAUTH_URL` to its public `http` or `https` origin, without a username, password, query, or fragment. Earlier builds answered `Server configuration error` when it was unset. |
