---
title: Upload profiles and defaults
description: Choose what new uploads get, save it as your Default or as named profiles, and use the same settings on Upload, Paste, screenshot tools and API tokens.
---

# Upload profiles and defaults

Upload settings decide what a new file gets: who can open it, when it expires, which folder it goes into, its tags, how its link is named and how its share page looks. You set them in one place, with the same buttons everywhere: on **Upload** and **Paste**, on your **Default**, on each saved profile, and on each [connection](./screenshot-tools) that uploads for you.

- **Your Default** applies to uploads, pastes and connections unless you choose another profile.
- **A profile** is a named set of settings, such as **Screenshots** or **Client handoff**, that an upload or a connection can pick instead.

Saving profiles, choosing one on **Upload** and **Paste**, and choosing which profile is the Default need `uploadProfiles.manage`. Without it, uploads use your Default, and with `profile.update` you can still change its expiry and file naming. Uploading with any settings needs `files.upload`, and a profile never grants a permission your [roles](/admin/roles) leave out.

[Try the upload-options lab](/demos#upload-options-lab) to explore how saved settings and one-off choices combine before changing your account.

## The settings

The same buttons, called chips, appear wherever settings are chosen. Each shows its current value. A chip you changed is marked with a dot, and its menu offers a way back: **Use saved setting** on **Upload** and **Paste**, **Use inherited setting** on a profile or a connection. Your Default's chips have no dot and no way back, because nothing sits under them.

A chip with one choice, such as **Access**, **Expires** or **Folder**, closes as soon as you pick. **Tags** and **More** stay open so you can choose several things; click outside or press <kbd>Esc</kbd> to close them. While you are naming a new folder or typing a tag name in a chip, <kbd>Esc</kbd> takes that back and keeps the list open; the next <kbd>Esc</kbd> closes it.

| Chip        | Values                                                                                                                                                                                                                                                                 | Needs                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Access**  | **Public** lets anyone with the link open the file. **Private** limits access to you and accounts with `content.read`, including Administrator. You can password-protect public files on **Upload** and **Paste**.                                                     | `files.share`. Without it the chip is a plain **Private** label and uploads are private. |
| **Expires** | **Never**, **After 1 hour** to **After 1 month**, then **Delete it** or **Make it private**. On **Upload** and **Paste**, **Pick a date…** sets a fixed date and time.                                                                                                 | `files.delete` for **Delete it**, `files.share` for **Make it private**                  |
| **Folder**  | **Unfiled** or one of your folders. **New folder** in its list creates one and selects it; a name that is already a folder there selects that folder. With six or more folders, **Find a folder…** narrows the list, and a name it doesn't find offers **Create “…”**. | `folders.manage`                                                                         |
| **Tags**    | Up to 20 of your tags. Type a name that doesn't exist yet and choose **Create “…”**, or press <kbd>Enter</kbd>, to make the tag and select it.                                                                                                                         | `tags.manage`                                                                            |
| **More**    | **File naming**: **Original names** or **Random names**. **Share page**: **Minimal**, **Framed** or **Delivery**.                                                                                                                                                      |                                                                                          |

Where each chip appears:

- **Upload and Paste** show **Profile**, **Access**, **Expires**, **Folder** and **Tags**. File naming and the share page come from the profile in use; change them in the profile or your Default.
- **Your Default and each profile** show **Access**, **Expires**, **Folder**, **Tags** and **More**.
- **A connection** shows **Profile** first, then the same chips as a profile.

Passwords and fixed dates belong to a single upload and are never saved in the Default, a profile or a connection. A random link name is not an access restriction: choose **Private** or a password when access should be restricted. A chip your role can't use is not shown.

## Your Default {#account-upload-defaults}

Open **Profile → Uploads**. The **Upload profiles** card lists your **Default** first, then your other profiles, each with a line saying what it does, such as **Private · Never expires · into Receipts · blog, wip and 2 more**. Tags are named in alphabetical order, two at most, then **and 2 more** for the rest.

1. Choose the **Default** row. The editor is titled **Default** and says **Uploads, pastes and tools without their own settings use it.**
2. Change the chips you want.
3. Choose **Save**. It becomes available once you change something. **Default saved** confirms it.

Search goes straight to this editor: type `default upload settings` or `default access` and choose **Default upload settings**. The address `/dashboard/profile?section=uploads&new=default` opens it too.

The first time you save the Default, Flare creates a profile named **Default** to hold it and makes it the default. It stays the first row, titled **Default**, and has no menu: you edit it, and there is nothing to delete or export. No other profile can be named **Default**; the editor answers **The Default already has that name.**

To make another profile's settings your Default, open its menu, **More for …** (**⋯**), and choose **Use as default**. Flare copies that profile's settings into the Default, and **Default now matches …** confirms it with **Undo**, which puts back what the Default held. The profile stays in the list under its own name, and editing it later doesn't change the Default.

### When a named profile is your Default

Your Default can also be a profile with its own name, for example one made the default through the [API](/api/endpoint-inventory) or by an [AI agent](./agents). Its row is first, shows its name with a **Default** badge, and its editor says **Your Default. Uploads, pastes and tools without their own settings use it.** Then **Use as default** in each profile's menu is a tick: tick it on another profile to make that one the default (**… is now the default**), or untick it on the default to have none (**… is no longer the default**). With no default profile, uploads that pick nothing use your account's own settings and Flare's starting values, the first row is **Default** again, and **Use as default** copies into it as described above. If the change fails, **Couldn’t change the default** says why.

### Without the upload profiles permission

A role with `profile.update` but not `uploadProfiles.manage` sees **Default upload settings** with one **Default** row. Its editor has **Expires** and **File naming** only, and says **Other settings need the “Manage upload profiles” permission.** Saving changes your account's own expiry and naming, which every upload starts from.

On **Upload** and **Paste**, the same role finds **Save as default** at the end of the **Expires** menu when the expiry picked differs from the saved one. It saves that expiry; **Default expiry saved** confirms it with **Undo**. A date from **Pick a date…** can't be saved, and the item doesn't appear while a default profile, set by an administrator or an agent, decides the expiry.

A role with neither permission sees **Your role can’t change upload settings.** and uploads with whatever the Default holds.

## Create a profile

1. Open **Profile → Uploads** and choose **New profile**.
2. Enter a **Name**, up to 80 characters. **Default** is taken by your Default.
3. Set the chips the profile should decide. A chip you leave alone is inherited from your account's own settings and Flare's starting values, not from your Default.
4. Choose **Save**. **… saved** confirms it, and the profile joins the list.

To start from a named profile, choose **More for …** → **Duplicate**. Enter a new **Name**, adjust the chips and choose **Save**. The copy keeps the original’s saved choices, including folders and tags. Inherited settings stay inherited. Your Default and existing connections stay as they were.

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/preferences/duplicate-profile.webp" alt="Duplicate profile on a phone with the new name Design previews, private access, deletion after one week and random names" caption="Change any of the copied settings before saving the new profile." />
</div>

You can also save what you already chose on **Upload**: see the next section. Search starts the same form with phrases such as `new upload profile` or `create preset`.

## Save from the Upload page

On **Upload** and **Paste**, the **Profile** chip reads **Default** until you pick a profile. Its menu, **Upload profile**, lists **Default** first, then your other profiles by name, each with a line saying what it does (on a phone, the names alone). A named profile that is your Default is the **Default** row, not listed a second time. Under them:

- **Save as profile…** asks for a **Profile name** and saves what the chips show now as a new profile. **Saved as …** confirms it, and the new profile becomes the one in use. A password or a date from **Pick a date…** stays with this upload only, and the notice says so.
- **Save as default** saves what the chips show now as your Default. It appears only when that would change the Default. **Default saved** confirms it, with **Undo**.
- **Manage profiles** opens **Upload profiles** over the page, so the chips keep what you chose. Choose **Done** to return.

**Undo** puts back what the Default held before. If you changed the Default again in this tab since then, from the chips or **Profile**, the notice says **Nothing undone** instead of overwriting the newer choice. If undoing fails, the notice offers **Try again**, unless the server refused the old value, for example because its profile was deleted since.

## Understand the order of settings

Each upload's settings are worked out in layers. A later layer wins for every setting it sets:

1. **Flare's starting values:** public, never expires, original names, unfiled, no tags, and the instance's share page style.
2. **Your account's own settings:** the expiry and file naming under **Default upload settings**, or saved by an earlier version of Flare.
3. **A profile:** the one a connection is set to, else the one the upload picks, else your Default.
4. **A connection's own settings:** the chips you changed on that connection.
5. **What the upload asks for:** chips you changed on **Upload** or **Paste**, or fields an API request sends.

A connection with settings of its own refuses a request that asks for different ones. See [connections](./screenshot-tools#what-a-connections-settings-do).

::: details Example: make one upload public without changing your Default
Suppose your Default is private and deletes files after a day. On **Upload**, open **Access** and choose **Public**. This upload is public, and still deleted after a day. Your Default stays private. The page keeps your one-off choice until you leave it, so choose **Use saved setting** under **Access** before the next private upload.
:::

::: details Example: turn off an inherited expiration
If your account's own settings expire uploads after one day, a profile whose **Expires** chip you left alone keeps that lifetime. Choose **Never** in the profile to override it. On **Upload** or **Paste**, **Never** turns it off for that upload only.
:::

[Creating or extracting an archive](./archives#choose-an-upload-profile-deliberately) has its own starting point: **Private** (**Private (no profile)** when extracting) creates private files without expiration and skips your Default. You can pick a profile there; the dialog's **Folder** chip (or **Save to** when extracting) still decides the folder, even when the profile names one.

Server limits, file restrictions and quotas apply whatever the settings say. A profile does not raise your allowed file size or storage quota.

## Use settings in tools and tokens

Every screenshot tool, script and API token that uploads is a connection under **Profile → Integrations**, with its own **Upload settings**. Leave them alone and the connection follows your Default as it is when each file arrives. Pick a profile or change a chip and the connection always uploads with those settings. Changing a connection's settings never needs a new download. [Connect a screenshot tool](./screenshot-tools) or [create an API token](./screenshot-tools#api-tokens-for-your-own-scripts) to set one up.

An [AI agent you connected](./agents#before-you-allow-change-account-settings) with **Change account settings** can create, change and delete your profiles, choose the Default, and change your account's own upload settings. A token with upload settings of its own cannot, even with that action.

## Edit or delete a profile

Choose a profile's row to open **Edit profile**. Under the chips, **Used by …** names the connections that upload with it. Edits apply to future uploads. They don't change the visibility, expiration, naming, tags, folder or share page of existing files. A large upload in progress keeps the settings it started with.

To delete one, choose **More for …** and **Delete**. **Delete …?** says what changes, in at most three lines: the connections that use the profile keep its settings (for example **ShareX and CI keep these settings.**), what new uploads will be when it was your Default (**New uploads will be …**), and **Files already uploaded stay as they are.** Choose **Delete**; **… deleted** confirms it.

Those connections go on uploading exactly as before: the profile's settings are copied onto each one as its own, and the connection still refuses requests that ask for other settings. Open a connection under **Profile → Integrations** to change them. Your plain **Default** row has no **Delete**.

A connection still bound to a profile that no longer exists shows **Its upload profile was deleted, so uploads fail.** in **Profile → Integrations**. Choose **Use the Default** in its row, or open it and save new settings.

If you delete a folder or tag a profile uses, the profile keeps its other settings: a missing folder means unfiled, and the tag is taken out of the profile.

If another session changes a profile while you edit it, Flare refuses to write over the newer version. Reload the list and make your change again.

A saved profile can hold a setting this version of Flare doesn't have, such as the retired copy format. Flare leaves it out when it reads the profile. If a saved setting has a value Flare can't read, uploads that use the profile fail with **Upload could not be completed.** and the server logs which setting it couldn't read, so tell your administrator.

## Export to file and import

In a profile's row menu, **Export to file** downloads `flare-upload-profile.json` with the profile's name and settings. It holds no password, token or account details.

To use it, choose **New profile**, then **Import from file**, and pick the file. The editor fills in the name and chips from it, and nothing is saved until you choose **Save**. Tags and a folder that aren't in your account are left out, and the editor says so, for example **Left out 2 tags and the folder, which aren’t in your account.** A file that isn't an exported profile, or is larger than 64 KiB (65,536 bytes), shows **Choose an exported profile JSON file up to 64 KiB.** So does a file exported by 2.0.0 that still has `copyFormat`; take that setting out and import it again.

```json
{
  "format": "flare-upload-profile",
  "version": 1,
  "profile": {
    "name": "24-hour screenshots",
    "options": {
      "visibility": "PUBLIC",
      "expiration": "DAY",
      "expiryAction": "DELETE",
      "randomizeFileUrls": true,
      "shareStyle": "minimal"
    }
  }
}
```

The file is configuration, not an export of uploaded files. Use [account data export](./account#export-your-data) to download your content.
