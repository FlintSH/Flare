---
title: Make your workspace comfortable
description: Choose a personal light, dark, or system theme and understand how instance branding and share-page styles fit together.
---

# Make your workspace comfortable

Changing personal appearance requires `appearance.personal`. Instance branding is a separate permission, `appearance.manage`, which can be delegated through [roles](/admin/roles) without giving full Administrator access.

Every account can choose how the signed-in workspace looks. Administrators can also change the instance's identity, colors, typography, surfaces, and public share pages. Those are separate settings with different scopes.

<Screenshot src="/screenshots/preferences-grouping/profile-account-desktop.png" alt="Account settings with personal workspace theme choices below identity and password controls" caption="Your personal workspace theme lives in Profile → Account and follows your account across devices." />

## Choose your workspace theme

1. Open **Profile → Account**. On a phone, choose **Account** from the section menu at the top.
2. Choose the **Appearance** shortcut to reach the **Appearance** card.
3. Choose a mode.
4. Select **Save preference**. It becomes available once you choose a mode other than your saved one.

| Mode              | What happens                                                  |
| ----------------- | ------------------------------------------------------------- |
| **From instance** | Use the operator's selected theme behavior.                   |
| **System**        | Follow the light/dark preference on the device you are using. |
| **Light**         | Keep your dashboard in light mode.                            |
| **Dark**          | Keep your dashboard in dark mode.                             |

The preference is stored with your account, so it follows you when you sign in on another device. With System selected, two devices can show different modes if their operating-system preferences differ.

Your personal setting changes the dashboard. Public share pages retain the instance's brand and public appearance behavior.

## How Flare looks

Flare's surfaces are panes of clear glass over the page. Every surface lets what's behind it show through, and light comes from the upper left and catches the edges, in both light and dark mode:

- **Panes** (file cards, the library header, settings sections, page panels, the footer) are clear glass with no shading across them, so the page's lines show through. File cards add a light tint of the page color under each file's name and counts, and text and code previews sit on the same tint, so the lines stay quiet where you read. Panes don't blur what's behind them, which keeps long pages smooth to scroll. Light catches only their edges, and a soft shadow lifts each pane off the page. In light mode the top and left edges are lit white over a faint outline. In dark mode panes have no outline at all: a bright glint sits at the upper-left corner and runs along the top edge, a weaker one sits where the light leaves at the lower right, and a lit band just inside the edge shows the glass's thickness. On file cards that band also lights the edges of pictures.
- **The dashboard bar** is the clearest glass. Files scrolling underneath show through it, and its edge brightens what passes beneath, like a thick lens.
- **Menus, popovers, dialogs, and sheets** float above the page in glass that softly blurs what's behind it, so the page shows through while their text stays readable. Dialogs and sheets sit over a dimmed page, and only the panel itself blurs. On a phone, menus, popovers, dialogs, sheets, and the middle of the dashboard bar are solid, because phone browsers don't reliably blur text behind them.
- **Selected items** (the current page in the bar, a selected tab, a chosen option) are lit lenses that stand out of the glass. Buttons, chips, and file-type tiles are thinner glass with a quieter edge, so a page full of them stays calm. Selection checkboxes on file cards carry a ring so they read over photos and files alike, with the focus ring outside it when you tab to one. Text fields are pressed into it (in dark mode with a tint of the page color, so the background's lines stay out of what you type; a field inside a larger box, such as the address on **Links**, takes that box's surface instead), and switches, progress bars, and segmented controls sit in deeper tracks.
- **Labels over pictures**, such as a file card's visibility and age, are small chips. Over a picture they are a dark tint with white text in both modes, so the photo dims under them and the text stays readable over light and dark images. They don't blur, so long galleries scroll smoothly.
- **The page itself** is the **Silk** background: a ribbon of fine lines that rises from the lower left and turns once across the page, under a soft light, so the glass has something to show through it. The lines are at full strength only beside the content column and much fainter behind it, and take their color from the page's own hue, so Orbit's lines are violet and Ember's are copper. On a phone the ribbon sits lower and quieter, behind the bottom of the page. An administrator can choose a flat or grid page instead.

