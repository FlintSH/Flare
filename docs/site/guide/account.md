---
title: Account, email, and data
description: Manage your identity and sign-in details, verify or change email, check storage, and export your Flare data.
---

# Account, email, and data

If registration fails, correct the problem shown and choose **Create account** again. If you see **Account created**, choose **Sign in** and enter the email and password you just used. You don’t need to register again. After automatic sign-in, the form stays disabled until your files or the email verification page opens.

Your [roles](/admin/roles) determine which profile actions are available. Editing identity/avatar uses `profile.update`, default upload settings and upload profiles use `uploadProfiles.manage`, downloading account data requires `profile.export`, `files.read`, and `links.read` together, managing tokens uses `tokens.manage`, and managing webhooks uses `webhooks.manage`. Personal appearance uses `appearance.personal`, and choosing how your links preview under **Profile → Embeds** uses `files.share`. Missing controls can reflect your permissions; contact the person managing roles for your instance.

Select your avatar at the right of the dashboard bar and choose **Profile** to manage settings that belong to you. The same menu switches your [theme](./appearance#choose-your-workspace-theme) and signs you out. **Settings**, in the **Admin** menu, is the administrators' separate area for instance-wide behavior.

On a phone or narrow window, open the section menu at the top to see all your available Profile sections. On a wider screen, use the section list at the left; it stays within reach while you scroll. The descriptions follow your permissions. For example, if you can manage webhooks but not tokens, **Integrations** lists only webhooks and delivery history. Without permission to edit your profile, **Account** shows your roles.

| Section          | What it holds                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------------- |
| **Account**      | **Identity**: your name, avatar, email address and [vanity URL](#choose-a-vanity-url), then your roles        |
| **Security**     | **Sign-in security**, **Password**, **Active sessions** and **Login history**                                 |
| **Uploads**      | Your Default and your [upload profiles](./upload-profiles)                                                    |
| **Integrations** | [Connections](./screenshot-tools) (screenshot tools, API tokens, [agents](./agents)), webhooks and deliveries |
| **Embeds**       | How your links [preview in chat apps](./embeds)                                                               |
| **Invites**      | Your [invite links](./invites), unless you manage invites in **Users**                                        |
| **Your data**    | Storage, export, and deleting your account                                                                    |

The section and card address can be bookmarked, and browser Back and Forward return to earlier choices. Older addresses still work: `?section=appearance` opens **Account**, and links to the security cards under **Account** open them under **Security**.

Switching sections keeps unfinished edits available in the same page, but does not save them. Use each card's save action before leaving or reloading Profile.

<Screenshot src="/screenshots/preferences-grouping/profile-account-desktop.png" alt="Profile Account section showing Identity with the username, avatar, email address and vanity URL, followed by the demonstration account's Admin and Everyone roles" caption="Account holds your identity, then your roles." />

Verification, recovery-address enrollment, password recovery, and confirmed email-change flows remain available under their own identity and email-policy checks, even without `profile.update`. Role restrictions on application preferences do not remove those account-security paths.

## Protect your sign-in

**Profile → Security → Sign-in security** contains authenticator setup, recovery codes, and passkeys. [Follow the complete security guide](./security) to enable two-factor authentication, save a recovery method, and test passkey sign-in. These controls remain available without `profile.update` and require their own identity confirmation. Adding/removing sign-in methods and replacing recovery codes end existing browser sessions, so save any newly displayed recovery codes before signing in again.

**Require passkey to sign in** is a separate opt-in setting, off by default. It blocks password and SSO sign-in and gives you ten dedicated emergency codes, each capable of signing in with only your account email. Save these separately from authenticator recovery codes. Registration alone does not enable the requirement. [Enable it and prepare recovery](./security#require-a-passkey-for-sign-in).

## Login history and active sessions

Open **Profile → Security** and scroll to **Active sessions** or **Login history**. These account-security controls are available independently of `profile.update`; you do not need permission to manage other users. A session belongs to one completed browser sign-in, so several tabs in the same browser can share a session while another browser or private window has its own.

<Screenshot src="/screenshots/audit/sessions-desktop.webp" alt="Profile Security section showing active browser sessions, a This browser marker, Sign out on each other session, and Sign out everywhere else below the list" caption="Review the sign-in time, last activity, method, and recorded client details before signing a session out." />

### Sign out other browsers

1. In **Active sessions**, find the browser sign-in you want to end. Each shows the device, sign-in method, IP address, **Signed in**, **Last active** and **Expires**, with **Browser details** for the full browser description. The one you are using is marked **This browser**.
2. Choose **Sign out** on that session. It ends at once, without a confirmation, and **Signed out …** names the device. That browser loses access on its next request: a Flare tab left open there goes to the sign-in form on the next page it opens.
3. To end every session except this one, choose **Sign out everywhere else**, below the list. It also ends at once, and **Signed out 2 other sessions** says how many. You stay signed in here.
4. Use **Refresh** to reload the list after activity in another browser. If signing out fails, **Couldn’t sign out** gives the reason; an error does not confirm the session ended.

**This browser** has no **Sign out** button in the list. To end it, select your avatar and choose **Sign out**, or use **Sign out** at the top of **Profile** or under **Account** in the navigation sheet on a phone. Other browsers stay signed in. Every sign-out opens the local sign-in form (`/auth/login?local=1`), even if your instance normally redirects sign-in to SSO, so your provider doesn't sign you straight back in.

<Screenshot src="/screenshots/audit/revoke-session.webp" alt="Active sessions after Sign out on another browser: the toast Signed out names that browser's device, and its session is gone from the list" caption="Signing out another session keeps the browser you are using." />

<Screenshot src="/screenshots/audit/revoke-all.webp" alt="Active sessions after Sign out everywhere else: the toast Signed out 2 other sessions, and only the session marked This browser left in the list" caption="Sign out everywhere else keeps only this browser." />

Sessions expire 30 days after sign-in. **Last active** reflects authenticated server activity and is refreshed at most once per minute; it is not a precise timeline of every click. Browser/user-agent information and IP addresses describe the reported client, not a verified physical device or location. Several devices can share an IP, and an address can change. [Proxy configuration](/hosting/reverse-proxy#client-addresses-in-session-history) determines whether those addresses are trustworthy.

Signing a session out affects later authorization checks. It cannot recall a downloaded file, stop an already authorized response, or revoke an existing signed storage URL. It doesn't affect API tokens, screenshot tool connections, the account upload token, or [AI agents that signed in](./agents#what-else-disconnects-agents) through the browser: neither **Sign out** nor **Sign out everywhere else** disconnects them. When responding to a suspected compromise, also delete those [connections](./screenshot-tools#download-again-rename-or-remove) or replace their tokens and change your password, which ends every session and disconnects those agents, as described in the [security guide](./security).

### Switch accounts in the same tab

These lists show the currently signed-in account’s activity. Signing in as another account, or signing in again with a new browser session, reloads the lists and resets the history filter. The **This browser** marker is determined again for the new sign-in. Switching accounts cannot undo a sign-out already accepted by the server; check the original account’s sessions before retrying.

An open [file library](./library#change-accounts-or-sign-in-again) also reloads for the new account or session and clears its selections and dialogs, including when it detects a sign-in change made in another tab. Filters saved in the page address remain, so check them if the new account appears empty.

<Screenshot src="/screenshots/audit/account-switch.webp" alt="Active sessions after a same-tab account switch and new sign-in, with This browser marking the replacement session" caption="The replacement sign-in has its own current-browser marker. This real-server regression uses deliberately supplied, reserved example IP addresses to distinguish disposable sessions." />

### Review successful and failed sign-ins

**Login history** shows completed sign-in successes and recorded failures attributed to your account, with time, sign-in method, and available client details. Choose **All attempts**, **Successful**, or **Failed**. The card shows the latest five; **Load more attempts** adds 25 at a time. The list covers the last 90 days. History starts when this feature is installed; earlier logins cannot be reconstructed. Some failed sign-ins cannot be associated with an account and therefore do not appear in a personal history. The intermediate authenticator prompt is not a failed login. Rate-limited attempts and failures handled only by an external SSO provider may not appear. A failed attempt is not an active session.

<Screenshot src="/screenshots/audit/login-history.webp" alt="Login history showing successful and failed password attempts with timestamps, browser details, IP addresses, and an All attempts filter" caption="A failed attempt stays in history without becoming an active session." />

If you see an unfamiliar successful sign-in, sign that session out or choose **Sign out everywhere else**, change the affected sign-in credential, review your registered passkeys and your connections under **Profile → Integrations**, and contact your administrator. Repeated failures alone do not prove someone accessed your files; an administrator can investigate the [audit log](/admin/audit).

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/audit/sessions-mobile.webp" alt="Mobile Profile Security view showing the active-session list, the This browser marker, and Sign out controls" caption="The same session review and sign-out controls work on a phone." />
</div>

[Watch the session-management demonstration](/demos#review-and-revoke-browser-sessions). Existing installations require everyone to sign in again after the [session-tracking migration](/hosting/maintenance#sessions-and-audit-log-migration).

## See your roles

**Profile → Account** ends with **Your roles. Ask an administrator to change them.** and your current role badges. If your roles let you change people's roles (`users.roles`), it says **Your roles.** alone. Everyone applies automatically. Additional roles add permissions; a role name or color alone does not describe its authority. Ask the instance administrator to review a missing capability in [Roles](/admin/roles).

## Update your name and avatar

In **Profile → Account**, under **Identity**, update **Username** and choose **Save changes**, which becomes available once you edit a field. A username needs at least one character, the same rule as registration, setup, and **Users**. Earlier versions asked for two characters here, so a one-character name given during setup couldn't be saved again. The name can appear as uploader attribution on share pages when the administrator enables it.

Choose **Change avatar** and select a PNG, JPEG, GIF, or WebP image of at most 2 MB to update your photo. A larger file shows **File too large** and another format, such as SVG, HEIC, or AVIF, shows **Invalid file type**; nothing is uploaded, so resize or convert the image and try again. The server checks the same rules again and also checks that the content really is a PNG, JPEG, GIF, or WebP image, though not necessarily the one its name says: a JPEG saved as `photo.png` works. Earlier versions accepted an image of any type and size, but refused one whose content was another format than its name said. When your instance enforces [storage quotas](#check-storage-and-usage), the image must fit in your remaining space, although it isn't added to your used space. An avatar may appear wherever the instance presents your identity, so use an image you are comfortable associating with your account.

Anyone with the avatar link can view your picture, even on an instance with private storage. If an older picture still links to a private bucket and won’t load, choose **Change avatar** and upload it again.

If Flare refuses the image, **Couldn’t update avatar** gives its reason, for example **This would exceed your storage quota.** or **File content is not a PNG, JPEG, GIF, or WebP image.** When Flare gives no reason, it says **Try again.** Earlier versions said **Failed to upload avatar** whatever the reason.

Wait for the avatar save to finish. Your existing photo stays in place if publication fails. If your account is deleted or its profile-edit permission is removed while the upload is running, the new image is not published; any written bytes are retained for cleanup. Sign in again or ask the instance administrator about an access error before retrying.

An [AI agent you connected](./agents#before-you-allow-change-account-settings) with **Change account settings** can change your name and pick an avatar from your files. It can never change your email address, password, or sign-in security.

Changing your username does not automatically change file URL paths. For a memorable path, choose a [vanity URL](#choose-a-vanity-url).

## Choose a vanity URL

File links use your account's URL ID, as in `/{id}/filename`. A vanity URL puts a name of your choosing in its place.

1. Open **Profile → Account**. **Vanity URL** is at the bottom of **Identity**.
2. Enter the name you want and choose **Save**. **Vanity URL saved** confirms it.
3. To stop using it, choose **Clear**. **Vanity URL removed** confirms it.

The field keeps capital letters as you type them, because links use the vanity URL exactly as written; earlier versions turned everything into lowercase. Flare refuses a vanity URL that another account already uses as its vanity URL or URL ID, or that is your own URL ID, and says which.

Changing or clearing it can stop older vanity links from resolving. Links under your account's URL ID keep working. The links shown after an upload use the vanity URL. **Copy link** in the library and on a file's page copies the URL ID path, which keeps working when you change or clear the vanity URL.

## Change your password

Open **Profile → Security**. Under **Password**, enter your current password, choose a new password of at least eight characters and at most 72 UTF-8 bytes, and confirm it. If two-factor authentication is enabled, complete **Authenticator or recovery code** with a fresh code unless the form confirms a recent passkey or recovery-code sign-in already supplies that proof. **Update password** becomes available once you start filling in the form. Choose it, then sign in again; registered factors remain in place. The new password also cancels an email address change you haven't finished, and links Flare already emailed you, such as verification links, stop working.

If you require passkeys, confirm with a passkey or dedicated passkey-recovery sign-in within five minutes before changing the password; the current password is still needed to replace it. Updating or resetting the password preserves the requirement, so the new password alone still cannot sign you in.

If that recent sign-in expires while you fill in the form, **Update password** first reveals the code field and asks **Enter an authenticator or recovery code to continue.** Your entered passwords stay in the form; enter a fresh code and submit again. Flare checks the current confirmation requirements before sending the password change.

<Screenshot src="/screenshots/security/proof-expired.webp" alt="Change your password form preserves concealed password entries and asks for an authenticator or recovery code after recent sign-in proof expires" caption="The real form requests a fresh code before sending the change. This regression capture uses a disposable session with its sign-in time adjusted beyond five minutes; password values are masked." />

For an account managed entirely through SSO, change your identity-provider password with that provider. Flare's local password form requires an existing local password; it is not an SSO account-linking or local-password creation flow.

### Recover a forgotten password

If your instance offers password recovery, use the login page's password-recovery option, enter your account email address, and follow the emailed reset link. Recovery availability depends on the administrator's email configuration and policy. Resetting your password does not remove two-factor authentication, either recovery-code set, registered passkeys, or a passkey requirement. When passkeys are required, use a passkey or [dedicated passkey recovery code](./security#recover-when-required-passkeys-are-unavailable); resetting the password does not restore password or SSO sign-in.

Follow the result shown on the reset page. Invalid, expired, incomplete, or already used links require starting the recovery process again; on an incomplete link, choose **Request a new link**. If email recovery is unavailable, the recovery page says so; contact your instance administrator.

## Sign in with SSO

Your administrator may offer an OpenID Connect identity provider. Choose its sign-in button and complete the provider's flow. Account identity is based on the provider and its subject identifier, not merely the email address it returns.

An existing local account with a matching email is not automatically converted or linked to SSO. Continue using its password login. If your instance automatically redirects to SSO, `/auth/login?local=1` opens the local-login route.

There is currently no user-facing flow to link an existing local account to an SSO identity. An administrator precreating a local account with the same email also does not create that link.

## Verify your email

When email features are enabled, **Profile → Account** shows your address and verification status. Choose **Verify my email** if offered, complete any current-password confirmation, and open the message sent to your inbox.

For SSO accounts, Flare may require a recent SSO sign-in instead of a password before a sensitive email action. If prompted, sign in with the provider again and retry within five minutes. If Flare keeps asking right after you sign in, ask your administrator to check the server clocks: a sign-in timed ahead of the clock of the server checking it doesn't count.

If you require passkeys, starting email enrollment requires a recent passkey or dedicated passkey-recovery sign-in instead, including for SSO-only accounts. This confirmation does not waive mailbox verification.

Your administrator can make verification optional, require it for new users, or require it more broadly after a grace period. Follow the deadline shown in your account. If verification is required before continuing, the verification page provides the next available steps. Opened while you are signed out, it asks you to **Sign in** first so it can show your status. The confirmation link in the email works without signing in.

<Screenshot src="/screenshots/email/account.png" alt="Account email verification and address management controls" caption="Email features show their current status and the actions your instance allows." />

If the message does not arrive, check spam, confirm the address, and wait for the resend cooldown before requesting another. If you no longer control that inbox, contact the administrator rather than repeatedly requesting mail.

## Change your email address

When email features are disabled, edit the email field with your basic account information, confirm your current password and any **Authenticator or recovery code** requested, and save. The address change ends existing browser sessions. An SSO-only account instead needs a recent SSO or passkey sign-in.

With a passkey requirement enabled, both the basic and confirmed email-change flows require a passkey or dedicated passkey-recovery sign-in within five minutes. The address change keeps the requirement and both recovery-code sets; use your new email address with dedicated passkey recovery codes afterward.

If a recent sign-in expires while you edit the address, saving reveals the required password/code fields before changing the email. Your edits remain available; complete the requested confirmation and save again. An SSO-only account is asked to confirm with SSO again. If Flare cannot refresh the confirmation requirements, the change stays unsent until you can retry.

When email features are enabled:

1. Choose **Change email address** in the email controls.
2. Enter the new address and complete the requested identity confirmation. An account requiring passkeys needs a recent passkey or dedicated recovery sign-in.
3. Follow the confirmation links Flare sends.
4. If the instance requires approval from both addresses, check both your current and new inboxes.

Your current address remains active until the change is approved. The controls show the pending address and offer **Cancel pending change**. A policy requiring old-address approval may first require you to verify your current email.

An address another account uses is unavailable, whatever its capitalization. Only capitalization is ignored: `a_b@example.com` and `axb@example.com` are different addresses. Earlier versions read `_` and `%` as wildcards here and could refuse an address because it resembled another account's.

These behaviors depend on the administrator's [email settings](../admin/email). If the action is unavailable, use the explanation shown in the interface or contact the administrator.

## Check storage and usage

Open **Profile → Your data** to see space used, your available quota when enabled, total files, and shortened-link count. Sizes use binary units, so 1 GB is 1,024 MB. The usage bar highlights accounts approaching their quota.

**Uncapped storage** means the instance is not enforcing the displayed account quota. Physical disk or object-storage capacity and the maximum size of an individual upload still matter.

To free space, download anything you need and delete unwanted files. Switching files to private, moving them into folders, removing tags, or deleting short links does not reclaim uploaded-file storage.

[Creating or extracting an archive](./archives) also keeps the originals and adds the new outputs to your storage usage. Archive creation is a way to package selected files; it does not replace the personal data export below or an operator's complete backup.

<Screenshot src="/screenshots/workspace/profile-data.png" alt="Your data section showing storage usage, export, and account controls" caption="Review your usage and download your data before making permanent changes." />

## Export your data

Choose **Export all data** under **Profile → Your data**. Flare prepares the ZIP on the server, so you don't have to keep the page open: leave, close the tab, or sign out, and the export keeps going. Come back to **Profile → Your data** to download it.

While it works, the **Export** card shows what Flare is adding: your files, with how many are done (**2,104 of 5,330 files**), how much of their size has been read, and the names of the files going in now. The bar follows the size read, so one large video moves it as much as hundreds of small screenshots. Choose **Cancel** to stop; Flare deletes what it wrote. Last comes **Finishing up…**, while Flare adds `user-data.json` and closes the ZIP. When other accounts' exports are ahead of yours, the card says **Waiting for other exports…** until yours starts, and after a storage hiccup it says **Trying again…** while Flare starts it over.

<Screenshot src="/screenshots/data-export/export-running.png" alt="Export card while an export is prepared: Adding your files, 42.4 MB of 1.9 GB beside a progress bar, the names IMG_3024.jpg, IMG_2986.jpg and IMG_2799.jpg fading from newest to oldest, then 1,024 of 1,500 files, You can leave this page, and a Cancel button" caption="An export of a demonstration account with 1,500 files. The newest file name is at the top." />

When it finishes, the card says **Your export is ready** with the ZIP's size, how many files it holds, and when it will be deleted. Choose **Download** to save it. Your browser downloads it like any other file, with its own progress and pause, so even a very large export never has to fit in the page's memory; on local storage an interrupted download can resume where it stopped, and on S3 the download comes straight from the bucket. You can download it as many times as you like until it expires, and the saved name is `flare-data-export-` followed by the time the export started, in milliseconds, for example `flare-data-export-1767225600000.zip`. Choose **Delete** to remove it sooner.

<Screenshot src="/screenshots/data-export/export-ready.png" alt="Export card reading Your export is ready, 1.9 GB, 1,500 files, available until Dec 9, 4:56 PM, with Delete and Download buttons" caption="The finished export, ready to download until the time shown." />

Your administrator chooses how long finished exports are kept, from one hour to 30 days; a new instance keeps them for 3 days. Flare then deletes the ZIP from storage, and the card offers **Export all data** again. Your account has one export at a time. To make a fresh one, choose **Delete**, then **Export all data**. Deleting your account also deletes its export. A page left open shows the current state again when you come back to it, and its buttons only act on the export it shows: if another tab has started, replaced or deleted an export meanwhile, the page shows that one instead of changing it.

The archive contains:

- Your uploaded files under `files/`, in one folder per upload date (`files/2026-10-01/report.pdf`). Entries use each file's display name.
- `user-data.json` with basic account details, every file's metadata (including saved OCR text, its folder path such as `Work/Reports`, its tags, and `entry`, the name of its copy in the ZIP), and shortened URLs with click counts. Flare writes it after the files, so each `entry` names a file the ZIP holds; a file missing from storage has `"entry": null`.
- `skipped-files.txt`, only when some files were missing from storage, listing which ones are not in the ZIP.

The export includes files uploaded up to the moment you chose **Export all data**. Files you upload while it runs are left out; export again to include them. A file you delete while it runs is still included if Flare had already reached it, and otherwise left out; either way `user-data.json` describes exactly what the ZIP holds.

Two files with the same name from the same day both appear. The older one keeps the plain name and the others get a number before the extension: `report.pdf`, `report (2).pdf`, `report (3).pdf`. Names that differ only in capitals, such as `Report.PDF` and `report.pdf`, count as the same name, because Windows and macOS would otherwise overwrite one with the other when extracting. Photos, video, audio and other already compressed files are stored in the ZIP as they are, which keeps large exports fast; text and JSON are compressed.

This is a personal content export. It is not a full instance backup or a one-click restore package. It does not include upload profiles, appearance preferences, API credentials, webhook configuration, authenticator setup secrets, either recovery-code set, passkeys, the passkey requirement, active-session records, login history, or instance audit events. To keep an upload profile, choose **Export to file** in its menu under [**Profile → Uploads**](./upload-profiles#export-to-file-and-import).

### If an export fails or is missing files

- **A file missing from storage** is skipped and the rest of the export continues. A file on storage Flare can no longer reach, such as an old bucket after a storage change, fails the export instead, so an export never leaves it out without saying. The ready card says how many were missing, and `skipped-files.txt` lists them. Ask the administrator to check storage for them.
- **Storage fails or refuses**, for example during an outage, partway through, stops answering for 10 minutes, has broken settings, or the server restarts: Flare starts that export again by itself, up to three tries in all. If the last try fails too, the card shows **The export stopped before it finished.** with **Try again**. Flare never offers a ZIP with a cut-off file.
- **The Export card is missing**: exporting needs **Export account** (`profile.export`) together with **View files** and **View shortened links**. Ask an administrator about your roles. Losing any of them also stops you downloading an export that is already ready. On S3, a download link Flare already handed out keeps working until it expires, at most six hours later.
- **Sign in again to keep this page up to date.** means your session ended while the page was open. The export carries on; sign in and come back to **Profile → Your data**. Until then, the card's buttons stay off, so the page can't replace an export it can't see.
- **You no longer have access to exports.** means your role lost one of the permissions above while the page was open. The card's buttons turn off.
- **Couldn’t check on your export. Reload the page to try again.** means Flare refused the check for another reason. Reload the page.
- **Can’t reach Flare right now. Trying again…** means the page lost its connection. The export carries on on the server, and the card catches up once the connection is back.
- **Couldn’t start the export** gives the server's reason, for example **Permission denied** after your role changed.

Inspect the archive and open important files before deleting their originals.

### Earlier versions

Before this change, **Export all data** built the ZIP while the browser downloaded it, held the whole download in the tab's memory before saving it, and stopped if you closed or reloaded the tab; very large accounts could fail to export. `user-data.json` now also gives each file's `entry`, `folder` and `tags`. `GET /api/profile/export` still streams the ZIP as before for a browser session or the account's legacy upload token (named tokens can't use it; agents use [`export_account`](./agents#export-your-account) instead). Its old `id` parameter and the `/api/profile/export/progress` stream are gone.

An [AI agent you connected](./agents#export-your-account) can download the same ZIP through a one-time link. That link gives every file in your account to whoever has it, so read the guide before you ask for one.

## Integrations and connected tools

**Profile → Uploads** holds your Default and your [upload profiles](./upload-profiles).

**Profile → Embeds** chooses what chat apps and social networks show when you paste one of your links: the image or video on its own, or a card you write. See [embeds and link previews](./embeds).

In **Profile → Integrations**, your permissions determine which cards you see.

- **Connections** lists everything that uploads or acts for you: [screenshot tools](./screenshot-tools), [API tokens](./screenshot-tools#api-tokens-for-your-own-scripts), and [AI agents](./agents) while your instance's MCP server is on. **New connection** starts any of them. Choose a row to rename it, change what it may do and its upload settings, **Replace token** (**Download again** for a screenshot tool), or **Delete** it; choose an agent's row to edit its permissions or **Disconnect** it. **Older setups**, at the bottom, holds the account upload token that older tool setups use.
- **Webhooks** lists the services Flare notifies when an upload is ready, with **New webhook** to add a receiver. Each row has **Send test** and **Pause** (or **Enable**). Choose a webhook's row to open **Edit webhook**, where you can rename it, change its **Receiver URL**, **Replace secret**, or **Delete** it. The signing secret stays the same when you save. After **Replace secret**, events are signed with the new secret at once, so your receiver rejects them until you give it the new one. See [webhooks](../api/webhooks).
- **Delivery history** shows up to 50 deliveries, newest first. To check a receiver, choose **Send test** in its row. Create or enable a webhook first if none are active.

Forms open in dialogs, keeping the lists in place. Once you edit a form, <kbd>Esc</kbd> and clicking outside leave it open so you don't lose unsaved changes (while confirming **Replace token**, **Download again**, or **Replace secret**, <kbd>Esc</kbd> steps back to the form); use **Cancel** or the close button to discard it. Errors stay in the dialog so you can correct them. A new token or webhook secret is shown once, in the dialog, which closes only when you choose **Done**.

Give each tool, script and agent its own connection, so you can change or delete one without touching the others. While **Integrations** is the open section of Profile and its browser tab is visible, the page reloads its lists every five seconds, so delivery statuses update on their own. An error from a failed reload clears when a later one succeeds. Connections and webhooks belong to your account, including when the account has Administrator. Removing `tokens.manage` hides **Connections** and blocks managing them, but does not remove existing tokens or disconnect agents; their current operation permissions still decide what they can do.

## Invite people

When your roles include **Create invites**, **Profile → Invites** lets you create invite links so people can make their own account, even while registration is closed. You choose how many people each link admits and when it expires, then copy, track, and revoke your links in the same place. [Read the invite guide](./invites).

If you can also open **Users** (`users.read`), your invites are under **Users → Invites** instead, with everyone else's you may see, and Profile has no **Invites** section. Links to **Profile → Invites** take you there.

## Delete your account

Deleting your own account requires `profile.update` and removes its content even when `files.delete` is absent. The last-accessible-administrator safeguard also applies.

If you have [export access](#export-your-data), download and check your ZIP before deleting your account. Without export access, the deletion card and confirmation skip the export reminder. Ask an administrator for access first if you need a copy. If this is an administrator account, make sure another administrator can manage the instance before removing it.

Under **Profile → Your data**, choose **Delete account**. Choose **Keep account** to cancel. **Delete account permanently** removes your account, file records, short links, integrations, and invite links from Flare, then signs you out. Accounts that joined with your invites keep their accounts. The same database transaction saves per-file deletion audit evidence and cleanup work for your stored files and uploaded avatar. If that audit insert fails, the account deletion and cleanup work roll back together; ask the operator to resolve the database problem before retrying. A background worker removes those bytes after the account deletion succeeds and retries storage failures automatically. There is no account-restore button.

After deleting the account, Flare opens the local sign-in form (`/auth/login?local=1`), even if your instance normally redirects sign-in to SSO. On such an instance, earlier versions opened the usual sign-in page, where a still-active provider session could sign you straight into a new, empty account.

Storage cleanup can remain pending while the storage service is unavailable, its configuration has changed, or an operator must verify an older file's original storage location. An already-issued S3 link can still read an object until the worker removes it or the link expires. Account deletion removes its personal session/history records but does not erase retained instance audit events, operator backups, external caches, or avatars hosted by another service. Ask the operator to check [pending account cleanup](/hosting/maintenance#account-storage-cleanup) and their retention procedures if complete data removal matters for your use case.

For a normal end to a session, use **Sign out** instead of deleting the account.
