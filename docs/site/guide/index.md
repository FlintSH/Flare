---
title: Your first five minutes
description: Get comfortable with Flare, upload your first file, and choose how to share it.
---

# Your first five minutes

Sign in, upload a file, and share its link. This guide is for people using an existing Flare instance; if you're installing your own, start with the [administrator guide](../admin/index).

## Join your instance

Open the address your administrator gave you and sign in. Depending on the instance, you may see a registration option, a sign-in button for an identity provider, or only a local email and password form. The name, colors, logo, and background can differ between instances; the tasks and controls described here stay the same.

If registration is closed, ask the administrator for access, or open an [invite link](./invites#what-the-invited-person-sees) if someone sent you one. A public file link does not require an account unless the file's access settings require one.

::: details Registration, two-factor codes, passkeys, and single sign-on

- **Registration available:** create an account, then follow any email-verification instructions.
- **Two-factor authentication:** after your password, enter your authenticator code or a saved recovery code if you enabled this protection. [Set it up](./security).
- **Passkeys:** choose **Sign in with a passkey** to use a passkey already registered to your account. [Add a passkey](./security#add-a-passkey).
- **Passkey required:** password and SSO sign-in are blocked after you explicitly enable this setting. Use your passkey, or **Use a passkey recovery code** with your email and one dedicated emergency code. [Understand the requirement](./security#require-a-passkey-for-sign-in).
- **Single sign-on:** use the provider offered by your instance. Existing local accounts are not automatically linked to SSO accounts with the same email address.

<Screenshot src="/screenshots/security/passkey-login.webp" alt="Flare login with email and password fields and a separate Sign in with a passkey button" caption="The sign-in page, here with a passkey option." />

:::

## Upload and share your first file

1. Open **Upload** and check the options under the drop area before adding a file.
2. Choose who can open the file. **Public** lets anyone with the link open it. **Private** keeps access to you and accounts with `content.read`. Roles without sharing permission see **Private** without a menu.
3. Optionally add a password from the visibility button or set an expiration with the button next to it.
4. Click **Choose files**, drop a file on the page, or paste a copied file or screenshot with <kbd>Ctrl</kbd>+<kbd>V</kbd> (<kbd>⌘</kbd>+<kbd>V</kbd> on a Mac). Uploading starts immediately.
5. When the file finishes, use **Copy link** on its card and send the link to your recipient.

The copied link opens a Flare share page. A password or private setting still applies after copying. For a useful access check, open a public link in a signed-out browser window: your own signed-in session can access files that other people cannot.

Continue with [uploading files](./uploading) and [sharing and privacy](./sharing).

## Find your way around

The bar at the top of the dashboard holds your own places: **Files**, **Upload**, **Paste**, and **Links**. If your roles let you help run the instance, an **Admin** menu follows after a thin divider. Your avatar at the right opens the account menu, with **Search**, **Profile**, your [theme](./appearance#choose-your-workspace-theme) (when your roles let you choose one) and **Sign out**.

Select the magnifying glass beside your avatar on wide screens to **Search everything**. With a keyboard, press <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>⌘</kbd>+<kbd>K</kbd>) and type what you're after, a file or a setting such as `sharex`. Click any file or short link to open its sheet, where everything about it can change. Paste a file, link or text on any page and Flare offers the one thing to do with it. See [Search, sheets and paste anywhere](./moving-around).

<Screenshot src="/screenshots/navigation/admin-menu.webp" alt="Dashboard bar with Files, Upload, Paste, and Links, then a divider and an open Admin menu listing Users, Roles, Audit log, and Settings, each with a short description" caption="Administration pages share one Admin menu, so the bar stays the same length however much access you have." />

| Place                      | What you can do                                                                                                                                    |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Files**                  | Search, preview, download, organize, and manage access to uploaded files and pastes.                                                               |
| **Upload**                 | Queue files and choose the destination, upload profile, visibility, password, and expiration.                                                      |
| **Paste**                  | Save text or code as a shareable file.                                                                                                             |
| **Links**                  | Create short redirects under your instance's domain and see their click counts.                                                                    |
| **Profile → Account**      | Update your name, avatar, email address, and vanity URL.                                                                                           |
| **Profile → Security**     | Manage sign-in security, your password, active sessions, and login history.                                                                        |
| **Profile → Uploads**      | Set your Default upload settings and keep reusable upload profiles.                                                                                |
| **Profile → Integrations** | Connect screenshot tools, API tokens, and [AI agents](./agents) under **Connections**, and send events to webhooks, where your instance allows it. |
| **Profile → Invites**      | Create and track [invite links](./invites). If you can open **Users**, they are under **Users → Invites** instead.                                 |
| **Profile → Your data**    | Check storage use, export data, or delete your account.                                                                                            |
| **Admin → Users**          | Manage accounts and their roles. Needs `users.read`; the **Invites** tab needs `invites.create` or `invites.manage`.                               |
| **Admin → Roles**          | Create and combine permission groups. Needs `roles.manage`.                                                                                        |
| **Admin → Audit log**      | Investigate activity across the instance. Needs `audit.read`.                                                                                      |
| **Admin → Settings**       | Configure the instance. Needs `settings.read`.                                                                                                     |

What you see depends on your [roles](/admin/roles): Everyone supplies the starting permissions, other roles add to them, and administrators can restrict the baseline. A missing place or unavailable action usually means your roles don't include it.

::: details How the Admin menu, your avatar, and the logo behave
The **Admin** menu lists only the pages your roles allow. If they allow just one, that page sits in the bar by itself instead of in a menu, for example **Audit log** for an account whose only administration permission is `audit.read`. Without any of these permissions there is no **Admin** menu. While you are on one of its pages, the **Admin** button is highlighted and the menu marks the current page. On **Profile**, a ring around your avatar shows where you are.

The instance name and logo at the start of the bar open **Files**, or **Profile** if your roles don't include `files.read`. A bookmark or link to a page your roles don't allow opens **Profile** instead.

<Screenshot src="/screenshots/navigation/account-menu.webp" alt="Account menu open below the avatar, showing the account's name and email address, then Search, Profile, the theme row with System, Light and Dark, and Sign out" caption="Sign out here, from the navigation sheet on a phone, or from the top of Profile." />

:::

::: details On a phone or in a narrow window
When the window is too narrow for the bar, choose the menu button next to your avatar. It starts with **Search**, then lists your places, the administration pages under an **Admin** heading, then **Profile** and **Sign out** under **Account**. Your avatar still opens the account menu too. With four places or fewer, the full bar shows from 768 pixels wide; with more, including the **Admin** menu, it shows from 900 pixels.

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/navigation/mobile-sheet.webp" alt="Navigation sheet on a phone with Search above Files, Upload, Paste, and Links, then Users, Roles, Audit log, and Settings under an Admin heading, then Profile and Sign out under an Account heading" caption="On a phone, the sheet groups administration and your account under their own headings." />
</div>

On touch devices, shared buttons, inputs, selects, and menu rows have larger targets; switches and radio controls keep compact visuals with larger hit areas, and calendar days use a compact seven-column grid while the desktop keeps compact controls.
:::

::: details Keyboard, errors, and what changed from earlier versions
Keyboard users can press **Tab** to reveal **Skip to content**, then **Enter** to move past the navigation to the page. Keyboard focus stays visible, and reduced-motion preferences suppress UI animation.

Earlier versions put every page in the bar, including **Profile**, **Users**, **Roles**, **Audit log**, and **Settings**, and showed the menu button to everyone below 1280 pixels. Page addresses haven't changed, so bookmarks such as `/dashboard/settings` and `/dashboard/profile` still work.

If a dashboard page cannot load, **Try again** appears inside the workspace so navigation remains available.

When a proxy or sign-in gateway answered in Flare's place, earlier versions showed a script error such as `Unexpected token '<'` in folder and tag dialogs, **Profile → Integrations**, and your appearance preference. Current versions show the screen's usual message instead.

Profile and Settings remember the selected section in the page address, so browser Back and Forward work when moving between sections.
:::

## Upload workflows {#build-a-workflow-that-fits}

::: details I share screenshots throughout the day
[Connect your capture tool](./screenshot-tools) under **Profile → Integrations → Connections** and choose its upload settings there, such as **Public** access and a **Screenshots** folder, or a **Public screenshots** [upload profile](./upload-profiles). A capture can upload and copy its share link without opening the dashboard. Add a filename tag rule to collect related captures automatically.
:::

::: details I need a private working library
Set **Private** access in your [Default](./upload-profiles#account-upload-defaults), or create a private upload profile and choose **Use as default**. Use [folders](./folders) for projects and [tags](./tags) for topics that cross project boundaries. Private files are accessible to you (with `files.read`) and accounts with `content.read`. Making a folder public does not expose its private files.
:::

::: details I send temporary reviews or recordings
Use a profile with public visibility, a relative expiration, and **Make it private** as its expiry action. The public link stops being accessible after the scheduled action runs, while the file remains in your library. Choose **Delete it** instead if you also want Flare to remove the stored copy.
:::

::: details I want to automate uploads
Start with a generated [Bash script](./screenshot-tools#bash-upload-any-file). For a custom application, create an [API token](./screenshot-tools#api-tokens-for-your-own-scripts) under **New connection** with only the permissions it needs; the [authentication guide](../api/authentication) covers the requests. [Webhooks](../api/webhooks) notify a receiver when a file is ready.
:::

## A few things to know early

**An instance is its own service.** Accounts, limits, storage, registration, email, and branding belong to that installation. Ask its administrator about availability and backups.

**Use a current browser.** Flare supports Chrome, Edge, and Firefox 111 or later and Safari 16.4 or later. On an iPhone or iPad every browser uses Safari's engine, so the device needs iOS or iPadOS 16.4 or later. Older browsers aren't supported, and the dashboard and share pages may not work in them, for you or for the people you send links to.

**Public means accessible by link.** Treat the link as something recipients can forward. A folder share can also list public files placed directly in that folder.

**Private and password-protected are different.** A password on a public file lets another person unlock it. A password on a private file does not give other people access.

**Defaults affect future uploads.** Changing a profile, default expiration, or URL-naming choice does not rewrite files already uploaded.

**Deletion is permanent in Flare.** Download or export anything you need before deleting a file or account. There is no user-facing trash or undo flow.

**Error messages give Flare's reason.** When Flare refuses a change, such as a save, upload, or delete, the message says why, such as **Permission denied** or **File not found**. If a proxy or sign-in gateway in front of Flare answers with its own page instead, you see the screen's usual message, such as **Couldn’t update folders. Please try again.** Ask the operator if such messages keep appearing.

## Where to go next

- [Browse, search, and preview your library](./library)
- [Organize with folders](./folders) and [tags](./tags)
- [Share text and code](./pastes), or [shorten a URL](./short-links)
- [Choose your workspace appearance](./appearance)
- [Manage your account and export data](./account)
