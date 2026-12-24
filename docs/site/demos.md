---
title: Demos
description: Walk through real Flare screens, watch recorded workflows, and experiment with upload settings.
---

<script setup>
import { withBase } from 'vitepress'
</script>

# Demos

## Screen tour {#explore-the-workspace}

<DemoTour />

## Recordings {#watch-real-workflows}

Silent recordings of the real app with demonstration data.

### Everyday use

#### Upload a file, open it, copy the link

<video class="demo-video" controls playsinline preload="none" aria-label="Upload a file, open it, copy the link: 11-second silent Flare recording" :poster="withBase('/landing/desktop-dark-poster.webp')"><source type="video/mp4" :src="withBase('/landing/desktop-dark.mp4')" /><source type="video/webm" :src="withBase('/landing/desktop-dark.webm')" />Your browser does not support this video. Follow the steps below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. The file library is open with demonstration files. A picture is dragged in from outside the window, and the page shows **Drop files to upload**.
2. The file is dropped. A progress card shows its name, the bytes sent, and the upload speed, then **Upload complete** appears with **Open** and **Copy link**. The new file is first in the library.
3. **Open** shows the file on its share page, with its name, type, and size above the picture.
4. **Copy link** on the share page changes to **Link copied**.

Recorded in a real Flare instance with a disposable account and demonstration files. The pointer and the picture being dragged are drawn by the recorder. A second version made at phone width opens **Upload** from the menu, chooses a file, sends it, opens it, and copies its link.

</details>

#### Organize and upload

<video class="demo-video" controls playsinline preload="none" aria-label="Organize and upload: 19-second silent Flare recording" :src="withBase('/demos/organizing-demo.mp4')">Your browser does not support this video. Follow the steps below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. In **Files**, choose **New folder** and create a folder named Project launch. The new folder opens.
2. Go back to **All files**, choose **Unfiled**, select two files, and **Move** them into Project launch.
3. Open Project launch and create a Week 39 subfolder, which opens in turn.
4. Use **Upload here**. The Upload page opens with the folder button already on **Week 39**. Choose a project checklist; it uploads right away and appears under **1 file uploaded** with **Copy link**.
5. Choose **Open Week 39** above the list to see the checklist in its folder.

Moving a file preserves its individual share link. [Read the folders guide](./guide/folders).

</details>

#### Share a collection, then revoke access

<video class="demo-video" controls playsinline preload="none" aria-label="Share and revoke: 13-second silent Flare recording" :src="withBase('/demos/sharing-demo.mp4')">Your browser does not support this video. Follow the steps below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open a folder, choose **Share**, and choose **Create share link**. In the current app, **Create and copy link** copies the new link in the same step.
2. Open the shared folder link. It shows what any recipient sees: the public files, and a password-protected file as a generic locked tile.
3. Return to the folder, choose **Share**, and choose **Disable link**.
4. Revisit the link to confirm the shared page is unavailable.

Disabling a folder link does not revoke a file’s separate public URL. [Understand sharing boundaries](./guide/sharing).

</details>

#### Open a protected file

<video class="demo-video" controls playsinline preload="none" aria-label="Protected-file handoff: 10-second silent Flare recording" :src="withBase('/demos/protected-file-demo.mp4')">Your browser does not support this video. Follow the steps below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open a locked tile from a shared folder. The password page links back to the folder.
2. Enter an incorrect password; the file stays locked and its name stays hidden.
3. Enter the correct password to reveal the file and its normal viewer.

This flow is for a **public file protected by a password**. Private files are not included in a public folder share.

</details>

#### Browse a large library

<video class="demo-video" controls playsinline preload="none" aria-label="Browse a large library: silent Flare recording with demonstration files" :poster="withBase('/screenshots/timeline/library-desktop.webp')" :src="withBase('/demos/timeline-scroll.mp4')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open **Files** in the isolated demonstration account. The library shows **12,000 files** and its newest uploads from October 2026. The folder directory starts collapsed, leaving the file cards close to search.
2. Scroll down through the file cards. More files appear in the same continuous list, and the slim rail at the right shows the current upload period.
3. Drag the date rail to the middle of the upload history, then press End to jump to the oldest uploads, from July 2018. Each destination loads directly without stepping through intervening pages.
4. Return to the beginning, choose **Select**, and select visible files. Scroll until those cards leave the view; the selected count stays available in the selection bar. Return to the beginning and confirm the original cards remain selected.
5. Finish the selection with **Done** and search for **Northern lights**. The count becomes **1,000 files**. Clear the search to restore the full library.

