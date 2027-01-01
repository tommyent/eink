<p align="center"><img src="icons/icon-128.png" alt="" width="96" height="96"></p>

<h1 align="center">E-ink</h1>

<p align="center">A Chrome extension (Manifest V3) that gives every site an e-ink look:<br>grayscale, no accent colours, low glare.</p>

<p align="center"><img src="docs/screenshot.jpg" alt="Wikipedia's Electronic paper article in three slices: as the site shows it, under E-ink's Warm palette, and under its Dark palette, with the E-ink popup open" width="880"></p>

<p align="center"><sub>Wikipedia's <a href="https://en.wikipedia.org/wiki/Electronic_paper">Electronic paper</a> article as the site shows it, under Warm and under Dark (text CC BY-SA 4.0, photo CC0).</sub></p>

## What it does

Two palettes:

- **Warm**: a paper page (about `#f3e5cc`) with dark-gray text.
- **Dark**: a gray page (about `#262626`, not black) with soft light-gray text. Photos and avatars are inverted back, so they look normal, slightly dimmed.

A site with its own dark mode is shown in its light design first, and the palette applies to that, so dark-mode sites look like the rest.

The toolbar popup has four controls:

| Control | Choices | Default |
|---|---|---|
| **This site** | Use default, On, or Off for the exact host shown at the top of the popup | Use default |
| **Default** | On, Off, or Auto (on while the Mac is in dark mode) for sites without their own choice | Auto |
| **Palette** | Warm or Dark, available even when the filter is off | Dark |
| **Debug** | Expand to turn captures on or off and view the [debug captures](#debug) | Off |

To use E-ink on just one site, set **Default** to **Off**, then choose **On** under **This site**. **Use default** removes that site's exception. Site choices take priority even when the default or the Mac's appearance changes. The line under the host name shows what applies now. Filters switch live, and Chrome sync storage keeps the settings and exceptions.

## Install

The folder is the unpacked extension. It needs no dependencies or build step.

1. Open `chrome://extensions` and turn on Developer mode.
2. Click Load unpacked and choose this folder.
3. Open the popup on a tab that was already open, or reload the tab, to start E-ink there. Reload it to get the site's light design too.

E-ink needs access to every site. Its details page reads "Allow this extension to read and change all your data on websites you visit", with the choices On click, On specific sites and On all sites. E-ink expects On all sites; the other two limit it to the sites you allow. A Web Store install would warn "Read and change all your data on all websites".

**After changing any file**, press Reload on E-ink at `chrome://extensions`, then reload open tabs. An open tab keeps its last appearance and ignores new settings until it reloads or the popup is opened on it, which puts the new content script and CSS in. Keep Developer mode on: in a headless Chrome 156 test with it off, Chrome turned the reloaded extension off ("Turn on developer mode to use this extension").

Loading a copy from another folder makes a separate extension with its own settings. Switch the other copy off, or a page gets two filters.

## How it works

### The filter

`eink.css` puts one CSS `filter` on the top page's `<html>`: `grayscale` with a little `sepia` and `brightness` for Warm, or `invert(0.85) grayscale(1)` for Dark. It recolours nothing one by one, so it doesn't depend on any site's class names, and grayscale keeps each site's own contrast: bold unread rows, selected rows, focus rings and links stay distinct.

`content.js` runs on every page and frame. It reads the settings, checks `matchMedia("(prefers-color-scheme: dark)")` for Auto, and sets `data-eink="warm"` or `"dark"` on the top page's `<html>`, or removes it. The CSS applies only while that attribute is there. A page with no background of its own would show Chrome's white canvas, which the root filter doesn't reach, so it gets a white background while e-ink is on.

### Photos, frames and fullscreen

- **Photos**: where the page is inverted, `img`, `video` and `canvas` are inverted back, and so is any element drawn with an inline `background-image` `url()`. A `picture` wrapper is left alone; its `img` is filtered instead, preserving the image's containing block when it is absolutely positioned. X and other React Native for Web sites draw every photo, avatar and video poster as a background, with an invisible `<img>` over it. That flip is `!important`, because the same inline style can set a filter of its own (X writes `filter: brightness(1)` on each one). Nothing inside an element that is already flipped back flips again. Gmail's own UI images stay inverted with the page: sprites on `cleardot.gif` and images under `/icons/mail/` (the wordmark).
- **Photos from a stylesheet**: CSS can't select an element by its computed background, so `content.js` marks them at each check (once the page is parsed, at load, 2.5 s after load and on each page change) with `data-eink-photo`, and they flip back the same way. Site builders such as Brizy draw every section photo this way. Only an element with no text in it counts, because the flip takes its text along: a link or list item with an icon behind it (Wikipedia's PDF links) stays with the page, and so does a form field, anything under 48 px (an icon), and anything taller than two windows (more likely a texture behind the page).
- **Backdrops**: a dark translucent layer fixed over a quarter of the window or more, the dimming behind a menu or dialog, would invert into a light haze. `content.js` marks it with `data-eink-scrim` holding its alpha, and where the page is inverted it turns white at that alpha, which dims what is under it once the page is inverted, as the site meant. Its colour is read with the mark taken off, so the next check still sees the page's own backdrop. Proton's menus dim the page this way.
- **Photo tones**: Dark on a light page dims photos with `brightness(0.8)` before flipping them back. The resulting grayscale runs from 15% black to 71% white, reducing glare from white product shots. Warm and sites that are already dark keep their existing photo tones.
- **Frames** get no filter of their own, because the top page's filter already covers them. A frame inside an inverted page gets `data-eink-frame="dark"` or `"warm"`, so its photos use that palette's flip and dimming. Frames go by the top page's site for This site, and by their own tab's top page for whether the site is dark anyway: the top page tells `bg.js` whenever its answer changes, `bg.js` passes it to every frame in that tab, and a frame asks its top page as it starts.
- **Fullscreen content** is drawn outside the root filter, so it gets a filter of its own and stays black and white, in the tones photos have on that page: dimmed gray under Dark on a light page and warm gray under Warm. Nothing inside it flips back. A fullscreen frame gets the page's filter, because its content still flips its photos back. A frame inside a fullscreen player cancels its own photo flip (and Dark's dimming) before the player's photo filter applies. When the whole page goes fullscreen (as on YouTube), the page filter simply stays. The filters are kept in `--eink-page` and `--eink-photo` on `<html>`.

