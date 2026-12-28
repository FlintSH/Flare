---
title: Pastes and short links
description: Show somebody a log, and make short links you can point somewhere else later.
---

# Pastes and short links

## Pastes

To show somebody a log, paste it on the **Paste** page, choose **Create paste** and send them the link. If the log is over 1 MiB, they can't read it on the page, only copy or download it.

A paste starts out public: [anyone with the link](./sharing#who-can-open-a-file) can open it. If you've changed [your Default](./uploading#upload-settings-and-profiles), it starts with that instead. Flare warns you about common kinds of keys and lines like `PASSWORD=`, but a log can leak plenty that it doesn't recognize.

Set the options last. If you open another page of your Flare, your text stays but the options are reset, and a log you'd set to **Private** can end up public. The password is also reset after every paste. If you close or reload the tab, the text is gone too.

You can't edit a paste once it's created. Give it a name, because search doesn't look at the text inside. Without one, the link of a log ends in `paste.txt`. That's easy to guess, and if you delete the paste, its old link opens the next log you don't name.

To leave the editor with the keyboard, press <kbd>Esc</kbd> and then <kbd>Tab</kbd>.

## Short links

On the **Links** page, you can make a short link like `/u/launch` to any web address. It has no password and never expires, but a private file behind it stays private.

You can choose the ending (up to 64 letters, numbers, `-` and `_`) or leave it empty and get six random characters. It can't be changed later, and capitals matter: `/u/Launch` doesn't open `/u/launch`.

To point a link somewhere else, click its short address in the list and choose **Change**. You'll also find a QR code there and the number of clicks, which includes your own visits and previews in chat apps.

If you delete a link you've given out, anyone on your Flare can take its ending and send your visitors somewhere else.
