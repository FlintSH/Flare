---
title: Sharing and privacy
description: Who can open a file you share, what they see, and how to take the link back.
---

# Sharing and privacy

By default a new file is public. Flare doesn't list it anywhere, but anyone with its link can open it without an account. If there's something private in it, add a password before you send the link.

## Who can open a file

| What you send                                | Public         | Public with a password                       | Private                                    |
| -------------------------------------------- | -------------- | -------------------------------------------- | ------------------------------------------ |
| **Link**                                     | Opens          | Asks for the password                        | **Page not found**, even with the password |
| **Direct link** (`/raw`), the bare file      | Opens          | An error, no password form                   | An error                                   |
| Link to a [folder](./library#share-a-folder) | Lists the file | Lists it without name, type, size or picture | Doesn't list it                            |

Flare never asks you for the password of your own file. To see what others get, open the link in a private window.

Administrators and roles with **View all content** can open private and protected files without the password ([what administrators can see](../admin/#what-administrators-can-see)). Whoever runs the server can read all stored files, because Flare doesn't encrypt them.

::: warning A public link can be guessed
The link is made of your ID and the file's name. Somebody who has one of your links can open any other public file of yours if they guess its name, even one you never shared. A password or **Private** prevents that, and [random names](./uploading#what-the-link-is-called) make it hard. Search engines can also list a link that's posted on a website.
:::

## Passwords

Send the **Link** and not the **Direct link**, which can't ask for a password. The link you copy doesn't contain the password, so send that separately.

Once somebody has entered the password, it's in the address of the page (`?password=…`), in their browser's history and possibly in the server's access log. Whoever gets that address doesn't need the password, and a chat app shows the whole preview. **Copy link** on the page leaves the password out.

Ten different wrong passwords from one IP address within 15 minutes lock that address out of the file, and 100 from everyone together lock everyone out. Until the 15 minutes are over, the right password doesn't work either.

## What the other side sees

<Screenshot src="/screenshots/share-page.webp" alt="The share page of a photo as a visitor sees it, with the file name, size and Download button above the photo." />

People see the file's name, type and size, your name and when the file expires. An administrator can hide all but the type, but a download still has the file's name. Unless you use random names, the link contains the name you uploaded the file with, and neither hiding nor renaming changes that.

If your phone saves the place in its photos, people can read it there, because Flare never changes a file. Turn location off for the camera app, or remove it in your gallery app before you upload.

Most browsers other than Safari can't show HEIC and TIFF pictures, and Chrome and Firefox can't play HEVC videos on every device. People then have to use **Download**. iPhones save HEIC and HEVC unless you choose **Most Compatible** under **Settings → Camera → Formats**. HTML files show up as code, and scripts in HTML and SVG files never run.

In a public [archive](./library#archives) people can see and open every file, including copies of ones that are private in your library.

An administrator chooses the layout of the page, unless you've set another in your [upload settings or a profile](./uploading#upload-settings-and-profiles). A change only affects later uploads.

<Screenshot src="/screenshots/share-layouts.webp" alt="One photo in the three share page layouts: Minimal, Framed and Delivery." />

## What a pasted link shows

By default, chat apps get this from Flare:

| File                             | Discord, Slack, Telegram, Matrix (Synapse), Facebook, Messenger, Apple Messages | X, WhatsApp, Signal, LinkedIn, Mastodon, Bluesky and others |
| -------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| PNG, APNG, JPEG, GIF, WebP, AVIF | The picture alone                                                               | A card with the picture                                     |
| MP4, WebM, MOV                   | A player                                                                        | A card                                                      |
| Anything else                    | A card                                                                          | A card                                                      |
| Any file with a password         | A card that only says it's protected                                            | The same                                                    |
| Private file                     | Nothing                                                                         | Nothing                                                     |

The card names the file, its size and you, unless an administrator hides them. You can write your own in **Profile → Embeds**. If you choose **Rich embed** there instead of **Direct media**, every app gets a card. Both apply to all your links, old ones too, from the next time somebody pastes them. There's no setting for a single file. Administrators can turn off **Let people design their own** in **Settings → Appearance**, because a card can claim any site's name.

<Screenshot src="/screenshots/embeds.webp" alt="The fields of a rich embed, with previews beside them of the link in a chat app and as a link card." />

If an app shows no preview or an old one, see [Link previews are wrong or old](../hosting/troubleshooting#link-previews-are-wrong-or-old).

## Take a link back

Delete the file, or set it to **Private** so that only you and [administrators](#who-can-open-a-file) can open it. Both count from the next request on, for new previews too. A new password shuts out everyone who doesn't have it, even if they had already opened the file. Disabling a folder's link doesn't disable the links of the files in it.

If you later upload another file with the name of a deleted one, the old link opens the new file.

Some copies outlast that:

- People may have downloaded the file.
- Messages that are already sent usually show their preview for good. Discord and Slack also use it in new messages for about 30 minutes, and Facebook for up to 30 days.
- If your Flare keeps its files on S3, a download, video or audio file that somebody has already opened can go on working for them for up to [six hours](../hosting/storage#links-and-deleted-files), unless you delete it.
- A CDN in front of Flare can have a public video or a thumbnail for up to a year, until whoever runs the server [clears it](../hosting/reverse-proxy#behind-cloudflare-or-another-cdn).

## When a file expires

**Then delete** removes the file for good, because Flare has no trash. **Then make private** keeps the file and its password. Once the time is up, only you and administrators can open it, even if Flare gets to it a little later. A file that can't be deleted ends up private.

An expiration runs even if your role loses the right to delete or share files before then. Set **Expires** to **Never** to stop it.

## What a view counts

A view is a request for the page or the direct link, not a person. Your own visits count, and so do bots, previews that load the picture, and each part of a video played from the direct link. Looking at a file inside Flare doesn't.

Flare doesn't tell you who opened a file. Administrators can look in the [audit log](../admin/audit#which-event-answers-your-question), which names visitors who were signed in.
