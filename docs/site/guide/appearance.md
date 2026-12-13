---
title: Make your workspace comfortable
description: Choose a personal light, dark, or system theme and understand how instance branding and share-page styles fit together.
---

# Make your workspace comfortable

Changing personal appearance requires `appearance.personal`. Instance branding is a separate permission, `appearance.manage`, which can be delegated through [roles](/admin/roles) without giving full Administrator access.

With that personal permission, you can choose how your dashboard looks. Administrators can also change the instance's identity, colors, typography, surfaces, and public share pages. Those are separate settings with different scopes.

<Screenshot src="/screenshots/navigation/account-menu.webp" alt="Account menu open below the avatar, showing the account's name and email address, Search, Profile, the theme row with System, Light and Dark, and Sign out" caption="Your personal workspace theme is in the avatar menu and follows your account across devices." />

## Choose your workspace theme

1. Select your avatar at the right of the dashboard bar. On a phone, the avatar is at the top right too.
2. In the row under **Profile**, choose a mode. It applies at once and is saved to your account; there is nothing else to confirm.

| Mode       | What happens                                                  |
| ---------- | ------------------------------------------------------------- |
| **System** | Follow the light/dark preference on the device you are using. |
| **Light**  | Keep your dashboard in light mode.                            |
| **Dark**   | Keep your dashboard in dark mode.                             |

Until you choose, your dashboard follows the mode the operator chose for the instance, and the row highlights that mode. Once you choose, the mode is your own; the row has no way back to following the instance.

Search switches it too: type `dark mode` or `light theme` and choose **Switch to dark theme** or **Switch to light theme**.

The preference is stored with your account, so it follows you when you sign in on another device. With System selected, two devices can show different modes if their operating-system preferences differ. If saving fails, Flare puts the previous theme back at once and says **Couldn’t switch theme** with the reason, such as **Your theme couldn’t be saved.**; you can choose again.

Your personal setting changes the dashboard. Public share pages retain the instance's brand and public appearance behavior.

## Flare’s default colors {#default-dark-mode-contrast}

**Dark** pairs a charcoal page with warm orange controls. File cards stand out against the page, and menus and dialogs are a step lighter again. **Light** pairs a warm paper background with white cards and a deeper orange. Look for an underline under the current page in the dashboard bar and a ring around controls as you move with the keyboard.

<Screenshot src="/screenshots/dark-contrast/library-desktop.webp" alt="The light library with Files underlined in orange, a sunrise beside Your files and white cards on a warm background" caption="In light mode the previews sit on white cards. The search field below Your files narrows this library." />

<Screenshot src="/screenshots/dark-contrast/folder-mobile.webp" alt="The New folder dialog in dark mode with the folder name field focused over a dimmed library" caption="In dark mode a highlight shows where your next keystroke will go." />

After an upgrade, each mode that still uses an earlier default picks up its new colors when you reload. Edited palettes keep their saved colors. Your personal mode stays selected. See [instance appearance](../admin/appearance#theme) for how this works with studio themes and saved designs.

## What your administrator controls

The instance may have its own name, tagline, light/dark logos, and footer, as well as custom colors, typeface, background, and corner radius. These choices appear across the workspace and public pages.

Administrators use an appearance studio with drafts, previews, publishing, restore, and exportable appearance packs. If you operate the instance, continue with the [appearance administration guide](../admin/appearance).

A personal mode choice does not select a completely separate color palette or override the instance logo. The administrator's light and dark designs still provide the appearance within your selected mode.

## Pick the style of new share pages

Your Default, an [upload profile](./upload-profiles) or a connection can set the share-page style for its new uploads, under **More → Share page**:

- **Minimal:** set the file's header and preview on the page itself, without a card.
- **Framed:** show the file in a card in the middle of the page.
- **Delivery:** use a full-width card that opens with **A file for you** and names the uploader inside it.

Leave it alone, or choose **Use inherited setting**, and new uploads get the instance's starting style.

<Screenshot src="/screenshots/customization/share-framed.png" alt="Framed share-page layout" caption="Framed is one of three presentation choices available for sharing files." />

<Screenshot src="/screenshots/customization/share-delivery.png" alt="Delivery share-page layout: a full-width card that opens with A file for you and the uploader's name" caption="Delivery gives a file handoff its own presentation." />

Every style keeps the same parts in the same order: the file's name, type, size, and actions, then its preview. [What a share page shows](./sharing#what-a-share-page-shows) describes them.

Changing a profile applies to future uploads; it does not redesign every existing file. A file with a stored share style keeps that style. Files without a stored style inherit the instance's default.

## Presentation and access are independent

The administrator can choose whether share pages show uploader attribution, filename, file size, the expiration notice, and a footer. They can also set image fit and social-preview text.

These choices affect what a page presents. Hiding a name does not remove it from an existing URL or the downloaded file. A Minimal page can be private, and a Delivery page can be public: choose [visibility and passwords](./sharing) separately.

## If the appearance is unexpected

First check the mode selected in your avatar menu. If System is selected, check the device's own appearance setting. If public pages look different from your dashboard, that can be expected: public pages use instance appearance.

For problems caused by instance customization, contact the administrator. An administrator can open the appearance recovery page to repair custom styling and restore a usable design; see [appearance administration](../admin/appearance).