This recording uses real application requests and a disposable account seeded with 12,000 demonstration files across several years. The upload dates and file contents are fixtures; the scrolling, date jumps, selection, and filtering are actual browser interactions. It does not measure the performance of your server or storage provider. [Follow the library guide](./guide/library#scroll-through-your-library) for keyboard controls, selection limits, and retry behavior.

</details>

#### Browse the same library on a phone

<div style="max-width: 390px; margin-inline: auto">
<video class="demo-video" controls playsinline preload="none" aria-label="Browse the same library on a phone: silent Flare recording at mobile width" :poster="withBase('/screenshots/timeline/library-mobile.webp')" :src="withBase('/demos/timeline-mobile.mp4')">Your browser does not support this video. Follow the transcript below.</video>
</div>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open the same demonstration library at a 390px viewport. The search field, filter, and sort buttons sit above the two-column cards; the folder directory starts collapsed.
2. Open the sort menu and choose **Browse by date…**. The **Browse by date** panel shows the date above its slider, starting at October 2026.
3. Scroll down through the newest uploads; the panel follows to September 2026.
4. Focus the slider and press End to reach July 2018, then Home to return to October 2026.

This is Chromium rendering the real application at mobile width, using the same local database as the desktop recording. It demonstrates the narrow layout and full-library date navigation; it is not a physical-phone or touch-gesture recording.

</details>

### Archives

#### Browse and extract an archive

<video class="demo-video" controls playsinline preload="none" aria-label="Browse and extract an archive: silent Flare recording" :src="withBase('/demos/archive-browse-extract.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. In Alex Morgan's demonstration library, open the menu for **Field kit.zip** and choose **Browse archive**. Flare displays four files and four folders. The arrow keys, **End**, and **Home** move focus through the folder list.
2. Search for **README** and select **guide/README.md**. Its text appears beside the matching path, with a **Download entry** action.
3. Search for **flare-icon** and select **images/flare-icon.png**. Flare previews the verified PNG directly from the archive.
4. Clear the search and choose **Extract all**. Select **Campaigns** under **Save to** and enter **Field kit unpacked** as **New folder name**.
5. Keep **Private (no profile)** and choose **Extract files**. **Archive extracted** confirms that four private files were saved and the original archive remains unchanged.
6. Choose **Open folder**. The wrapper contains **drafts**, **empty**, **guide**, and **images**. Open **guide** to see the new **README.md** and **checklist.csv** library files.

Today **Extract archive** picks the destination and profile with the same **Folder** and **Private** chips as **Create archive**, instead of the **Save to** list and **Upload profile** select. The app reads a real stored ZIP and publishes its new folder tree to the disposable database. The browser checks also verify the extracted bytes, the preserved empty directory, and the unchanged source archive. [Follow the archive guide](./guide/archives#browse-and-preview-entries) and [reproduce the checks](./contributing#archive-browser-checks-and-demos).

</details>

#### Preview files in a large archive

<video class="demo-video" controls playsinline preload="none" aria-label="Preview files in a large archive: silent Flare recording" :src="withBase('/demos/archive-large-preview.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open the menu for **Studio handoff.zip**, a 906 MB ZIP, and choose **Browse archive**. The listing appears at once: 20,025 files in 114 folders, 908 MB unpacked. **Extract all** is unavailable, and the line below it explains that the archive is larger than the 256 MB extraction limit.
2. Open **media** and select **share-walkthrough.webm**. The video plays inside the archive and jumps near its end without the rest of the archive being read.
3. Select **notification.wav** to show the audio player.
4. Return to **Archive root**, open **logs**, and select **server-2026-10-17.log**. Its first 256 KiB appear, and **Load more** adds the next 256 KiB of the 6 MB log.
5. Return to **Archive root**, open **photos** and then **2026-10**, and select the first image. **Expand** opens the full-screen viewer, and the right arrow moves to image 2 of 20.
6. Close the viewer; the image shown last is selected in the list. Search for **module-19999** to find one file among 20,000 project files.
7. Clear the search, return to **Archive root**, and open **projects**, **campaign-01**, and **src**. Pressing **End** in the list moves focus to **module-19968.ts**, the last of 417 files.

The archive is a disposable fixture generated for the check: 20 real Flare screenshots as photos, a real Flare recording as the video, a generated tone, a generated server log, 20,000 small project files, and a 900 MiB block of random data. It was uploaded through the normal chunked upload API to the local storage provider. The browser checks also confirm that seeking the video used partial (`206`) responses. [Read how Flare handles large archives](./guide/archives#large-archives).

</details>

#### Read a large TAR.GZ

<video class="demo-video" controls playsinline preload="none" aria-label="Read a large TAR.GZ: silent Flare recording" :src="withBase('/demos/archive-large-tgz.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open the menu for **Render outputs.tar.gz**, a 337 MB compressed archive, and choose **Browse archive**. A progress bar shows how much of the compressed data has been read, and the **frames** folder is listed while reading continues.
2. When reading finishes, the summary shows 81 files and 480 MB unpacked, and explains why **Extract all** is unavailable.
3. Search for **approved** and select **summary/approved-cut.md**, the last file in the archive. Its text appears in well under a second, because Flare resumes reading near the file instead of decompressing the archive from the start.

This TAR.GZ is a disposable generated fixture of 80 alternating log and random-data files plus a short summary at the end. TAR.GZ and GZIP files have no index, so the first read always takes time proportional to their size; later previews of the same archive start near the file while its index stays in memory.

</details>

#### Create an archive with a saved profile

<video class="demo-video" controls playsinline preload="none" aria-label="Create an archive with a saved profile: silent Flare recording" :src="withBase('/demos/archive-create.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. In **Files**, choose **Select** and select **Field notes.txt** and **Launch checklist.csv**.
2. Choose **Create archive**, enter **Launch handoff.zip**, leave **Format** on **ZIP**, and select **Campaigns** as the destination. The initial profile choice is **Private (no profile)**.
3. Explicitly select **Public handoff** under **Upload profile**. Review the summary: public visibility, **1 week, then private**, randomized URL filenames, Delivery share page, and one tag. The form warns that public outputs expose their contents.
4. Choose **Create archive**. **Archive created** confirms the new file without changing the originals.
5. Choose **Open archive**. The generated ZIP contains **Field notes.txt** and **Launch checklist.csv** at its root.

Today **Create archive** shows a collapsible **Selected files** summary and uses Upload-style **Private** and **Folder** chips instead of a **Save to** list and **Upload profile** select. This is a real stored ZIP generated from two private fixture files. The explicit profile makes the result public, applies the **Approved** tag, and sets expiration to make it private after one week. The server checks the displayed profile and effective settings before publication, including inherited defaults. The same browser suite separately exercises private TAR.GZ creation and profile-based extraction. [Review profile and privacy choices](./guide/archives#choose-an-upload-profile-deliberately) before packaging your own files.

</details>

#### Browse and download a shared archive

<video class="demo-video" controls playsinline preload="none" aria-label="Browse and download a shared archive: silent Flare recording" :src="withBase('/demos/archive-share-browse.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open the public **Field kit.zip** share page while signed out. The whole-file **Download** action sits beside the archive's name, and the page lists four files and four folders inline below it.
2. Open **guide** and select **README.md**. The text appears beside the folder contents.
3. Choose **Download entry**. The browser saves the actual **README.md** bytes and keeps the share page open.
4. Search for **flare-icon** and select **images/flare-icon.png**. The verified image appears without extracting files into an account.

This recording uses an anonymous visitor and a real unprotected public archive. The browser checks verify the downloaded bytes and that no **Extract all** action appears. Separate, unrecorded checks exercise protected-file access, reject missing or incorrect passwords, and deny unrelated visitors after the source becomes private. The guide includes the [password gate, unlocked page, and mobile captures](./guide/archives#browse-an-archive-shared-with-you). Existing file visibility and password rules apply to every shared entry request.

</details>

### People and roles

#### Invite someone with a role

<video class="demo-video" controls playsinline preload="none" aria-label="Invite someone with a role: silent Flare recording with the invite token blurred" :poster="withBase('/screenshots/invites/create-invite.webp')" :src="withBase('/demos/admin-invite.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. As the demonstration administrator **Alex Morgan**, open **Settings → Access → Invites**. Turn on **Let everyone create invites**, then choose **Save settings**. **Settings saved** confirms the change.
2. Open **Admin → Users** and choose the **Invites** tab. It shows **No invites yet**.
3. Choose **Create invite** and enter the note **For Sam Rivera**. Keep **Uses** at **1 person** and choose **7 days** under **Expires after**.
4. Select the **Admin** role. A warning explains that anyone using the link becomes a full administrator. Clear **Admin** and select **Moderator** instead.
5. Choose **Create invite link**. **Your invite link is ready** shows the link, blurred in this recording. Choose **Copy link**; the button changes to **Copied**. The summary reads **Single use**, the expiry date, and **Grants Moderator**.
6. Choose **Done**. **For Sam Rivera** appears as **Active** with **0 of 1 use** and the **Moderator** role.

Today the button in step 3 is **New invite**, and the dialog's button in step 5 is **Create invite**. **Copy and close** now combines Copy link and Done. This recording performs real settings and invite operations on an isolated instance whose registration is closed. Turning on the switch grants Create invites to the Everyone role. [Read the administrator guide](./admin/users#invite-links).

</details>

#### Join with an invite link

<video class="demo-video" controls playsinline preload="none" aria-label="Join with an invite link: silent Flare recording of a new account registration" :poster="withBase('/screenshots/invites/register-invite.webp')" :src="withBase('/demos/join-with-invite.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. In a separate signed-out browser, open the invite link from the previous recording.
2. **You’re invited** explains that **Alex Morgan invited you to join Flare** and lists the **Moderator** role.
3. Enter the username **Sam Rivera**, the demonstration address `sam@invite-demo.example`, and a password twice. The password is masked.
4. Choose **Create account**. Flare creates the account, signs in, and opens **Your files**. The bar shows **Users** because the invite granted Moderator, whose only administration page it is.

Afterward the single-use link is spent: opening it again shows **Invite unavailable** with **This invite link has already been used.** In **Users**, Sam’s account shows **Invited by Alex Morgan**. [Read what invited people see](./guide/invites#what-the-invited-person-sees).

</details>

#### Let members invite people

<video class="demo-video" controls playsinline preload="none" aria-label="Let members invite people: silent Flare recording of Profile Invites with the invite token blurred" :poster="withBase('/screenshots/invites/profile-invites.webp')" :src="withBase('/demos/member-invites.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. As the ordinary member **Jamie Rivera**, open **Profile → Invites**. The note explains the member limits: up to five active invites, each link works once and expires within 30 days.
2. Choose **Create invite** and enter the note **For Priya**. **Uses** offers only **1 person**.
3. Under **Expires after**, choose **1 day**. Longer choices such as **90 days** and **Never** are not offered to members.
4. Choose **Create invite link**, then **Copy link**. The link is blurred in this recording.
5. Choose **Done**. **For Priya** appears as **Active** with **Copy link** and **Revoke** buttons.

Today the button in step 2 is **New invite**, and the dialog's button in step 4 is **Create invite**. **Copy and close** now combines Copy link and Done. The member has no role picker because they cannot assign roles. [Read about member limits](./guide/invites#limits-for-members).

</details>

#### Create and assign a role

<video class="demo-video" controls playsinline preload="none" aria-label="Create and assign a role: 17-second silent Flare recording" :src="withBase('/demos/roles-demo.mp4')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open **Admin → Roles** and choose **Create role**.
2. Name the role **Content reviewer**, choose an amber color, and describe its purpose: “Review uploads and help keep the workspace tidy.” Set **Position** to `30`.
3. Search for **View users** and turn it on.
4. Search for **moderation**. Turn on **View all content** and **Edit all content**; leave **Delete all content** off.
5. Choose **Save role**. The role exists without any members yet.
6. Open **Admin → Users**, edit the demonstration account **Taylor Reed**, select **Content reviewer**, and choose **Save changes**.
7. Return to **Roles**, select **Content reviewer**, and confirm it shows **1 member** and the selected moderation permissions.

Today the button in step 1 is **New role**, and a role that is not saved yet is saved with **Create role**. This recording makes real role and account changes in an isolated instance. Everyone remains the shared baseline; the new role adds review/edit capabilities without granting deletion of other users' content or settings administration. [Read the role guide](./admin/roles) for hierarchy and permission details. The separate [roles lab](#roles-and-permissions-lab) below is a local simulation.

</details>

### Sign-in security and activity

#### Enable, use, and recover two-factor authentication

<video class="demo-video" controls playsinline preload="none" aria-label="Enable, use, and recover two-factor authentication: silent Flare recording" :src="withBase('/demos/two-factor-demo.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Sign in to the isolated **Alex Morgan** account and open **Profile → Account → Sign-in security**.
2. Choose **Set up authenticator**, confirm the current password, and choose **Continue**. The real setup dialog displays the QR code and manual key; both are concealed before the recording captures a frame.
3. Enter a current authenticator code and choose **Enable two-factor authentication**.
4. In **Save your recovery codes**, download the ten codes, select **I have saved my recovery codes somewhere safe.**, and choose **Done**. The recording conceals the code values; the test deletes the downloaded fixture file afterward.
5. Choose **Sign in again**, submit the email/password, then enter a fresh code at **Verify your identity**. The dashboard opens only after the second step.
6. Sign out, submit the password again, and choose **Use a recovery code**. One unused code opens the dashboard.
7. Sign out and try that same recovery code again. Flare rejects it. Enter a different unused code to regain access.
8. Return to **Sign-in security**. Choose **Replace recovery codes**. The recent recovery-code sign-in supplies identity proof, so no second code is needed. Save the replacement set and sign in again.
9. Sign in with a replacement recovery code. Choose **Turn off** and finish **Turn off two-factor authentication** using the recent recovery-code sign-in as identity proof. After signing in again, the password alone opens the dashboard.

This recording shows an earlier Profile layout, where **Sign-in security** sat under **Account**; today it is under **Profile → Security**, and the steps are otherwise the same. These are real enrollment, login, recovery, and removal operations against a disposable database. The authenticator code is generated by the test's TOTP client; no personal authenticator account is involved. QR/setup secrets, passwords, and recovery values are concealed throughout the capture. The recording stays at desktop width; the guide also shows real mobile captures, and the browser verification separately exercises recovery at 390px wide. [Follow the account security guide](./guide/security) for your own account, and [reproduce the checks](./contributing#security-browser-checks-and-demos) locally.

</details>

#### Create, use, and remove a passkey

<video class="demo-video" controls playsinline preload="none" aria-label="Create, use, and remove a passkey: silent Flare recording with a virtual authenticator" :src="withBase('/demos/passkey-demo.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Sign in to the isolated **Jamie Rivera** account and open **Sign-in security**.
2. Choose **Add a passkey**, name it **Personal laptop**, confirm the password, and choose **Create passkey**.
3. Registration succeeds and ends the previous sessions. Choose **Sign in again**, then **Sign in with a passkey**. The verified credential opens the dashboard without entering the account password.
4. Return to **Sign-in security** and inspect **Personal laptop** in the passkey list.
5. Choose its **Rename** action and save **My laptop passkey**. The recent passkey sign-in supplies identity proof, and renaming keeps the session open.
6. Choose **Remove**, confirm **Remove passkey**, then choose **Sign in again**.
7. Try **Sign in with a passkey** using the credential still held by the test device. Flare rejects the removed credential and stays signed out.

The app and server operations are real; **Chromium's virtual authenticator simulates the device**. It performs actual WebAuthn cryptographic ceremonies but does not display a physical device's fingerprint, face, PIN, or security-key prompt. Your browser/provider supplies those prompts on your own device. This recording demonstrates server registration, passwordless sign-in, renaming, and revocation; it is not a hardware compatibility test. [Add a passkey](./guide/security#add-a-passkey).

</details>

#### Require a passkey and recover access

<video class="demo-video" controls playsinline preload="none" aria-label="Require a passkey and recover access: silent Flare recording with a virtual authenticator" :src="withBase('/demos/passkey-required-demo.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Sign in to the isolated **Jamie Rivera** account, add **Required sign-in key**, and sign in again with that passkey.
2. Open **Sign-in security → Require passkey to sign in**. Review the password/authenticator/SSO restriction, then choose **Require passkey**. The recent passkey sign-in confirms the change.
3. In **Save your passkey recovery codes**, download the ten dedicated codes, select **I have saved my recovery codes somewhere safe.**, and choose **Done**. Values are concealed in the recording; the test deletes the downloaded fixture file. Existing browser sessions are invalidated.
4. Choose **Sign in again** and try the correct password. Flare refuses it and explains that a passkey is required. **Sign in with a passkey** opens the account; the requirement remains **Required**.
5. Sign out and choose **Use a passkey recovery code**. Enter the account email with different capitalization and one dedicated code, then choose **Sign in with recovery code**. The case-insensitive lookup succeeds: the dashboard opens without entering a password, and the requirement stays on.
6. Sign out and try that same code again. Flare rejects it. A different unused code restores access.
7. Open **Replace passkey recovery codes**, use the recent dedicated recovery sign-in as proof, and choose **Replace codes**. Save the replacement set before signing in again. An unused code from the old set is now rejected; a new code works.
8. Choose **Allow other sign-in methods → Allow other methods**. The fresh dedicated recovery sign-in confirms this explicit change. After signing in again, the password works and the dedicated recovery count is zero.

This is a real local account workflow; Chromium's virtual authenticator replaces the physical device. Password rejection and dedicated recovery use the actual server, with no mocked authentication responses. The same browser checks also verify rejection of stale sessions and last-key removal while required. The recording stays at desktop width; the guide includes separate mobile captures. It does not demonstrate a live external SSO provider or native biometric prompt. [Prepare required-passkey recovery](./guide/security#require-a-passkey-for-sign-in) before enabling it on your account.

</details>

#### Review and revoke browser sessions

<video class="demo-video" controls playsinline preload="none" aria-label="Review and revoke browser sessions: silent Flare recording" :src="withBase('/demos/session-management.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open **Profile → Account** on the isolated demonstration instance and scroll to **Active sessions**.
2. Review **This browser** and the other signed-in browser sessions, including their sign-in methods and activity times.
3. Inspect **Login history**, where a rejected demonstration password appears as **Failed** beside successful sign-ins.
4. Choose **Revoke session** on another browser and confirm **Revoke session**. The list reloads without that session; the browser check separately verifies its next authenticated request is rejected.
5. Choose **Revoke all sessions** and confirm **Revoke all and sign out**. The current browser returns to sign-in too.

This recording shows an earlier Profile layout. Today **Active sessions** and **Login history** are under **Profile → Security**; each other browser has **Sign out**, which ends it without a confirmation, and **Sign out everywhere else** ends every session except the one you are using, so you stay signed in. [The account guide](./guide/account#sign-out-other-browsers) has the current steps. The recording uses real browser sign-ins and server revocations against a disposable database. Signing out applies to subsequent protected requests; API credentials and previously issued storage URLs have separate lifetimes. [Follow the account guide](./guide/account#login-history-and-active-sessions). The recording stays at desktop width. Separate screenshots and browser checks in that guide cover the mobile controls.

</details>

#### Investigate instance activity

<video class="demo-video" controls playsinline preload="none" aria-label="Investigate instance activity: silent Flare audit-log recording" :src="withBase('/demos/audit-investigation.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. Open **Admin → Audit log** on the isolated demonstration instance with an administrator session.
2. Review recorded activity produced by a real demonstration upload, visibility changes, download, denied access, actual OCR of a generated receipt image, a rejected OCR request on a text file, deletion, role assignment, and settings change.
3. Enter **quarterly-report.txt** in **Search activity**, choose **Apply filters**, and expand a **File delete** event. The deleted filename and acting account remain recorded.
4. Review **Details** and request context. Choose **Clear filters**, open **Filters** and set **Outcome** to **Denied**. Close **Filters** and choose **Apply filters** to inspect refused requests.
5. Add **missing-demo-filename** to search and apply. Flare shows **No activity matches these filters**. Clear the filters and return to recent instance activity.

These screens display real events produced by demonstration operations. The setup uses API requests before opening the recorded audit page; the recording shows investigation of those events. The receipt image is generated test input, and the server performs real OCR; it is not a fabricated application screenshot. The audit log begins when the feature is installed, retains selected metadata, and does not capture every request outside Flare. It is not a tamper-evident ledger. [Read the audit guide](./admin/audit) for access, filtering, privacy, and retention; the guide also includes desktop and mobile screenshots. The recording stays at desktop width; mobile layout is covered by those separate captures and browser checks.

The audit guide also includes a [separate real-server archive investigation capture](./admin/audit), produced by creating, browsing, downloading from, and extracting an archive on the disposable instance. [Reproduce the combined archive/audit check](./contributing#sessions-and-audit-browser-checks-and-demos) to verify those events; they are separate from the recorded investigation above.

</details>

### AI agents

#### Connect an agent

<video class="demo-video" controls playsinline preload="none" aria-label="Connect an agent by signing in: 40-second silent Flare recording" :poster="withBase('/screenshots/agents/connect-agent-poster.webp')" :src="withBase('/demos/connect-agent.webm')">Your browser does not support this video. Follow the transcript below.</video>

<details class="demo-transcript">
<summary>Transcript</summary>

1. As the demonstration account **Alex**, open **Profile → Integrations**. The **Agents** card shows the **Server URL** of this local instance and, under **Connected agents**, one agent that signed in earlier: **Claude Code (flare)**. Choose **Connect an agent**.
2. The dialog opens on the steps for **Claude Code**. Choose **Codex** under **Client**. Its two steps appear: the command `codex mcp add flare --url http://localhost:3195/api/mcp`, and `codex mcp login flare` in case Codex does not start the sign-in itself. Copy the first command; its button shows a check mark. Choose **Done**.
3. Off screen, the Codex CLI runs the copied command in a terminal and opens the browser at Flare. The recording continues in the browser, which is already signed in as Alex.
4. Flare's **Connect an agent** screen says **Only allow a connection you started yourself.** and shows **Agent** Codex, **Returns to** this device, and **Account** Alex. **Read and upload** is selected under **Allowed actions**. Choose **Read only**, then **Allow**.
5. The browser returns to Codex, whose own page reads `Authentication complete. You may close this window.` In its terminal, Codex prints `Successfully logged in.`
6. Open **Profile → Integrations** again. **Codex** is now listed under **Connected agents** as a local app that is **Not used yet**, with the chips **Read files**, **Read file contents**, and **Read short links**, beside **Claude Code (flare)**.
7. Choose **Edit permissions** on Codex. The dialog shows **Read only** selected and the note that a removed permission applies on the agent's next call and an added one once the client reloads its tools. Choose **Read and upload**, then **Save**. **Permissions saved.** appears, and Codex gains the **Upload files** chip.
8. Choose **Disconnect** on Codex. **Agent disconnected.** appears and Codex is gone from the list; **Claude Code (flare)** stays.

This recording shows an earlier **Profile → Integrations** layout. Today agents are listed with your tools and tokens under **Connections**, and you start with **New connection → AI agent**. Choose **Copy link** to give your agent the server address or **Manual setup** to follow the client steps shown here. **Disconnect** now asks you to confirm. Presets on the consent screen now say when the agent can read private file contents. This recording is a real sign-in of Codex CLI 0.174.0 on a disposable instance: the registration, the consent, the tokens, the edit, and the disconnect all happened as shown. The terminal that ran Codex is not in the picture, and no token appears at any point, because signing in puts none on screen. [Follow the agents guide](./guide/agents).

</details>

## Roles and permissions lab

Removing a permission from one role does not deny a grant from another, and a named token needs both its scope and its owner's current permission. [Follow the real role workflow](./admin/roles#create-and-assign-a-role).

<RoleLab />

## Upload options lab

See which setting wins: Flare's starting values, your Default or another saved profile, or what one upload chooses, and what changes when a token or tool connection is set to a profile. [The order of settings](./guide/upload-profiles#understand-the-order-of-settings) has the full rules, including a connection's own settings.

<UploadLab />

## Build an API request

Generate curl, JavaScript, or Python examples with your instance address. The builder never asks for a token.

<ApiPlayground />
