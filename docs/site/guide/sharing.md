---
title: Sharing and privacy
description: Who can open a file you share, what they see, and how to take the link back.
---

# Sharing and privacy

A new file is public by default. Flare doesn't list it anywhere, but anyone with the link can open it without an account. If there's something private in it, [click the file in **Files**](./library#change-or-delete-files) and add a password before you send the link.

## Who can open a file

| What you send                                | Public         | Public with a password                       | Private                                        |
| -------------------------------------------- | -------------- | -------------------------------------------- | ---------------------------------------------- |
| **Link**                                     | Opens          | Asks for the password                        | **Page not found**, with or without a password |
| **Direct link** (`/raw`), the bare file      | Opens          | An error, no password form                   | An error                                       |
| Link to a [folder](./library#share-a-folder) | Lists the file | Lists it without name, type, size or picture | Doesn't list it                                |

You don't need the password for your own files. To see what others get, open the link in a private window.

Neither a password nor **Private** keeps out the people who run your Flare. Administrators can open every file, and so can anyone whose role has **View all content** ([what administrators can see](../admin/#what-administrators-can-see)). Files aren't encrypted, so whoever runs the server can read them too.

::: warning A public link can be guessed
A link is your ID plus the file's name. If you send somebody the link to `invoice-41.pdf`, they can also try `invoice-42.pdf`. If it's public, it opens, even if you've never shared it with anyone. A password or **Private** prevents that, and [random names](./uploading#what-the-link-is-called) make it hard. Search engines can also list a link that's posted on a website.
:::

## Passwords

Send people the **Link**, not the **Direct link**. The password isn't part of the link, so send it separately.

Once somebody has typed the password, it's in the address of the page (`?password=…`), in their browser history and maybe in the server's access log. If they paste that address into a chat, everyone there can see the file. The **Copy link** button on the page gives them a link without the password.

After ten different wrong passwords within 15 minutes, an IP address is locked out of the file. After 100 from all visitors together, everyone is. The right password only works again once the 15 minutes are over.

## What the other side sees

<Screenshot src="/screenshots/share-page.webp" alt="The share page of a photo as a visitor sees it, with the file name, size and Download button above the photo." />

The page shows your name, the file's name, type and size, and when it expires. An administrator can hide everything but the type. The file's name gets out anyway: people see it when they download the file, and it's in the link unless you use random names. Renaming the file doesn't help, because the link keeps the old name.

Flare takes the GPS location out of [most photos and videos](./uploading#where-a-photo-was-taken) when you upload them. The date and the camera stay in the file, and people can read them after a download. Files you uploaded before Flare did this may still have their location.

People can open every file in an [archive](./library#archives) you share, including copies of files that are private in your library.

Photos and videos from an iPhone may not open on the page. The phone saves them as HEIC and HEVC, and browsers other than Safari often can't show those (or TIFF), so people have to use **Download**. To avoid that, choose **Most Compatible** on the iPhone, under **Settings → Camera → Formats**.

HTML files show up as code on the page, and scripts in them never run.

An administrator picks one of three layouts for new files. You can choose another in your [upload settings or a profile](./uploading#upload-settings-and-profiles).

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

The card normally shows your name and the file's name and size. You can write your own card in **Profile → Embeds**. If you choose **Rich embed** instead of **Direct media**, every app gets a card. Whatever you set there goes for all your links, old ones too, the next time somebody pastes them.

People can put any site's name on their cards, unless an administrator turns off **Let people design their own** in **Settings → Appearance**.

<Screenshot src="/screenshots/embeds.webp" alt="The fields of a rich embed, with previews beside them of the link in a chat app and as a link card." />

If an app shows no preview or an old one, see [Link previews are wrong or old](../hosting/troubleshooting#link-previews-are-wrong-or-old).

## Take a link back

Delete the file, or keep it and set its **Access** to **Private**. The link stops working right away. Disabling a folder's link isn't enough: the links of the files in it keep working.

If some people should still get in, give the file a new password instead. That locks out everyone else, even people who have opened it before.

Even then, some people may still see the file:

- If your Flare uses S3, a video, audio file or download can keep working for up to [six hours](../hosting/storage#links-and-deleted-files) after somebody has opened it. Only deleting the file stops that.
- A CDN in front of Flare can keep public videos and thumbnails for up to a year, unless the person who runs your Flare [clears it](../hosting/reverse-proxy#behind-cloudflare-or-another-cdn).
- Messages you've sent usually [keep their preview](../hosting/troubleshooting#link-previews-are-wrong-or-old).

If you upload another file with the name of a deleted one, the old link opens the new file.

## When a file expires

Once the time you set under **Expires** is up, the link stops working. With **Then delete**, Flare also removes the file for good shortly after (there's no trash), even if it's private by then. To stop that, set **Expires** to **Never** before the time is up. With **Then make private**, the file stays in your library.

## What counts as a view {#what-a-view-counts}

Flare counts a view every time the page or the direct link shows the file. That includes your own visits, bots and chat apps that load the picture. A video played from the direct link can count several times. People who stop at the password form don't count, and opening the file in your library doesn't either.

You can't see who opened a file. Administrators can look in the [audit log](../admin/audit#which-event-answers-your-question), which has the names of visitors who were signed in.
