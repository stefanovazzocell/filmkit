# [FilmKit Studio](https://filmkit.rkt.one)

> Based on the original [FilmKit](https://github.com/eggricesoy/filmkit) project by [eggrice.soy](https://eggrice.soy).

Web-based darkroom and preset studio for Fujifilm X-series cameras - live in-camera RAW conversion, recipe management, folder culling, and batch export over WebUSB, with offline PWA support.

<p align="center">
  <img src="public/screenshots/desktop.png" width="80%"/>
  <br>
  Desktop
  <br><br>
  <img src="public/screenshots/mobile_preview.png" width="22%"/>
  <img src="public/screenshots/mobile_presets.png" width="22%"/>
  <img src="public/screenshots/mobile_controls.png" width="22%"/>
  <br>
  Mobile
</p>

<details>
<summary>More screenshots (Recipe Library, Clipping Zebra, Shareable Card, Settings, Shortcuts)</summary>
<br>
<p align="center">
  <img src="public/screenshots/desktop_recipe_library.png" width="48%"/>
  <img src="public/screenshots/desktop_zebra.png" width="48%"/>
  <br>
  <img src="public/screenshots/desktop_shareable_card.png" width="48%"/>
  <img src="public/screenshots/desktop_settings.png" width="48%"/>
  <br>
  <img src="public/screenshots/desktop_shortcuts.png" width="48%"/>
</p>
</details>

_Photos by [me](https://stefanovazzoler.com). Recipes used by [Reggie Ballesteros](https://reggiebphotography.com/)._

## Features

> Tested on **X100VI and X-T5** (X-Processor 5). It should work with other Fujifilm X-series cameras that support USB RAW conversion (X-H2, X-H2S, X-T4, X-T30, etc.).

Just like [Fujifilm X RAW STUDIO](https://www.fujifilm-x.com/global/products/software/x-raw-studio/), FilmKit Studio uses WebUSB to connect directly to your camera so your camera's own image processor handles the conversion. It is a static client-side PWA with zero runtime dependencies.

- **X-Processor 5 & Full Camera Support**: Half-step `-2.0..+4.0` Highlight/Shadow tones (whole steps on older bodies), interactive 2D White Balance Shift and Monochromatic WC/MG pads (`±18` on XP5, `±9` on older bodies), exact 1/3-stop EV codes, Kelvin preset snapping, Lens Modulation Optimizer (LMO), capture-DR guards, and live camera battery indicator.
- **Preview vs. Full Render Output**: Fast Thumbnail / Preview JPEG / Full JPEG live previews separated from on-demand full-resolution **JPEG, 8-bit/16-bit TIFF, and HEIF** renders with selectable Image Size, Quality, and Color Space (sRGB / AdobeRGB).
- **Darkroom Inspection & Compare Tools**: Hold-to-Compare Original (`\` key), **Split-Screen Wipe Compare** with click/tap positioning and **Recipe A/B Pin**, **Highlight & Shadow Clipping Zebra** overlay (`J` key, configurable colors), cursor-centered Zoom & Pan, collapsible live RGB/Luma Histogram, and JPEG EXIF strip.
- **Instant Iteration & Keyboard Shortcuts**: In-memory 25-entry LRU preview cache, `Ctrl/Cmd+Z` Undo/Redo, Copy/Paste settings (`Ctrl/Cmd+Shift+C/V`), changed-from-As-Shot dots with per-setting reset, drag-and-drop anywhere on the window, and full keyboard shortcuts (`?` to view).
- **Camera Preset Management, Diff & Full Backups**: Read, edit, drag & drop, and write C1–C7 camera slots with a **Pre-Write Camera Preset Diff** confirmation dialog; bulk multi-file `.filmkit` import, **Fujifilm X RAW Studio `.FP1`/`.FP2`/`.FP3` XML** import/export/sidecars, text recipe paste import, browser-stored camera snapshots, `.filmkit-backup.json` export/restore, and camera-based backup/restore (`.dat`).
- **Curated & Custom Recipe Library + Link Sharing**: Built-in catalog of 20 iconic Fujifilm recipes plus a persistent **Custom Library** (add, rename, update, delete) with search, tag/Film Sim filters, one-click **Try**, **+ Local**, **Send to Slot C1–C7**, and client-side `#recipe=<encoded>` link sharing.
- **Folder Browser, Culling, Edit Memory & Batch Convert**: Open a folder of RAFs with arrow/swipe navigation, a collapsible bottom filmstrip with instant embedded-JPEG RAF thumbnails, **Pick / Reject / 1–5 Star culling** (`P`/`X`/`1`–`5`) with filmstrip filters, per-photo edit memory, and sequential Batch Convert (All / Picked / ≥3★, single recipe or per-photo edits).
- **Shareable Card Export**: Frame any converted photo in a configurable Light/Dark Polaroid or Minimal border with selectable recipe metadata, EXIF, camera/lens, custom Title, and built-in or local system fonts, rendered at your configured JPEG Render Quality.
- **Offline PWA & Diagnostics**: Installable progressive web app with offline Service Worker caching, strict CSP, system fonts (zero external font/analytics requests), non-intrusive update banner, and built-in Camera Diagnostics & support report copy.

## Requirements

**Browser that supports WebUSB**, including Chromium-based browsers such as Google Chrome, Edge, or Brave on desktop and Android.

## How It Works

FilmKit Studio communicates **PTP (Picture Transfer Protocol)** over USB, the same protocol that X RAW STUDIO uses. The camera does all the heavy lifting: it receives the RAF file and conversion parameters, processes them on its own ISP, and returns the converted JPEG, TIFF, or HEIF.

For preset management, FilmKit Studio reads and writes individual slot properties (`D18E`–`D1A4`, 23 properties excluding live `D1A5`) using standard PTP `GetDevicePropValue` / `SetDevicePropValue` operations.

See [QUICK_REFERENCE.md](QUICK_REFERENCE.md) for full protocol and architecture documentation.

## Reverse Engineering

See [docs/FILMKIT_PROTOCOL.md](docs/FILMKIT_PROTOCOL.md) for the Fujifilm USB PTP protocol reference. It covers USB transport, C1 to C7 custom slot encodings, `0xD185` RAW conversion, native `FUJIFILMX-BACKUP` backup and restore, write qualification, and hardware-tested findings on X-T5 (fw 4.32) and X100VI (fw 1.10).

FilmKit Studio's protocol implementation was built with the following reference materials:

- **[rawji](https://github.com/pinpox/rawji)**
- **[fudge](https://github.com/petabyt/fudge)**
- **[libgphoto2](http://www.gphoto.org/)**
- **[fujikit](https://github.com/maam00/fujikit)**
- **Wireshark USB captures**: communication between Fujifilm cameras and X RAW Studio was captured using Wireshark to reverse-engineer preset property encoding, write ordering, and conditional write behavior (e.g. HighIsoNR uses a proprietary non-linear encoding, Color Temperature can only be written when WB mode is Color Temp, monochrome film simulations reject Color writes).

The camera's `0xD185` profile format uses a fixed `0x201`-byte header followed by up to 29 `uint32` parameters (629 bytes standard). FilmKit Studio uses a patch-based approach: copy the base profile byte-for-byte and only overwrite fields the user changed, preserving EXIF sentinel values and camera metadata.

Huge thanks to all the contributors and maintainers of the above libraries as well as the creator of the original FilmKit.

<details>
<summary><b>AI Disclaimer.</b></summary>

AI was used to write most of the changes under human direction, supervision, and code review. All changes were also manually tested on Chrome on Linux connected to my X-T5.

All changes are based on the source material above and manual testing. No decompilation of Fujifilm binaries occurred.

**Why?** While I do enjoy photography 'without AI', using an LLM to rapidly iterate and make changes to this project was, for me, acceptable. Now I can get back to taking photos and editing them on my Linux laptop.

</details>

## Contributing

Bug reports and feature requests via [Issues](https://github.com/stefanovazzocell/filmkit/issues) are preferred; pull requests may also be accepted.

### Bug Reports

When filing a bug report, please include:
1. Your camera model and firmware version
2. Steps to reproduce the issue
3. The **debug log**: open **Settings & Log** at the bottom of the left sidebar, expand **Debug Log** (or **Camera Diagnostics**), click **Copy Log** / **Copy Support Report**, and paste it into the issue

---

Fork by [Stefano](https://stefanovazzoler.com) · [Source on GitHub](https://github.com/stefanovazzocell/filmkit)  
Originally by [eggrice.soy](https://eggrice.soy)