### Light design first

`light.js` runs in the page's own JavaScript world at `document_start`, in every frame, so the site's scripts see what it changes. It makes the page see light mode in:

- `matchMedia` colour-scheme queries;
- the `@media` and `@import` rules of every stylesheet the page can read, and rules added later through `insertRule`, `replace` and `replaceSync` (CSS-in-JS);
- `media` attributes on `<link>`, `<style>` and `<picture>` sources, in new shadow roots too.

A dark query becomes `(width < 0px)` and a light one `(width >= 0px)`: valid queries that never and always match. `light.css` sets `color-scheme: light`, which decides `light-dark()` colours and form controls. `content.js` runs in Chrome's isolated world for extensions, so it still sees the Mac's real appearance, and Auto keeps working.

`bg.js`, the service worker, registers `light.js` and `light.css` for all sites except those switched off when the default is On or Auto. With Default Off, only sites switched on get them. A page already open keeps the design it loaded with until it reloads.

### Stylesheets from other sites

A stylesheet from another origin without CORS can't be read by the page. `light.js` then asks `content.js`, which asks `bg.js` to fetch its text, and a rewritten copy with the same `media` replaces it in place. Alternate and disabled stylesheets aren't copied.

Until the copy lands, the page shows whatever that stylesheet gives it, such as its dark theme, and the copy can take 100 ms or more (it is downloaded again, and the extension's worker may first have to wake). When it lands, `content.js` checks the page again in the same frame. A page that was dark until then and turns light, such as Brave Search in its Auto theme, is inverted at once instead of showing white under the dark-anyway filter.

The page can send that request too, so this is a trust boundary:

- `content.js` passes on only a stylesheet the document links to and can't read, at most 20 per page.
- `bg.js` fetches only `http(s)` URLs, without cookies, a referrer or redirects.
- It fetches nothing from this computer or its network unless the page is there too: loopback, private, shared and link-local addresses, `localhost`, `.local`, `.lan`, `.internal` and single-label names.
- It accepts only `text/css`, stops reading past 2 MB even without a `Content-Length`, and returns only CSS with colour-scheme rules.

That is the only network request E-ink makes.

### Sites that are dark anyway

A dark theme saved on the site itself would turn light under the plain filters. So `content.js` checks the page at DOMContentLoaded, at load and 2.5 s later for:

- a `<meta name="color-scheme">` of `dark`;
- a `dark` class on `<html>` or `<body>`;
- or else a vote over twelve points on a grid, each reading the first opaque background behind it. Colours come in whatever space Chrome computes them (`oklch()` for Tailwind 4, `oklab()` for `color-mix()`) and are converted through a 1 × 1 canvas. Computed styles ignore the filter, and `data-eink` is removed while it reads, so the white canvas doesn't count.

If most points are dark, it sets `data-site-dark`: Dark uses `grayscale(1) contrast(0.8)` to soften near-black backgrounds and bright text, and Warm inverts the page to paper first. A GitHub-style #0d1117 page renders as #272727 under Dark. The site's theme attributes and selected theme stylesheets are left alone: some sites only load the colours for their selected theme. PDFs are skipped, because Chrome's viewer is dark around a white page.

Single-page apps such as X change routes and switch their theme without reloading, so the page is checked again before the next paint (attribute changes that keep coming wait up to half a second):

- after in-page navigation (`pushState`, back and forward);
- when elements are added or removed shortly after in-page navigation (or after a click or Escape to leave a dark view and mark new backdrops), as when a photo viewer opens or closes;
- whenever any attribute on `<html>` or `<body>` changes: classes, style, or data attributes such as Bootstrap's `data-bs-theme` and GitHub's `data-color-mode`;
- when the page swaps in a new `<body>`, as Turbo does.

If the page strips `data-eink`, it is put back. The answer a page gets as it loads is kept in `chrome.storage.local` per site and appearance, and written only when it changes, so the next visit starts right. Later answers (a dark photo viewer over a light feed, say) decide only the page as it is. Each tab decides for itself, and its frames follow its top page live.

After an extension reload invalidates an old content script, its next callback disconnects its observer, removes its listeners and cancels its timers. Late API replies are ignored. It leaves the page's last appearance alone; opening the popup on the tab, or reloading it, loads the new extension code.

### The popup

The popup uses the chosen palette. Arrow keys move between choices, labels are clickable, and the focused segment shows a ring. Expanding or collapsing Debug doesn't change whether captures are on.

The popup asks the page in the current tab for its host name and whether its own dark theme is on. If a web page or local file doesn't answer, because it was open before E-ink loaded or reloaded, the popup injects `eink.css`, `settings.js` and `content.js` into it and asks again. This site is disabled, with the reason, on a page that still doesn't answer, such as Chrome's own pages.

### Debug

With Debug on, the popup keeps captures of what E-ink saw, to hand to whoever debugs a page (a person or an agent). **Capture** in the popup, or the shortcut **Option-Shift-D** without opening it (for menus that close when the mouse leaves; change it at `chrome://extensions/shortcuts`), takes one capture of the current tab. The shortcut also switches Debug on. The toolbar badge counts the captures. Each capture holds:

- the page's full address and the settings that apply to it, with the Mac's appearance;
- E-ink's decision: the palette applied, whether the site counts as dark, the answer remembered for it, and the dark-site check's 12 points read again, each with its lightness and the element that decided it;
- layers fixed over a quarter of the window or more, with their background, opacity and filters, and whether E-ink marked each as a backdrop;
- background images in view, whether E-ink marked each as a photo, and the filter each ends up with, because a photo left with the page shows as a negative;
- a timeline since the navigation started: each palette change and each check, with what set it off (load, 2.5 s after load, a page change and which attribute, in-page navigation, the tab shown, a stylesheet copy), and the page's first paint, so a flash shows whether the filter came before the first paint;
- a screenshot of the tab as E-ink draws it, at most 1280 px wide.

**What went wrong?** is one note for the whole report, saved as it is typed, because the popup closes when the page is clicked. **Copy** puts the note and every capture on the clipboard as one Markdown report. **Copy screenshot** copies the newest capture's screenshot on its own, to paste after the text. **Download all** writes a folder in Downloads (`eink-debug-<date>-<time>/`) with `report.md` and every screenshot next to it, and says where. It needs Chrome's optional "Manage your downloads" permission: switching Debug on asks for it, Download all asks again if it was refused, and switching Debug off gives it back. **Clear all** asks once in the button, then deletes every capture, screenshot and the note.

Debug and its captures stay in `chrome.storage.local` on this computer only, the newest 20 captures. The timeline covers the page in the tab now: a flash during a redirect happened in the page before, which the capture shows only as a redirect count. Reports hold full addresses and screenshots, so keep them out of anything public, this repository included.

## Files

| File | What it is |
|---|---|
| `manifest.json` | The extension's manifest. |
| `settings.js` | Default settings and site overrides shared by the popup and pages. |
| `content.js`, `eink.css` | The palettes, the dark-site check, the photo flip and backdrops, on every page and frame. |
| `light.js`, `light.css` | The light design first, in the page's own world. |
| `bg.js` | The service worker: registers `light.js`, fetches stylesheets for it, passes a top page's answer to its frames, and takes Debug captures. |
| `popup.html`, `popup.css`, `popup.js` | The toolbar popup. |
| `debug.js` | The popup's Debug panel: the note, the report, Copy, Copy screenshot, Download all and Clear all. |
| `icons/icon.svg` | The icon's source. Export the PNGs with `for s in 16 32 48 128; do rsvg-convert -w $s -h $s icons/icon.svg -o icons/icon-$s.png; done`. |
| `toggle.test.js`, `test/` | The checks below, and the pages they serve. |
| `docs/screenshot.jpg` | The screenshot at the top, taken in headless Chrome. |

## Pages Chrome blocks

Chrome doesn't let extensions change its own pages (`chrome://` settings, extensions and the new tab page), the Chrome Web Store, `view-source:` pages, top-level `data:` URLs or other extensions' pages, so those keep their own look. The PDF viewer is reached through the page around it. Local `file://` pages need "Allow access to file URLs" on the extension's details page (on by default for an unpacked extension), and Incognito windows need "Allow in Incognito".

## Known limits

- **A dark theme saved on the site itself** (an account setting such as YouTube's or Gmail's own dark theme, or a theme picked on the site and kept in its storage) stays selected. The dark-site check gives Dark as grayscale with softened contrast and Warm as paper. Setting the site's own appearance to "system" or "device" lets the light design come through. Filtered shades still depend on the site's original colours.
- **Switching off** removes the filter at once, but a page already open keeps its light design until it reloads, and then shows its own dark mode again.
- **Frames from another site** follow the top page for filtering, but use their own host's setting for the light design.
- **Shadow DOM**: photos inside shadow roots stay inverted, because page CSS doesn't reach into them, and styles in declarative shadow DOM (`<template shadowrootmode>`) aren't rewritten to light.
- **Server-chosen themes**: a site that picks its theme on the server from the `Sec-CH-Prefers-Color-Scheme` request header stays dark and falls back to the dark-site check.
- **Images and icons**: emoji and inline SVG stay inverted with the page under Dark, and so do background images from a stylesheet on an element with text in it, on a pseudo-element (`::before`, `::after`), or under 48 px. A stylesheet photo the page adds or shows between checks, such as in an endless feed, stays a negative until the next check, and a backdrop hidden at a check is lightened only at the next (inferred). Text inside an element whose inline background image is flipped back shows in that element's own colours. SVG icons in `<img>` are flipped back like photos, so a dark icon can show dark on dark. Canvas-based apps such as online document editors are flipped back too, so their canvas may stay bright (inferred).
- **Copy-protected video** (Widevine, used by streaming sites) does take the filters: in headless Chrome on a Widevine test stream, and on screen on Disney+ (reported by the owner).
- **The white background** for pages without one also covers the area below a short page that sets a background only on `<body>`. Under Dark that strip is a few levels darker than the rest (`#262626` instead of `#2b2b2b` on the Gmail fixture).
- **The dark-site check** samples colours, so an unusual layout can still be read either way. The answer is remembered per site until a check disagrees.
- **Site exceptions** have separate On and Off lists, each limited to 8,192 bytes in Chrome sync storage, roughly 300 host names. Past that, the popup says it could not save the setting.
- **Cost**: a full-page filter keeps the GPU busier while scrolling or playing video (in a headless test, Chrome's GPU process used about twice the CPU time, with no dropped frames). Rewriting stylesheets took 3–54 ms of main-thread time per page load in the same test, most on the largest sites. Each dark-site check took about 88 ms on a page of 46,000 elements, nearly all of it Chrome restyling the page while `data-eink` is lifted. The same reads as the marking of photos and backdrops, run in the page, took 1–4 ms on pages of 1,000 to 2,500 elements and 11 ms on a Wikipedia article of 22,000 (headless, 2026-11-04).

## Tests

```sh
node --test toggle.test.js
npm i --no-save playwright-core && node test/e2e.js
```

### Unit tests

`toggle.test.js` runs `content.js`, `light.js`, `bg.js` and `popup.js` against simulated Chrome APIs, appearance and pages. It covers:

- **Settings**: every combination of mode, palette and appearance; live appearance and setting changes; defaults; invalid settings; save and load failures; and the popup saving one choice at a time, without a failed older save undoing a newer one.
- **The dark-site check**: the grid (including a light page with a dark player at the centre, and colours in `oklch()`), meta and class signals, the PDF skip, the per-site cache, checking again after in-page navigation and page changes (throttled, and not remembered), and putting a stripped attribute back.
- **Tabs and frames**: each tab deciding for itself, frames following their own top page through `bg.js`, and the This site list.
- **Light design**: every form of the colour-scheme query and rewriting it twice, nested and imported rules, late rules and media attributes, and the cross-origin copy and its `media`.
- **Trust boundaries**: the relay's and the fetch's checks, the 2 MB cap on a body of unknown length, and local and private hosts.
- **Registration**: the sites left out of `light.js`, IPv6 and underscore hosts included.
- **Debug captures**: what the top page reports (settings, the grid, only the large fixed layers that show, background images in view, and the timeline with each cause), frames not answering, the newest 20 kept with their screenshots, the shortcut, a page E-ink can't run on, and the badge count.
- **Marked photos and backdrops**: which stylesheet backgrounds count as photos (not icons, text with an icon behind it, form fields or tall textures) and which fixed layers as backdrops (not light veils, opaque layers or small panels), a backdrop staying marked under its own white, marks taken off when the page changes, and frames marking their own.

### End-to-end test

`test/e2e.js` starts headless Google Chrome and loads this folder through the DevTools `Extensions.loadUnpacked` command (branded Chrome ignores `--load-extension`). `EXT=<folder>` loads another copy. The popup is opened as a tab, and a test-only script points it at the page under test. Screenshots of each state go to `test/screenshots/`.

On a Gmail-like inbox (`test/fixture.html`, served at a `mail.google.com` URL, plus a copy recoloured like Gmail's dark theme), it checks that:

- Auto follows `prefers-color-scheme` live;
- Gmail's text, link and row colours pass WCAG AA (4.5:1) under each palette, with no accent colour left;
- the popup's text passes 4.5:1, and its segment outlines and focus ring 3:1, in both palettes;
- arrow keys and label clicks in the popup reach Gmail live, and settings survive a reload;
- UI images stay inverted while photos flip back, and the dark-theme filters and popup note apply.

On small pages served at `sites.test`, in dark mode, it checks that:

- six ways of picking dark mode (`test/force.html`, with a stylesheet from another origin, `test/force-x.css`) all show the light design while Auto still turns on;
- a dark account theme with separately loaded light/dark tokens (`test/account-theme.html`) keeps its selected theme, contribution levels and links in both palettes, including site reassertion, body swaps and restored palette attributes;
- This site turns a page off and on live and keeps `light.js` off it, also on an IPv6 address and a host name with an underscore;
- `chrome://version` disables This site;
- a saved dark theme (`test/saved-dark.html`) falls back to grayscale only;
- pages coloured in `oklch()` and `oklab()` (`test/oklch.html`) are read as light or dark as they look;
- themes switched with data attributes, also on a `<body>` swapped in without a reload (`test/theme.html`), are checked again;
- a page whose dark theme comes from another origin's stylesheet, as Brave Search's Auto theme does (`test/auto-theme.html` and `test/auto-theme.css`), is inverted in the same frame the light copy lands, with that copy slowed down as when the extension's worker wakes;
- a page with no background (`test/plain.html`) is dark gray, not white;
- six ways of going fullscreen (`test/fullscreen.html` and the embedded player `test/embed.html`: a player, the video itself, a frame the page makes fullscreen, a player with a frame in it, an embed making its own player fullscreen, and the whole page) are black and white in both palettes, on a light page and on one that is dark anyway, never in colour or a negative; keep the tones the photo has in the page (within 6 levels); and leave the page as it was;
- a page built like X (`test/social.html`: photos drawn as inline backgrounds, an avatar inside a background banner, a photo viewer opened with `pushState` over a black backdrop, a dark theme switched on late, and a frame from another site) shows every photo in gray, never a negative, flips the frame's photo back only while the page around it is inverted, is checked again on each change, gets `data-eink` back if it strips it, and isn't rewritten while idle;
- a product photo as an `img`, inside a `picture`, inside an inline background and as a stylesheet background (`test/picture.html`, on its own and in a frame) shows the same tones in both palettes, and a 24 px icon drawn as a stylesheet background stays with the page;
- a page with a dimming backdrop (`test/overlay.html`) is as dark under the backdrop as above it, also after a page change; a Debug capture of it lists the backdrop, marked, but not a small toast, has the timeline and paint times, a screenshot that shows the page under Dark, and the badge count; the note is saved as typed; Copy gives the Markdown report with the note and no screenshot file names, Copy screenshot gives the screenshot as a PNG, and Clear all deletes the captures, screenshots and note. Download all isn't covered, because headless Chrome can't answer the permission prompt; a copy holding the permission downloaded `report.md` and the screenshot into a folder, and reported a cancelled Save dialog as not downloaded.

The fixtures approximate real sites. The 2026-10-20 check on real Gmail (light theme) is in the commit history, and the 2026-10-31 build was compared on GitHub, MDN, Next.js docs, YouTube and BBC in headless Chrome. These tests repeat none of that.

The e2e suite also reloads its isolated test extension with a page still open, then triggers appearance, navigation, DOM and stylesheet events. The invalidated script must report no uncaught errors or restore removed attributes.
