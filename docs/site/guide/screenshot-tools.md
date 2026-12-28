---
title: Screenshot tools
description: Set up ShareX, iTake, Flameshot, Spectacle, the Android app or a script of your own so that a capture goes to Flare and its link to your clipboard.
---

# Screenshot tools

Under **Profile → Integrations**, choose **New connection**, pick your tool and download its file. If **New connection** or the tools are missing, your role lacks **Manage API tokens** or **Upload files**.

<Screenshot src="/screenshots/connect-tool.webp" alt="The New connection dialog with ShareX chosen, its name and upload settings, and the Download config button." />

The file contains a token that can upload to your account but can't read or delete anything. If it leaks or your Flare's address changes, **Download again** on the connection gives you a new file, and the old one stops working.

Uploads follow [your Default](./uploading#upload-settings-and-profiles) unless you give the connection other settings, such as a folder of its own. A long recording can fail although it uploads fine in the browser, because a tool sends it in one piece. Whoever runs your Flare can [raise that limit](../hosting/reverse-proxy#upload-size-and-time-limits).

::: warning Old configs can do more than upload
A tool that works but isn't in your list of connections uses the old **Account upload token**. As far as your role allows, anyone who has it can download all your files, private ones too, and delete your account without your password. Connect the tool again, then choose **Replace token** under **Older setups**.
:::

## ShareX on Windows

Open the `.sxcu` file and answer **Yes** when ShareX asks. A new ShareX only copies and saves captures, so turn on **Upload image to host** under **After capture tasks**.

ShareX calls every connection **Flare**, so rename the first in **Custom uploader settings** before you import a second. To copy the image's own address instead of its share page, set **Result URL** there (**URL** in older versions) to `{json:data.rawUrl}`.

You don't get deletion links, and ShareX's URL shortener needs a custom uploader that calls [the short link API](../api/#shorten-a-link).

## iTake on macOS

iTake needs macOS 15 or later, and the dialog lists every step. If macOS won't open the app, see its [install notes](https://github.com/SerStars/iTake#installing).

## Flameshot on Linux

On Debian and Ubuntu, install what the script needs:

```sh
sudo apt install flameshot curl jq xsel libnotify-bin
```

Without `libnotify-bin` you don't see whether the upload worked. If it didn't, the screenshot is gone, because the script deletes it either way. On Wayland, turn on **Wayland clipboard support** in the dialog and install `wl-clipboard` instead of `xsel`. On Hyprland, turn on **Hyprland compatibility** too.

Make the script executable and bind it to a key, as the notes at the top of the file explain for GNOME, KDE, i3 and Sway.

## Spectacle on KDE

Install the same packages, with `kde-spectacle` instead of `flameshot`, and set up the script the same way.

Recording only works on Wayland and with Spectacle 24.02 or later, which Debian 12 and Ubuntu 24.04 don't have. Turn on **Wayland clipboard support** for a recording script. To stop a recording, click Spectacle's red icon in the system tray. The script then uploads `/tmp/spectacle-recording-….mp4` and leaves it there. If the upload failed, run the script again with that path before you restart.

## Bash script

The script needs `curl`, `jq` and `file`. It uploads one file per run, prints the link and copies it if it can.

If one of the scripts says `Upload failed: Network error or invalid URL`, run `curl -v` with the address on its `API_URL` line to see why. With `Could not extract URL from response`, something else answered instead of Flare, usually a proxy whose size limit is too low.

## Ember on Android

1. On your phone, download the `.apk` from [Ember's latest release](https://github.com/FlintSH/Ember/releases/latest) and open it. It needs Android 8 or later.
2. In Flare's **New connection** dialog, choose **API token** and leave only **Upload files** ticked. If the app should also show your files and make short links, tick **Read files**, **Read short links** and **Manage short links** too.
3. In the app, choose **Connect to Flare**, then enter your Flare's address and the token.

After that, **Upload to Flare** is in the share menu of every app. The token expires after 90 days unless you choose another date.

There's no app for the iPhone, so upload in the browser there.

## Your own scripts

A script needs an **API token** from the same dialog too, with only **Upload files** ticked.

```sh
curl -H "Authorization: Bearer $FLARE_TOKEN" \
  -F "file=@photo.png" \
  https://files.example.com/api/files
```

Put the token in the environment variable `FLARE_TOKEN`. The link is `data.pageUrl` in the answer, and the [Files API](../api/files#upload-a-file) has more options.
