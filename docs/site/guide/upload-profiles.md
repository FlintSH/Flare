---
title: Upload profiles and defaults
description: Save reusable sharing choices, understand inheritance, and use the same workflow in the browser and screenshot tools.
---

# Upload profiles and defaults

Managing saved profiles, importing/exporting recipes, choosing a profile in the browser, and selecting an account default requires `uploadProfiles.manage`. Without it, Upload uses your saved defaults automatically and hides the unavailable picker; your sharing permissions still apply. Archive dialogs keep their explicit private, no-profile fallback. Changing account upload defaults uses `profile.update`. Uploading with an existing profile still requires `files.upload`; a profile never grants a permission missing from your [roles](/admin/roles).

An upload profile saves how you want a new upload to behave. Make one for everyday screenshots, another for private work, and another for temporary clips. The same choices can follow uploads from the browser, pastes, screenshot tools, and your own integrations.

Open **Profile → Uploads** to manage profiles. [Try the upload-options lab](/demos#upload-options-lab) to explore how defaults combine before changing your account.

## Create your first profile

1. Open **Profile → Uploads**.
2. Choose **New profile** or a starter to open the profile editor in a modal dialog.
3. Give it a clear name.
4. Choose the values you want the profile to control. Leave other fields on **Inherit**.
5. Choose **Save profile**. It becomes available once the profile has a name and, for a saved profile, once you change something.
6. Choose **Make default** if it should apply when an upload does not explicitly select another profile.

The editor stays open after saving so you can choose **Make default** or download a tool configuration. Choose **Close** when finished. Closing before saving discards your unfinished changes; reopening a saved profile loads its saved settings. Selecting a saved profile or importing a recipe also opens this editor. Deleting a profile closes the editor and returns keyboard focus to **New profile**.

The built-in starters are starting points you can review and edit:

<Screenshot src="/screenshots/handbook/upload-profiles-modal.webp" alt="Upload profile modal with the Temporary clips starter selected and a Tags selector" caption="The Temporary clips starter opens in a modal with public visibility, a one-hour expiration, and Make private selected. Scroll inside the modal on smaller screens." />

| Starter                | Explicit choices                                                   |
| ---------------------- | ------------------------------------------------------------------ |
| **Public screenshots** | Public visibility, randomized filenames, Minimal share page.       |
| **Private work**       | Private visibility, deletion after one day, Delivery share page.   |
| **Temporary clips**    | Public visibility, make private after one hour, Framed share page. |

Fields not explicitly set by a starter still inherit your account or instance defaults. For example, Public screenshots does not explicitly turn off an existing account expiration. Review all choices before making any starter your default.

## Everything a profile can control

| Option          | Values                                                | What it changes                                                   |
| --------------- | ----------------------------------------------------- | ----------------------------------------------------------------- |
| Visibility      | Inherit, Public, Private                              | Who can open new uploads.                                         |
| Expiration      | Inherit, none, one hour, one day, one week, one month | A relative lifetime calculated when the upload starts.            |
| When it expires | Inherit, Delete file, Make private                    | Whether expiration removes the stored file or keeps it privately. |
| File naming     | Inherit, original name, random name                   | The filename portion of new file URLs.                            |
| Share page      | Inherit, Minimal, Framed, Delivery                    | The presentation used by new share pages.                         |
| Tags            | Your selected tags                                    | Organizational labels applied to new uploads.                     |

Passwords and folder destinations are chosen separately for individual uploads. They are not stored in profiles. A random URL name is not an access restriction: choose private visibility or password protection when access should be restricted.

## Understand the order of settings

Flare resolves an upload's choices in this order:

1. **Instance and account defaults** provide the starting values.
2. **The selected profile**, or your default profile, overrides the fields it explicitly sets.
3. **Allowed per-upload choices** override the result for that upload.

On **Upload** and **Paste**, the first button in the options row picks the profile:

- Your default profile, marked **(default)**, applies until you choose another.
- **No profile** bypasses the saved default and uses your account settings only. The button then reads **Profile** with a dashed outline.
- **A named profile** uses that profile for this upload.

Each profile in the menu lists what it does: visibility, expiration, original or random names, tags and share page style. The other buttons in the row show the effective visibility, expiration, folder and tags, and can override each for that upload.

To make the profile you picked your default without leaving the page, choose **Make … the default** in the same menu (**Use no profile by default** for **No profile**). The expiration button can likewise save its choice as your account default, but only when that default is what decides a plain upload's expiry; when your default profile sets the expiration or what happens then, the menu names it instead. See [changing defaults where you use them](./moving-around#change-defaults-where-you-use-them).

[Creating or extracting an archive](./archives#choose-an-upload-profile-deliberately) has a separate default: **Private (no profile)** creates private files without expiration and bypasses your account's saved default profile. You can explicitly select an owned profile in either archive dialog. Its normal settings and permissions then apply to the new outputs, while **Save to** independently chooses the destination. Review a public profile carefully: it can expose extracted files or the contents of a newly packaged archive even when the source files were private.

::: details Example: make one upload public without changing your default
Suppose your default profile is Private work. On Upload, open the button that reads **Private** and choose **Public**. This upload is public, but the profile still provides its one-day deletion rule and Delivery layout. Your saved default stays private. The page keeps your one-time choices after the upload, so choose **Use saved setting** under the visibility button, or reopen Upload, before the next private upload. To bypass all profile settings, choose **No profile** instead.
:::

::: details Example: turn off an inherited expiration
If your account default expires uploads after one day, leaving a profile's expiration on Inherit keeps that lifetime. Choose No expiration in the profile to override it. On the upload form, No expiration turns it off for just that upload; Use profile expiration restores the inherited behavior.
:::

Server limits, file restrictions, and quotas apply regardless of profiles. A profile does not raise your allowed file size or storage quota.

## Upload defaults {#account-upload-defaults}

Under **Profile → Uploads → Upload defaults**, you can set the values every upload starts from. A profile field left on **Inherit** uses the value here, so these apply to profile uploads too unless the profile sets its own:

- **Vanity URL:** use a memorable path in place of the account's generated ID.
- **New uploads are:** public or private.
- **Names in links:** the file's original name, or a random one that keeps the name out of the link.
- **Expire after:** never, one hour, one day, one week, or one month.
- **When a file expires:** delete it or set it to private.

<Screenshot src="/screenshots/preferences/profile-upload-defaults.png" alt="Upload defaults in Profile for a new account: Vanity URL, then four rows each set to Instance default, naming Private, Original name, One week and Delete file" caption="A new account follows the instance's defaults until it chooses its own." />

Each of the last four starts on **Instance default**, which names what your instance gives, for example **Instance default (Public)**. Your administrator sets those under [Settings → Storage](/hosting/storage#defaults-for-new-uploads), or in a [config file](/hosting/configuration#config-file) kept with the server, and a change reaches every account still on **Instance default**. Choose a value to keep it whatever the instance's default becomes, or choose **Instance default** again to follow it.

Accounts that existed before instance defaults keep the values they had as their own choices, including **Public** for new uploads, because Flare can't tell a value someone chose from one they never touched. Nothing changes for them until they pick **Instance default**. New accounts start on **Instance default** for all four.

If the instance's default expires files with an action your role can't use, such as deleting without `files.delete`, your uploads get no expiry from it rather than being refused, and Upload shows **Never**. A profile or upload that picks only an action your role can use, such as **Make it private**, keeps the instance's length with that action. An expiry you, a profile or the upload chose is refused as before, so nothing set to expire is kept by accident.

The vanity path is account-wide and is separate from profiles. Changing or clearing it can stop older vanity links from resolving. Generated account-ID file paths remain a separate way to resolve the files. The links shown after an upload use the vanity path. **Copy link** in the library and on a file's page copies the account-ID path, which keeps working when you change or clear the vanity path.

## Connect a saved profile to a tool

On a saved profile, use **Use this profile in your tools** to download a configuration or script for ShareX, Bash, Flameshot, Spectacle, or iTake. The file includes your account upload token and selects that profile automatically. ShareX and Bash download at once. Flameshot, Spectacle, and iTake open the same setup dialog as the general [screenshot tools](./screenshot-tools), so you can choose Wayland support, a screen recording, or any other option for the profile. The buttons appear only when your role has both `files.upload` and `tokens.manage`, like the general tools.

Downloads from the general **Screenshot tools** section use your account's default behavior instead. This is useful if you want changing your default profile to change how those tools upload.

For custom integrations, a [named API token](../api/authentication) can be bound to a profile. A bound token cannot select another profile or override its upload settings. Deleting that profile makes uploads with the bound token fail until the integration is reconfigured.

An [AI agent you connected](./agents#before-you-allow-change-account-settings) with **Change account settings** can create, change, and delete your profiles, choose the default, and change the [account upload defaults](#account-upload-defaults). A token bound to a profile cannot, even with that action.

## Edit or delete a profile

Edits apply to future uploads. They do not change the visibility, expiration, naming, tags, or stored style of existing files. An in-progress chunked upload uses the settings captured when it started, even if you edit the profile during transfer.

Archive creation and extraction also check the profile and effective settings shown in the dialog, including any inherited account or instance defaults. A relevant default or sharing permission changing can require another review even when the saved profile itself was not edited. If those settings change before submission or during processing, the operation fails without publishing outputs. Review the refreshed summary and submit again. The fixed **Private (no profile)** archive option does not inherit these defaults.

If another session changes a profile while you are editing, Flare checks the saved revision rather than silently overwriting the newer version. Reload the latest profile and reapply your intended changes. Deleting a tag counts as such a change for every profile that selects it: Flare takes the tag out of those profiles and keeps their other settings.

Before deleting a profile, update clients that select it explicitly and any bound tokens. A missing profile is an error rather than an automatic switch to weaker settings.

A saved profile can hold a setting this version of Flare doesn't have, such as the retired copy format. Flare leaves it out when it reads the profile. If a saved setting has a value Flare can't read, uploads that use the profile fail with **Upload could not be completed.** and the server logs which setting it couldn't read, so tell your administrator. Earlier versions answered those uploads with **Invalid upload options.**, as if the upload itself had asked for something wrong, and logged nothing.

## Export and import a recipe

**Export** downloads a versioned JSON recipe containing the name and settings. **Import recipe** creates a separate saved profile for review without making it your default. Recipes exclude credentials, passwords, and the profile's own identifier.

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

Recipes can be up to 64 KiB (65,536 bytes). **Import recipe** refuses a larger file, and `POST /api/upload-profiles` answers `413` to a larger request, whether it carries a recipe or a new profile. Recipes with tags contain account-specific tag IDs. Those tags must belong to the importing account and still exist. Remove tags from a recipe intended for another account, then let that person select their own labels after import. Unsupported versions and unknown fields are rejected.

Recipes are configuration, not an export of uploaded files. Use [account data export](./account#export-your-data) to download your content.

On **Upload** and **Paste**, each button in the options row shows the effective setting, including one-time overrides and the action taken at expiry, such as **Deleted after 1 day**. A changed button is highlighted with a dot; **Use saved setting** in its menu returns it to the profile's value. Earlier versions showed one summary sentence under an **Upload profile** select and kept the overrides in a closed **Upload options** or **Sharing options** section.
