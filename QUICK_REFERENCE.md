# FilmKit Studio - Quick Reference

## Why WebUSB

- Zero install friction, works in any Chromium browser (Chrome, Edge, Brave) on desktop and Android
- PTP protocol is simple enough to implement directly in TypeScript with zero runtime dependencies
- Static PWA architecture runs 100% client-side and works offline once installed

## References

Built on the reverse-engineering work of:
- [pinpox/rawji](https://github.com/pinpox/rawji)
- [petabyt/fudge](https://github.com/nickelsh/fudge)
- [libgphoto2](http://www.gphoto.org/)
- ISO 15740: PTP specification

Additional protocol details (preset properties, encoding tables, write ordering, and X-Processor 5 ranges) were reverse-engineered via Wireshark USB captures of Fujifilm X RAW Studio.

### Directory Overview

```
src/
├── main.ts                  UI, preview/zoom/split/zebra/histogram, folder/filmstrip, modals
├── style.css                Dark-room theme, squircle progressive enhancement, responsive layout
├── preset-store.ts          Preset data model, slot map, localStorage persistence, dedup
├── backup-store.ts          Browser-stored camera snapshots & .filmkit-backup.json import/export
├── batch.ts                 Sequential folder batch RAW conversion with AbortController & per-photo mode
├── folder-cull.ts           Pick/Reject/Star culling state, filtering, and persistence
├── parse-text-preset.ts     Fuzzy Fuji X Weekly text recipe parser
├── preset-url.ts            v1 base64url preset encoding/decoding and standardized #recipe= hash params
├── export/
│   └── recipe-card.ts       Configurable Shareable Card canvas renderer (themes, borders, local fonts)
├── ui/
│   ├── backup-panel.ts      Camera snapshots & .filmkit-backup.json restore panel
│   ├── dom.ts               Shared DOM helpers, toast, and serialized modal dialog controller
│   ├── image-analysis.ts    Live RGB/Luma Histogram & Highlight/Shadow Clipping Zebra canvas
│   ├── preset-diff.ts       Pre-Write Camera Preset Diff dialog builder
│   ├── pwa.ts               Service Worker registration & non-intrusive update banner
│   ├── qualify-modal.ts     USB Write Qualification modal & evidence export
│   ├── recipe-card-modal.ts Shareable Card modal, local fonts, and full-res JPEG export
│   ├── recipe-library-modal.ts Curated + Custom Recipe Library modal & CRUD
│   └── shift-pad.ts         Interactive 2D White Balance Shift & Mono WC/MG canvas pad
├── recipes/
│   ├── catalog.ts           Static curated catalog of 20 Fujifilm community recipes
│   └── custom-library.ts    Persistent Custom Recipe Library CRUD & deduplication
├── profile/
│   ├── d185.ts              Fixed 0x201 d185 profile patching, XP5 detection, capture-DR guard
│   ├── enums.ts             Film sim, WB, Kelvin presets, EV codes, FileType/Size/Quality/ColorSpace
│   ├── fp-xml.ts            Fujifilm X RAW Studio .FP1/.FP2/.FP3 XML parser & serializer
│   └── preset-translate.ts  Camera preset ↔ UI value translation & input sanitization
├── ptp/
│   ├── backend.ts           Atomic, serializable CameraBackend interface (convert, convertBatch, presets, battery)
│   ├── session.ts           FujiCamera implementation: connect, convert, writePreset, 0xD36B battery, queue
│   ├── transport.ts         WebUSB bulk transfer I/O with timeouts & 768 MB response ceiling
│   ├── container.ts         Zero-copy PTP container pack/unpack
│   ├── constants.ts         PTP opcodes, Fuji property IDs
│   ├── native-backup.ts     FUJIFILMX-BACKUP (.dat) header validation & ObjectInfo builder
│   └── usb-qualify.ts       USB write qualification runner & conformance evidence builder
└── util/
    ├── binary.ts            Bounds-checked PTPReader, pack/unpack helpers, UTF-16LE PTP strings
    ├── exif.ts              Zero-dependency JPEG EXIF reader (Model, Lens, Focal, f/, Shutter, ISO)
    ├── preview-cache.ts     In-memory LRU ObjectURL preview cache with eviction revocation
    └── raf-thumb.ts         Zero-dependency RAF header (0x54/0x58) embedded JPEG thumbnail extractor
tests/
└── *.test.ts                13 zero-dep unit test suites (`npm test` via Node 22 `--experimental-strip-types`)
```

## PTP Protocol

Communication uses PTP containers over USB bulk transfers:

```
Container (12-byte header + payload):
  [0-3]  uint32 LE: total length
  [4-5]  uint16 LE: type (1=CMD, 2=DATA, 3=RESPONSE)
  [6-7]  uint16 LE: operation code
  [8-11] uint32 LE: transaction ID
  [...]  params (up to 5 × uint32) or data payload
```

### RAW Conversion Workflow

1. `OpenSession` (`0x1002`)
2. `SendObjectInfo` (`0x900C`) + `SendObject2` (`0x900D`) - upload RAF via vendor commands
3. `GetDevicePropValue` (`0x1015`, prop=`0xD185`) - read base conversion profile
4. `SetDevicePropValue` (`0x1016`, prop=`0xD185`) - send patched profile
5. `SetDevicePropValue` (`0x1016`, prop=`0xD183`, value=`0` for preview or `1` for full-res render) - trigger conversion
6. Poll `GetObjectHandles` (`0x1007`) until result handle appears
7. `GetThumb` (`0x100A`, thumbnail preview mode) or `GetObject` (`0x1009`, JPEG / TIFF8 / TIFF16 / HEIF)
8. `DeleteObject` (`0x100B`) in `try/finally` - always clean up temp object
9. `CloseSession` (`0x1003`)

### Preset Read/Write

Camera presets (C1–C7) use standard PTP property operations:
- `D18C`: slot selector (write 1–7 to switch active slot)
- `D18D`: preset name (PTP string)
- `D18E`–`D1A4`: 23 slot properties (film sim, tones, WB, effects, etc.; excludes `D1A5` LiveImageSize)

## D185 Profile Format

The `0xD185` binary profile has a fixed `0x201` (513-byte) header containing `n_props` (`uint16` LE) and the UTF-16LE `IOPCode` string (e.g. `FA179502` for X-Processor 5), followed by up to 29 `uint32` LE parameters (629 bytes standard):

```
[1]  FileType (JPEG/TIFF8/TIFF16/HEIF)  [2]  ImageSize      [3]  ImageQuality
[4]  ExposureBias (1/3-stop millistops) [5]  DynamicRange%  [6]  WideDRange (DR-P)
[7]  FilmSimulation                     [8]  GrainEffect    [9]  ColorChrome
[10] WBShootCond (1=AsShot, 2=Override) [11] WhiteBalance   [12] WBShiftR
[13] WBShiftB                           [14] WBColorTemp    [15] HighlightTone*10
[16] ShadowTone*10                      [17] Color*10       [18] Sharpness*10
[19] NoiseReduction (proprietary table) [20] LensModOpt     [21] ColorSpace (sRGB/AdobeRGB)
[22] BlackImageTone (Mono WC*10)        [23] SmoothSkin     [24] CCFxBlue
[25] MonochromaticRG (Mono MG*10)       [26] Clarity*10
```

- **Capture-DR Guard**: `getCapturedMaxDR()` reads the RAF's captured `DynamicRange`/`WideDRange` and clamps requested DR/DR-P so selecting DR400 or DR-P Strong on a DR100/200 RAW never causes ISP color corruption.
- **X-Processor 5 Detection**: `(parseInt(iopCode, 16) & 0x00ffff00) === 0x00179500` unlocks `0.5`-step `-2.0..+4.0` Highlight/Shadow tones and `±18` Monochromatic WC/MG; older bodies use whole-step `-2..+4` tones and clamp Monochromatic WC/MG to `±9`.

## Build, Test & PWA

- `npm run dev`: local Vite dev server (port 5174)
- `npm run build`: `tsc -b && vite build` (also generates `dist/sw.js` precaching the app shell and hashed assets via the `filmkit-sw` Vite plugin)
- `npm test`: runs zero-dependency unit tests (`node --experimental-strip-types --test tests/*.test.ts`)

## Known Constraints

- **Chromium-only.** WebUSB is not supported in Firefox or Safari.
- **HTTPS required.** WebUSB needs a secure context (`localhost` works for local dev).
- **User gesture required.** `navigator.usb.requestDevice()` must be called from a user click.
- **Large transfers.** RAF files can be up to 95 MB (e.g., 40 MP HDR RAFs) and 16-bit TIFF outputs can reach ~240 MB over USB bulk in 512 KB chunks.