All of this comes from the instance's palette, so a custom or preset theme keeps its own colors. If your device asks apps to reduce transparency, Flare draws solid panes instead of clear ones and leaves out the silk lines. In Windows high contrast mode, panes get a solid outline instead of lit edges. Firefox 111 and 112 can't mix colors, so menus, dialogs and sheets are solid and panes are a plainer, mostly opaque tint of the palette. Firefox 113 to 127 mix colors but can't derive one color from another, so menus, dialogs and sheets are solid there too while panes stay clear. Everything stays readable in each case.

The default dark theme keeps Flare's deep navy look: the page is the deepest navy and the glass sits over it without lightening it. Field outlines stay a soft slate and reach 3:1 against the page, so an empty field remains visible.

Existing installations using a complete, untouched earlier default (the original palette, or the lighter palette that replaced it for a short time) receive these colors automatically when pages reload. This covers both the classic palette and a studio theme whose dark palette was left at the default or set with the **Midnight** preset, including saved drafts, the version **Restore previous** returns to, and imported appearance packs. Empty classic palettes use the new defaults too. A palette with any color changed, including only the focus ring, keeps its saved colors, as do the other presets. Administrators can adjust those colors in [instance appearance](../admin/appearance); personal mode preferences continue to choose light or dark within the instance's palette.

<Screenshot src="/screenshots/dark-contrast/library-desktop.webp" alt="Default dark-mode file library: deep navy panels and file cards on a darker page, with soft slate borders and an outlined search field and sort menu" caption="The default dark palette separates panels from a darker page and keeps surfaces deep." />

<Screenshot src="/screenshots/dark-contrast/folder-mobile.webp" alt="New folder dialog on a phone: a deep navy surface over the dimmed library, with a readable description and an outlined folder-name field" caption="Dialogs stay deep navy and sit above the dimmed page, with a visible keyboard focus ring." />

## What your administrator controls

The instance may have its own name, tagline, light/dark logos, and footer, as well as custom colors, typeface, background, and corner radius. These choices appear across the workspace and public pages.

Administrators use an appearance studio with drafts, previews, publishing, restore, and exportable appearance packs. If you operate the instance, continue with the [appearance administration guide](../admin/appearance).

A personal mode choice does not select a completely separate color palette or override the instance logo. The administrator's light and dark designs still provide the appearance within your selected mode.

## Pick the style of new share pages

An [upload profile](./upload-profiles) can set the share-page style for its new uploads:

- **Minimal:** set the file's header and preview on the page itself, without a card.
- **Framed:** show the file in a card in the middle of the page.
- **Delivery:** use a full-width card that opens with **A file for you** and names the uploader inside it.
- **Inherit:** use the instance's starting style when the upload's settings are resolved.

<Screenshot src="/screenshots/customization/share-framed.png" alt="Framed share-page layout" caption="Framed is one of three presentation choices available for sharing files." />

<Screenshot src="/screenshots/customization/share-delivery.png" alt="Delivery share-page layout: a full-width card that opens with A file for you and the uploader's name" caption="Delivery gives a file handoff its own presentation." />

Every style keeps the same parts in the same order: the file's name, type, size, and actions, then its preview. [What a share page shows](./sharing#what-a-share-page-shows) describes them.

Changing a profile applies to future uploads; it does not redesign every existing file. A file with a stored share style keeps that style. Files without a stored style inherit the instance's default.

## Presentation and access are independent

The administrator can choose whether share pages show uploader attribution, filename, file size, the expiration notice, and a footer. They can also set image fit and social-preview text.

These choices affect what a page presents. Hiding a name does not remove it from an existing URL or the downloaded file. A Minimal page can be private, and a Delivery page can be public: choose [visibility and passwords](./sharing) separately.

## If the appearance is unexpected

First check your selected personal mode and whether you saved it. If System is selected, check the device's own appearance setting. If public pages look different from your dashboard, that can be expected: public pages use instance appearance.

For problems caused by instance customization, contact the administrator. An administrator can open the appearance recovery page to repair custom styling and restore a usable design; see [appearance administration](../admin/appearance).
