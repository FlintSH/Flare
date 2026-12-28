---
title: Screenshot tools
description: Set up ShareX, iTake, Flameshot, Spectacle or the Android app, so your screenshots go to Flare and the links to your clipboard.
---

# Screenshot tools

Go to **Profile → Integrations**, choose **New connection**, pick your tool and download its file. Once it's set up, your screenshots go to Flare and the links to your clipboard. If **New connection** or the tools aren't there, your role is missing **Manage API tokens** or **Upload files**.

<Screenshot src="/screenshots/connect-tool.webp" alt="The New connection dialog with ShareX chosen, its name and upload settings, and the Download config button." />

On a new account, everything you upload this way is [public](./sharing#who-can-open-a-file). You can change that for one tool under **Upload settings**, or for all your uploads in [your Default](./uploading#upload-settings-and-profiles).

Anyone who has the downloaded file can upload to your account, but can't read or delete anything. If it leaks, or your Flare moves to another address, choose **Download again** on the connection. You get a file with a new token, and the old one stops working.

Long recordings can fail even though they upload fine in the browser. The person who runs your Flare can [raise the limit](../hosting/reverse-proxy#upload-size-and-time-limits).

::: warning Old configs can do more than upload
A tool that works but isn't in your list of connections uses the old **Account upload token**. If your role allows it, anyone who has that token can download all your files, private ones too, and delete your account without your password. Connect the tool again, then choose **Replace token** under **Older setups**.
:::

## ShareX on Windows

Open the `.sxcu` file from **New connection** and answer **Yes** when ShareX asks. A new ShareX doesn't upload what you capture until you turn on **Upload image to host** under **After capture tasks**.

If you'd rather link to the image itself than to its share page, open **Custom uploader settings** and set **Result URL** (**URL** in older versions) to `{json:data.rawUrl}`.

## iTake on macOS

On macOS 15 or later, [install iTake](https://github.com/SerStars/iTake#installing) and follow the steps in the **New connection** dialog.

## Flameshot on Linux

For Flameshot, **New connection** gives you a script. On Wayland, turn on **Wayland clipboard support** before you download it. Hyprland also needs **Hyprland compatibility**.

On Debian and Ubuntu, install what the script needs (on Wayland, `wl-clipboard` instead of `xsel`):

```sh
sudo apt install flameshot curl jq xsel libnotify-bin
```

Then make the script executable and bind it to a key, as the notes at the top of the file explain.

If an upload fails, the screenshot is gone: the script deletes it either way. Without `libnotify-bin` you wouldn't even see [the error](#bash-script).

## Spectacle on KDE

Install the same packages as for Flameshot, with `kde-spectacle` instead of `flameshot`, and set up the script the same way. It also deletes the screenshot after a failed upload.

The script for recordings needs Wayland and Spectacle 24.02 or later, which Debian 12 and Ubuntu 24.04 don't have.

To stop recording, click Spectacle's red icon in the system tray. The script tells you to press <kbd>Ctrl</kbd>+<kbd>C</kbd>, but then the video may not play.

The video stays in `/tmp/spectacle-recording-….mp4`. If the upload fails, run the script again with that path before you restart the computer.

## Bash script

The **Bash script** from **New connection** uploads one file per run, prints the link and copies it if it can. It needs `curl`, `jq` and `file`.

If one of the scripts says `Upload failed: Network error or invalid URL`, run `curl -v` with the address from its `API_URL` line. `Could not extract URL from response` means that something other than Flare answered, usually a proxy whose [size limit](../hosting/reverse-proxy#upload-size-and-time-limits) is too low.

## Ember on Android

1. On your phone, download the `.apk` from [Ember's latest release](https://github.com/FlintSH/Ember/releases/latest) and open it. You need Android 8 or later.
2. In Flare's **New connection** dialog, choose **API token** and leave only **Upload files** ticked. If the app should also show your files and make short links, tick **Read files**, **Read short links** and **Manage short links** too. The token expires after 90 days unless you choose another date.
3. In the app, choose **Connect to Flare**, then enter your Flare's address and the token.

From then on, **Upload to Flare** is in the share menu of every app.

There's no iPhone app, so use the browser there.

## Your own scripts

Create an [API token](../api/), then start from the `curl` command in the [Files API](../api/files#upload-a-file).
