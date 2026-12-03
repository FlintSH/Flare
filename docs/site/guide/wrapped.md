---
description: Play back your year on Flare as a short story, from your busiest day and the hour you upload most to the words in your screenshots, then save a summary card.
---

# Flare Wrapped

Flare Wrapped plays back one calendar year of your account as a short story: how much you uploaded, when, what it was, what people opened, and where your links sent them. It ends on a summary card you can save or share.

<Screenshot src="/screenshots/wrapped/story.webp" alt="Four Wrapped slides on a phone: 462 files uploaded in 2026, a calendar of 186 active days with a 20-day streak, a Night Owl clock peaking at 11 PM, and The Screenshotter with a bar chart of file types" caption="A demonstration account's year. Every slide is counted from what the account still has on Flare." />

## Open your Wrapped

1. Select your avatar at the right of the dashboard bar and choose **Profile**.
2. Choose **Your 2026 Wrapped** at the top of the page, next to **Sign out**. The button names the year the story opens on.
3. Choose **Start**, or tap anywhere on the slide.

<Screenshot src="/screenshots/wrapped/profile-entry.webp" alt="The top of the Profile page with the Your 2026 Wrapped button beside Sign out" caption="Wrapped opens from the top of Profile." />

The story covers the whole window. Move through it with:

| To                | Do this                                                                                                                            |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Go forward        | Tap the right side of the slide, choose the arrow at the bottom right, or press <kbd>→</kbd>, <kbd>Space</kbd> or <kbd>Enter</kbd> |
| Go back           | Tap the left third of the slide, choose the arrow at the bottom left, or press <kbd>←</kbd>                                        |
| Close             | Choose **×** at the top right or press <kbd>Esc</kbd>. You return to Profile.                                                      |
| Pick another year | Use **Year** on the first or last slide                                                                                            |

The address is `/dashboard/profile/wrapped`. Add `?year=2025` to open a particular year; switching years updates it, so you can bookmark one. Slides don't advance on their own. With reduced motion turned on in your system, numbers and charts appear without animating.

## Which year opens

From December 1, Wrapped opens on the year that is ending, counted up to today, and the first slide says so. Before December it opens on the year that just ended. An account created this year opens on this year. **Year** lists every year from the one your account was created or your first upload arrived, whichever is earlier, up to the current one.

Days and hours are counted in your browser's time zone, so an upload at 11:40 PM counts toward that evening, and changes to daylight saving time are followed. If the server's database doesn't know your time zone by name, Wrapped counts in UTC instead.

## What each slide tells you

A slide appears only when there is something for it to say. A year with no uploads and no short links shows **Nothing to unwrap for 2026 yet.** instead.

| Slide           | What it shows                                                                                                                                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Uploads         | Files uploaded in the year, pastes included, their total size, and how many floppy disks that would fill (DVDs, for very large years).                                                                                                                                                                        |
| Your calendar   | A grid of the year, a week to a column, brighter for busier days. Your longest run of consecutive days with an upload, your busiest day and what it was mostly, and your biggest month.                                                                                                                       |
| Your hours      | Uploads by hour around a 24-hour clock, and a name for the three-hour stretch you upload most in: **Night Owl**, **Early Bird**, **Morning Person**, **Lunch-Break Uploader**, **Afternoon Regular** or **Evening Regular**. It needs three uploads. Weekends are mentioned when they hold 40% or more.       |
| Your mix        | Your uploads by kind (images, videos, audio, documents, code, archives) and a name for the year when one kind, or short links, makes up at least 45% of it, such as **The Screenshotter** or **The Courier**. Otherwise you are **The All-Rounder**. Pastes and code files also give your most-used language. |
| Your hits       | Your most-opened file from the year with its views and downloads, the next two, how often this year's files were opened on average, and how many have not been opened or downloaded yet.                                                                                                                      |
| Your words      | The words that turned up in the most of your images, from the text [OCR](/admin/#background-image-ocr) read in them. Each image counts once. Common words, interface labels and words in fewer than two images are left out.                                                                                  |
| Your links      | Short links made in the year, their clicks, the site they sent people to most, and your most-clicked link.                                                                                                                                                                                                    |
| Kept close      | Files you kept private, put behind a password, or set to expire.                                                                                                                                                                                                                                              |
| Start to finish | Your first and last (or, during the year, latest) upload, your biggest file, the folders and tags you made, and the tag on the most of the year's files.                                                                                                                                                      |
| Where you rank  | Your band, such as **Top 10%**, among everyone who uploaded on this instance that year, by number of uploads. It appears only when at least five people uploaded and you are in the top half. Nobody else sees it.                                                                                            |

<Screenshot src="/screenshots/wrapped/insights.webp" alt="Four more Wrapped slides: the most-opened file aurora-timelapse.mp4 with 1,842 views, words from screenshots led by deploy, 2,206 clicks on 48 short links, and 55 private, 20 password-protected and 38 expiring files" caption="Hits, words, links, and what was kept close." />

### What counts

- **Only what Flare still has.** Files and short links you deleted, or that expired and were deleted, are gone from your year too. A file set to become private on expiry still counts.
- **Views and downloads are totals to date** for files uploaded in the year, not opens that happened during it. A view is counted each time the file's share page is opened, including by you, and a download each time someone chooses **Download**.
- **Words need OCR.** The words slide reads text Flare already extracted from images when [OCR](/admin/#background-image-ocr) is turned on for the instance. It reads up to the 1,500 most recent images with text and the first 4,000 characters of each.
- **Links count by when you made them.** Clicks are their totals so far. Every link made in the year counts toward the totals; the favourite destination and most-clicked link come from the 20,000 most-clicked.

## Save or share your card

The last slide shows your summary card, the exact image you get. It holds your name, the year, your names for the year and for the clock, the year's calendar grid, and up to four totals: uploads, active days, longest streak, views, link clicks, or your rank. It never includes file names, words, links or anything private.

- **Save image** downloads `flare-wrapped-2026.png`, 1080 × 1350 pixels.
- **Share** appears where your browser can share files, such as on most phones, and opens its share sheet.
- **Watch again** starts the story over.

On an instance with its own name, the card and first slide use that name, and the card leaves out Flare's flame.

<Screenshot src="/screenshots/wrapped/card.webp" alt="The Wrapped summary card: Alex Morgan's 2026, The Screenshotter and a Night Owl, a calendar grid, and totals of 462 uploads, 186 active days, a 20-day streak and 23,375 views" caption="The saved card, from the demonstration account." />

## Who can see it

Every account can open its own Wrapped from Profile; no permission is needed. It shows only your own files, links, folders and tags. Wrapped is not available to [API tokens](/api/authentication) or [connected agents](./agents), and no one, administrators included, can open another account's Wrapped.

The story is read live from the database each time it opens, so changes such as a deleted file show the next time you open it. Nothing about it is stored.

## Troubleshooting

- **Your year didn't load.** Choose **Try again**. If it keeps failing, the message gives the reason; an administrator can find the failure in the server log.
- **A year is missing from Year.** The list starts at the year your account was created or your first upload arrived, whichever is earlier.
- **Hours look shifted.** The story counts in your browser's time zone. Check your device's time zone setting, then reopen Wrapped.
- **No words slide.** It needs OCR text in at least two images that share a word. Ask your administrator whether OCR is on.
