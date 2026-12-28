---
title: Appearance studio
description: Publish a new look, undo it, and get back in when custom code breaks Flare.
---

# Appearance studio

The studio is under **Settings → Appearance**. Your role needs [**View settings** and **Instance appearance**](./roles#permission-reference) for it, and **Administrator** for **Custom CSS and HTML** at the bottom of that screen.

## Publish and go back

**Publish appearance** changes every page at once, including the ones behind links people already have. What you hide under **Sharing** disappears there too. A new **Share style** is the exception and only [counts for later uploads](../guide/sharing#what-the-other-side-sees). Emails don't change, because their name and logo are set in **Settings → Email**.

**Default mode**, **Background** and **Corner radius** do nothing until you turn on **Use studio theme**. Without it, Flare uses the classic colors and normally opens dark. **Background** offers three patterns, not a picture of your own. **Typeface** only changes the instance name, so [set the font with CSS](#custom-css).

::: warning Restore previous deletes your draft
**Restore previous** swaps the live appearance with the one before it, and deletes your saved draft and unsaved edits without asking. Flare only remembers one earlier appearance, so export a pack before a big change.
:::

**Save settings** puts the favicon, the classic colors and your custom code live without a draft, and their earlier version is gone. Keep a copy of your code.

The line that credits Flare has its own switch, **Show credits footer** under **Settings → General**. **Share-page footer** in the studio only changes it on share pages.

## Appearance packs

An imported pack replaces your saved draft, name and logos included. A pack isn't a backup of the whole look, because it leaves out the favicon, the classic colors and your custom code.

## Custom CSS

After you save custom CSS or head HTML, open the sign-in page in a private window before you sign out. Your code runs there too, and if it hides the form, you need [the developer tools or the database](#recover-an-unusable-appearance) to get back in.

A plain selector is enough, because Flare adds `!important` to every declaration in your rules. For colors and corners, you can rely on these variables:

```text
--background --foreground --card --card-foreground --popover --popover-foreground
--primary --primary-foreground --secondary --secondary-foreground
--muted --muted-foreground --accent --accent-foreground
--destructive --destructive-foreground --border --input --ring --radius
```

Colors are HSL numbers without `hsl()`, and hex values don't work. Set a variable on `:root` for both modes, and below that on `.light` or `.dark` for one of them.

```css
:root {
  --primary: 262 83% 58%;
  --radius: 0.5rem;
}

.dark {
  --primary: 262 83% 70%;
}
```

To change the font, set `font-family` on `body, .flare-text`. With `body` alone, the instance name doesn't change. Other class names and `data-` attributes can change in any release, so look at your pages after an update.

## Head HTML

::: warning A script here acts as whoever opens the page
Head HTML runs for everyone who opens a shared file or folder, the sign-in page or the dashboard. A script in it can use that person's session, even an administrator's, and read the passwords they type. Only add code you understand.
:::

If you add analytics, have it leave out query strings. Once somebody enters a file's password, [the page's address contains it](../guide/sharing#passwords) (`?password=…`).

Leave out `<title>`, because on share pages it replaces the file's name in the tab. Flare drops anything that doesn't belong in a page's head, such as a `div`. `og:` tags don't reach most chat apps. Set [what a pasted link shows](../guide/sharing#what-a-pasted-link-shows) under **Embeds** instead.

Reload the page to see a change. Moving around in the dashboard only updates the CSS.

## Recover an unusable appearance

Open this address on your own hostname:

```text
https://files.example.com/dashboard/settings?section=appearance&recovery=1#advanced-styles
```

It opens Settings without your theme and custom code. If you have to sign in first, open the address again afterwards, because signing in takes you to the broken dashboard.

If your CSS breaks the sign-in page too, delete `<style id="custom-css">` in the browser's developer tools, sign in, and then open the address.

If that doesn't get you in, clear the custom code in the database. Run this in the folder with your Compose file. If that isn't the one from this handbook, [use its names](../hosting/maintenance).

```sh
docker compose exec -T db psql -U flare -d flare -At <<'SQL' | tee -a custom-code.txt
SELECT value #>> '{settings,advanced,customCSS}' FROM "Config" WHERE key = 'flare_config';
SELECT value #>> '{settings,advanced,customHead}' FROM "Config" WHERE key = 'flare_config';
UPDATE "Config"
SET value = jsonb_set(value, '{settings,advanced}', '{"customCSS":"","customHead":""}')
WHERE key = 'flare_config';
SQL
```

It saves your CSS and head HTML in `custom-code.txt` and ends with `UPDATE 1`. Then reload the sign-in page.
