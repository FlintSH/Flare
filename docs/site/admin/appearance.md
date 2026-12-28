---
title: Appearance studio
description: Publish a new look, undo it, and get back in when custom code breaks Flare.
---

# Appearance studio

You'll find the studio under **Settings → Appearance** if your role has [**View settings** and **Instance appearance**](./roles#permission-reference). **Custom CSS and HTML**, further down on that screen, needs an **Administrator**.

Anything you choose under **Theme** (colors, **Default mode**, **Background**, **Corner radius**, **Typeface**) only works while **Use studio theme** is on. With it off, Flare uses the classic colors and normally opens dark. **Typeface** only changes the instance name. For all other text, [use CSS](#custom-css).

## Publish a look or undo it {#publish-and-go-back}

**Publish appearance** changes every page at once, even the ones behind links people already have. A new **Share style** is different: it [only counts for later uploads](../guide/sharing#what-the-other-side-sees). Emails have their own name and logo under **Settings → Email**.

::: warning Restore previous deletes your draft
**Restore previous** swaps the live appearance with the one before it. It doesn't ask first, and your saved draft and unsaved edits are gone. You can only go back one step, so export a pack before a big change.
:::

The favicon, the classic colors and your custom code have no draft. **Save settings** puts them live and replaces what was there, so keep a copy of your code.

To hide the line that credits Flare, turn off **Show credits footer** under **Settings → General**.

## Appearance packs

A pack has everything from the studio in one file, but not the favicon, the classic colors or your custom code. Importing one replaces your saved draft, even the name and logos.

## Custom CSS

Your CSS and head HTML also run on the sign-in page. Open that page in a private window after you save, and don't sign out before you've seen the form. If your code hides it and you're signed out, only [the developer tools or the database](#recover-an-unusable-appearance) get you back in.

Plain selectors are enough: Flare adds `!important` to every declaration in your rules. For colors and corners, you can rely on these variables:

```text
--background --foreground --card --card-foreground --popover --popover-foreground
--primary --primary-foreground --secondary --secondary-foreground
--muted --muted-foreground --accent --accent-foreground
--destructive --destructive-foreground --border --input --ring --radius
```

Colors are HSL numbers without `hsl()` (hex values don't work). What you set on `:root` applies in light and dark mode. To change only one of them, add a `.light` or `.dark` rule below it:

```css
:root {
  --primary: 262 83% 58%;
  --radius: 0.5rem;
}

.dark {
  --primary: 262 83% 70%;
}
```

To change the font, set `font-family` on `body, .flare-text` (the instance name doesn't follow `body`). Other class names and `data-` attributes can change with any release.

## Head HTML

::: warning A script here acts as whoever opens the page
Head HTML runs for everyone who opens a shared file or folder, the sign-in page or the dashboard. A script in it can use that person's session, even an administrator's, and read the passwords they type.
:::

If you add analytics, make sure they don't record query strings. Once somebody has typed a file's password, [it's in the page's address](../guide/sharing#passwords) (`?password=…`).

To change [what a pasted link shows](../guide/sharing#what-a-pasted-link-shows), use **Embeds** in the studio. When the link goes to a file, most chat apps never see `og:` tags from here. Leave out `<title>`: on share pages it replaces the file's name in the tab.

Reload the page to see a change to your head HTML.

## Get back in when your changes break Flare {#recover-an-unusable-appearance}

Open this address with your own hostname:

```text
https://files.example.com/dashboard/settings?section=appearance&recovery=1#advanced-styles
```

You get Settings without your theme and custom code. If you have to sign in first, you land on the broken dashboard. Open the address once more from there.

If your CSS breaks the sign-in page too, delete `<style id="custom-css">` in your browser's developer tools. Then sign in and open the address.

If that doesn't get you in, clear the custom code in the database. Run this in the folder with your Compose file. It saves a copy in `custom-code.txt` first. If your Compose file isn't the one from this handbook, change `db` and `flare` in the first line to [its names](../hosting/maintenance).

```sh
docker compose exec -T db psql -U flare -d flare -At <<'SQL' | tee -a custom-code.txt
SELECT value #>> '{settings,advanced,customCSS}' FROM "Config" WHERE key = 'flare_config';
SELECT value #>> '{settings,advanced,customHead}' FROM "Config" WHERE key = 'flare_config';
UPDATE "Config"
SET value = jsonb_set(value, '{settings,advanced}', '{"customCSS":"","customHead":""}')
WHERE key = 'flare_config';
SQL
```

When the last line says `UPDATE 1`, reload the sign-in page.
