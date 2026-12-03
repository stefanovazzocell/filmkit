# Fujifilm USB PTP Protocol Reference

This document describes the USB Picture Transfer Protocol (PTP, ISO 15740) dialect that Fujifilm X-series cameras use in USB RAW CONV./BACKUP RESTORE mode. It covers USB transport, session lifecycle, device information, custom slots (C1 to C7), in-camera RAW conversion (`0xD185`), full-camera backup and restore (`FUJIFILMX-BACKUP`), USB write qualification, and unmapped properties.

This document has no link to FUJIFILM Corporation. All formats and behaviors come from black-box USB tests, packet captures, and open-source projects. No Fujifilm binaries or decompiled code appear here, and all camera serial numbers are omitted.

## Contents

1. [Scope, Conventions, and Confidence](#1-scope-conventions-and-confidence)
2. [USB Transport and Session Lifecycle](#2-usb-transport-and-session-lifecycle)
3. [Device Information, Battery, and Shutter Count](#3-device-information-battery-and-shutter-count)
4. [Custom Setting Slots (C1 to C7)](#4-custom-setting-slots-c1-to-c7)
5. [In-Camera RAW Conversion](#5-in-camera-raw-conversion)
6. [Full-Camera Backup and Restore](#6-full-camera-backup-and-restore)
7. [USB Write Qualification](#7-usb-write-qualification)
8. [Unmapped Operations and Properties](#8-unmapped-operations-and-properties)
9. [Sources and Evidence](#9-sources-and-evidence)

---

## 1. Scope, Conventions, and Confidence

This reference covers USB-only PTP in USB RAW CONV./BACKUP RESTORE mode for WebUSB and native libusb hosts. It does not cover Wi-Fi (PTP/IP) or Bluetooth Low Energy (BLE). Read fujikit [S1] for Wi-Fi and BLE details.

All multi-byte integers are little-endian (LE, least significant byte first). Raw byte dumps list bytes in send order, for example `64 00` for uint16 100. Fixed-point tenths (×10) use signed int16 (or int32 in `0xD185`) scaled by 10, for example +1.5 is 15 and -2.0 is -20. Citations [S1] to [S12] point to open-source projects, and [E1] to [E5] point to hardware tests in Section 9.

Every claim in this document uses one of four confidence labels:

| Label | Meaning |
|---|---|
| Verified | Observed directly on real hardware over USB (X-T5 fw 4.32 on Linux WebUSB [E1] to [E4], or X100VI fw 1.10 on macOS [E5]). |
| Known | Documented or used in open-source projects or X RAW Studio captures, but not re-tested here on every camera model. |
| Suspected | Inferred from partial tests or nearby codes. Open doubts are stated. |
| Unknown | Observed opcode, property ID, or byte range with no known meaning. |

---

## 2. USB Transport and Session Lifecycle

### 2.1 USB Descriptors and Transport

| Aspect | Specification | Confidence | Sources |
|---|---|---|---|
| Vendor ID (VID) | 0x04CB (FUJIFILM) | Verified | [E1], [E2], [E5], [S6] |
| Product ID (PID) | Model-specific: X-T5 0x02FC, X100VI 0x0305 | Verified | [E2], [E5] |
| Interface | USB Configuration 1, Interface 0 (Still Image Class / PTP) | Verified | [E1], [E2], [E5] |
| Endpoints | 1 Bulk OUT and 1 Bulk IN (EP 1 on X-T5). Optional Interrupt IN is unused. | Verified | [E2], [S1] |
| Bulk Chunking | 512 KiB chunks for large transfers (RAFs up to 95 MB, 16-bit TIFFs up to 241 MB, 768 MB cap for GFX100) | Verified | [E3], [S3] |
| Zero-Length Packet | If an OUT payload is a multiple of max packet size (512 B), send a 0-byte OUT packet. Accept a single 0-byte IN packet. | Verified | [E3] |
| Host OS Contention | Linux requires udev rules and releasing gvfs-gphoto2. On macOS, `ptpcamerad` holds Interface 0 (`0xe00002c5`) until killed. | Verified | [E2], [E5], [S1] |
| Camera Lockout | Physical camera buttons lock while USB is active. Opening camera menus can drop the session. | Known | [S11], [S1] |

### 2.2 PTP 12-Byte Container Header

Every USB PTP transaction uses ISO 15740 bulk containers (Verified [E1] to [E5]):

```text
Offset  Size  Type    Field
0x00    4     uint32  Total container length in bytes (minimum 12)
0x04    2     uint16  Type: 1 Command, 2 Data, 3 Response, 4 Event
0x06    2     uint16  Operation code (Command/Data) or Response code
0x08    4     uint32  Transaction ID (increases by 1 per call)
0x0C    var   ...     0 to 5 uint32 params (Command/Response) or payload (Data)
```

For a read command (for example GetDevicePropValue), the host sends a Command, the camera sends optional Data, and the camera sends a Response. For a write command (for example SetDevicePropValue or SendObject), the host sends a Command, the host sends Data with the same opcode and transaction ID, and the camera sends a Response.

### 2.3 Session Lifecycle

| Step | Wire Behavior | Confidence | Sources |
|---|---|---|---|
| OpenSession (`0x1002`) | Param `[1]` (SessionID 1), initial txID 0 or 1. Returns `0x2001` (OK). | Verified | [E1], [E2], [E5] |
| Stale Session Recovery | If OpenSession returns `0x201E`, send CloseSession (`0x1003`), reset the USB interface and txID to 0, and retry OpenSession. On X-T5, a retry with a non-zero txID fails with `0x2006`. | Known | [S9], [S1] |
| CloseSession (`0x1003`) | No params. Send on disconnect. | Verified | [E2], [E4] |
| Heartbeat (`0xD212`) | GetDevicePropValue(`0xD212`) works as a keepalive (`00 00` when idle on X-T5 4.32). On Wi-Fi PTP/IP it returns an event array (`u16 count`, `count × (u16 code, u32 val)`). | Verified (USB) / Known (Wi-Fi) | [E2], [S1], [S2] |
| USB Mode (`0xD16E`) | Reads uint16 6 in RAW Conv/Backup mode. Prior work reports 5 for Tether, 6 for RAW Conv/Backup, and 8 for Webcam (bitmask meaning is Suspected). | Verified (6) / Known (5, 8) | [E2], [E5], [S2] |
| GetDevicePropDesc (`0x1014`) | Listed in OperationsSupported, but returns `0x2002` (GeneralError) on X-T5 and X-H2. Do not rely on it. | Known | [S9], [S1] |

### 2.4 Common PTP Response Codes

| Code | Name | Meaning in Fujifilm USB Mode | Confidence |
|---|---|---|---|
| 0x2001 | OK | Accepted. For slot writes, OK does not guarantee persistence. Always read back [S7]. | Verified [E1], [E3] |
| 0x2002 | GeneralError | Returned by the GetDevicePropDesc stub or a generic failure. | Known [S9] |
| 0x2006 | ParameterNotSupported | For example, X-T5 OpenSession retry with a non-zero txID. | Known [S9] |
| 0x2009 | InvalidObjectHandle | Bad handle passed to GetObject or DeleteObject. | Known [S1] |
| 0x200A | DevicePropNotSupported | Property not supported in this USB mode (for example `0xD307` or Wi-Fi `0xDFxx`). | Verified [E5] |
| 0x200F | AccessDenied | Native backup restore rejected (wrong ObjectInfo length, bad checksum, dirty session, or slot name length budget exceeded). | Known [S4] |
| 0x2019 | DeviceBusy | Camera busy during conversion or mode switch. | Known [S1] |
| 0x201C | InvalidDevicePropValue | Out of range or blocked by another setting (for example `0xD190`/`0xD19D`/`0xD19E` when `0xD191` ≠ 0, `0xD19F` under monochrome, or `0xD19C` when `0xD199` ≠ `0x8007`). | Verified [E3] |
| 0x201E | SessionAlreadyOpen | Stale session from a prior client or OS daemon. | Known [S1], [S9] |

---

## 3. Device Information, Battery, and Shutter Count

### 3.1 GetDeviceInfo (`0x1001`)

GetDeviceInfo returns standard PTP strings and uint16 capability lists (Verified [E2], [E5]). On X-T5 fw 4.32 [E2], it returns Model `"X-T5"`, DeviceVersion `"4.32"`, a non-empty ASCII SerialNumber, 20 operations (`0x1001` to `0x100D`, `0x1014` to `0x1017`, `0x900C`, `0x900D`, `0x901D`), and 61 properties (`0x5005`, `0x5015`, plus 59 vendor properties in `0xD001` to `0xD36B`).

If `0xD18C` appears in DevicePropertiesSupported, the camera supports USB custom-slot editing. If `0x900C`, `0x900D`, and `0xD185` appear, the camera supports in-camera RAW conversion (Verified [E2], [E5]). The SD card is hidden in this mode, so GetObjectHandles returns 0 handles until a RAW conversion creates a temporary output (Verified [E3], [E5]).

### 3.2 Processor Generation, Firmware, and Battery

| Prop ID | Name | Type | X-T5 4.32 Value | Meaning | Confidence | Sources |
|---|---|---|---|---|---|---|
| 0xD184 | IOPCodes | PTP String | `"FF179502,FA179502"` | Platform IDs. Mask `(parseInt(iop, 16) & 0x00FFFF00) === 0x00179500` identifies X-Processor 5 (X-T5, X100VI). `FA179502` also appears in `0xD185`. | Verified (value) / Known (mask) | [E2], [S2] |
| 0xD186 | FirmwareVersion | PTP String | `"X-T5_0200"` | Internal firmware tag (also MakerNote `0x1447`). | Verified | [E2], [E3] |
| 0xD187 | FirmwareVersion2 | PTP String | `"X-T5_0200"` | Secondary internal firmware tag (also MakerNote `0x1448`). | Verified | [E2], [E3] |
| 0xD36B | BatteryInfo2 | PTP String | `"59,0,0"` | Preferred battery source. First number is exact percent (0 to 100). Second and third numbers are Suspected grip or secondary slots. | Verified (1st) / Suspected (2nd, 3rd) | [E2] |
| 0xD36A | BatteryInfo1 | uint32 LE | 10 (at 59%) | Internal bar enum (10 at 59%, 11 at about 75%). Not a percentage. | Verified | [E2] |
| 0x5001 | BatteryLevel | uint8/16 | Not advertised | Standard PTP percentage fallback on bodies without `0xD36B`. | Known | [S6] |

### 3.3 Shutter Count Over USB

Live shutter count is not exposed over USB PTP in this mode (Verified [E2], [E3]). All 56 readable vendor properties on X-T5 fw 4.32 contained no shutter or frame counter. MakerNote tag `0x1438` in converted images is a per-image EXIF sequence number, not a live USB property or guaranteed mechanical shutter count.

---

## 4. Custom Setting Slots (C1 to C7)

Custom slots (C1 to C7 on X-T5, X100VI, and X-H2, or C1 to C4 on X-S10, X-S20, and X-M5 [S1]) use GetDevicePropValue (`0x1015`) and SetDevicePropValue (`0x1016`). Property `0xD18C` is a stateful edit cursor (a pointer stored in camera RAM) that selects which slot `0xD18D` to `0xD1A4` address.

### 4.1 Slot Property Table (`0xD18C` to `0xD1A5`)

| Prop ID | Name | Wire Type | Values / Encoding | Confidence | Notes |
|---|---|---|---|---|---|
| 0xD18C | PresetSlot | uint16 | 1 to 7 (C1 to C7) | Verified [E1], [E3], [E5] | Persists across sessions. Does not change active shooting slot [S12]. Wait 100 ms and read back after writing. |
| 0xD18D | PresetName | PTP String | u8 count (incl. NUL) + UTF-16LE + `00 00` | Verified [E3], [E5] | Up to 25 ASCII chars on X-T5 4.32 [E3] and X100VI 1.32 [S8]. 14 chars on older bodies [S5]. |
| 0xD18E | ImageSize | uint16 | 7 = L 3:2 (other values Suspected) | Verified (7) / Suspected (others) | See Section 4.4 for `0x08` ambiguity. Not written by recipe editors. |
| 0xD18F | ImageQuality | uint16 | 4 = RAW+FINE, 5 = RAW+NORMAL | Verified [E2], [E5] | Other values Suspected. Not written by recipe editors. |
| 0xD190 | DynamicRange | uint16 | 100, 200, 400, 0xFFFF (Auto) | Verified [E3], [E4] | 0 and 800 refused. Locked (`0x201C`) when `0xD191` ≠ 0. |
| 0xD191 | DRangePriority | uint16 | 0 Off, 1 Weak, 2 Strong, 0x8000 Auto | Verified [E3], [E4] | 3 (Plus) refused in slots. Non-zero locks `0xD190`, `0xD19D`, `0xD19E`. |
| 0xD192 | FilmSimulation | uint16 | 0x01 to 0x14 (Section 4.2) | Verified [E3], [E5] | Caps at `0x14` (Reala Ace) on X-T5 4.32 (`0x15` and `0x16` refused). Gates `0xD193`, `0xD194`, `0xD19F`. |
| 0xD193 | MonoWC | int16 (×10) | -180 to +180 (-18 to +18, step 10) | Verified [E3], [E4] | Writable under Acros and Monochrome (incl. 0). Refused under Sepia. Hidden under color sims. |
| 0xD194 | MonoMG | int16 (×10) | -180 to +180 (-18 to +18, step 10) | Verified [E3], [E4] | Same gating and range as `0xD193`. |
| 0xD195 | GrainEffect | uint16 | Write: 1 Off, 2 Wk-Sm, 3 Str-Sm, 4 Wk-Lg, 5 Str-Lg. Read: also 6 Off-Sm, 7 Off-Lg. | Verified [E3], [E5] | Direct writes of 0, 6, 7 refused. Writing 1 reads back as 6 or 7 and keeps the last grain size. |
| 0xD196 | ColorChrome | uint16 | 1 Off, 2 Weak, 3 Strong | Verified [E3], [E5] | 1-indexed. |
| 0xD197 | ColorChromeFxBlue | uint16 | 1 Off, 2 Weak, 3 Strong | Verified [E3] to [E5] | 1-indexed. |
| 0xD198 | SmoothSkin | uint16 | 1 Off, 2 Weak, 3 Strong | Verified [E3], [E4] | 1-indexed. |
| 0xD199 | WhiteBalance | uint16 | Mode enum (Section 4.2) | Verified [E3] to [E5] | Mask int16 reads with `0xFFFF`. Changing mode loads that mode's saved shift. |
| 0xD19A | WBShiftR | int16 | -9 to +9 (1:1, not ×10) | Verified [E3] to [E5] | ±10 refused. |
| 0xD19B | WBShiftB | int16 | -9 to +9 (1:1, not ×10) | Verified [E3] to [E5] | ±10 refused. |
| 0xD19C | ColorTemp | uint16 | 2500 to 10000 (Kelvin) | Verified [E3], [E4] | Writable only when `0xD199` = `0x8007`. Accepts arbitrary values (for example 3500K). 2000K and 12000K refused. Resets `0xD19A`/`0xD19B` to (0, 0). |
| 0xD19D | HighlightTone | int16 (×10) | -20 to +40 (-2.0 to +4.0, step 5) | Verified [E3], [E4] | Locked when `0xD191` ≠ 0. -4.0, -2.5, and +4.5 refused on X-T5 4.32. |
| 0xD19E | ShadowTone | int16 (×10) | -20 to +40 (-2.0 to +4.0, step 5) | Verified [E3], [E4] | Same lock and range as `0xD19D`. |
| 0xD19F | Color | int16 (×10) | -40 to +40 (-4 to +4, step 10) | Verified [E3], [E5] | Color sims only. Refused under Acros, Monochrome, and Sepia. |
| 0xD1A0 | Sharpness | int16 (×10) | -40 to +40 (-4 to +4, step 10) | Verified [E3], [E5] | Full -4 to +4 range accepted. |
| 0xD1A1 | HighIsoNR | uint16 | Non-linear table (Section 4.2) | Verified [E3] | All 9 values (-4 to +4) tested on X-T5 4.32. |
| 0xD1A2 | Clarity | int16 (×10) | -50 to +50 (-5 to +5, step 10) | Verified [E3], [E4] | Reported refused outside single-frame drive on some bodies (Known [S1]). |
| 0xD1A3 | LensModOpt | uint16 | 1 On, 2 Off | Verified [E4] | Tested via X-T5 menu diff. Not written by recipe editors. |
| 0xD1A4 | ColorSpace | uint16 | 1 sRGB, 2 Adobe RGB | Verified [E4] | Tested via X-T5 menu diff. Not written by recipe editors. |
| 0xD1A5 | LiveImageSize | uint16 | Not slot data | Known [S7], [S1] | Camera live shooting size. Exclude from all slot reads, writes, and restores (`0xD18E` to `0xD1A4` only). |

### 4.2 Enum Tables

Film Simulations (`0xD192` slot, `0xD185` idx 7, `0xD001` live). Verified [E3], [E5] / Known [S5], [S6]:

| Code | Name | Group | Code | Name | Group |
|---|---|---|---|---|---|
| 0x01 | Provia (Standard) | Color | 0x0B | Classic Chrome | Color |
| 0x02 | Velvia (Vivid) | Color | 0x0C | Acros | Mono (tunable) |
| 0x03 | Astia (Soft) | Color | 0x0D | Acros + Yellow | Mono (tunable) |
| 0x04 | PRO Neg. Hi | Color | 0x0E | Acros + Red | Mono (tunable) |
| 0x05 | PRO Neg. Std | Color | 0x0F | Acros + Green | Mono (tunable) |
| 0x06 | Monochrome | Mono (tunable) | 0x10 | Eterna (Cinema) | Color |
| 0x07 | Monochrome + Yellow | Mono (tunable) | 0x11 | Classic Neg. | Color |
| 0x08 | Monochrome + Red | Mono (tunable) | 0x12 | Eterna Bleach Bypass | Color |
| 0x09 | Monochrome + Green | Mono (tunable) | 0x13 | Nostalgic Neg. | Color |
| 0x0A | Sepia | No-Color (no WC/MG) | 0x14 | Reala Ace | Color |

White Balance Modes (`0xD199` slot, `0xD185` idx 11, `0x5005` live). Verified (`0x0002`, `0x0004`, `0x0006`, `0x8001`–`0x8003`, `0x8006`, `0x8007`, `0x8020`, `0x8021` via `--full` qualification and slot sweeps) [E1], [E3]–[E5] / Known (`0x0000`, `0x0008`, `0x8008`–`0x800A`) [S5], [S7]:

| Code | Mode | Code | Mode |
|---|---|---|---|
| 0x0000 | As Shot (`0xD185` only) | 0x8003 | Fluorescent 3 (Cool White) |
| 0x0002 | Auto | 0x8006 | Shade |
| 0x0004 | Daylight | 0x8007 | Color Temperature (Kelvin) |
| 0x0006 | Incandescent | 0x8008 | Custom 1 |
| 0x0008 | Underwater | 0x8009 | Custom 2 |
| 0x8001 | Fluorescent 1 (Daylight) | 0x800A | Custom 3 |
| 0x8002 | Fluorescent 2 (Warm White) | 0x8020 | Auto (White Priority) |
| | | 0x8021 | Auto (Ambience Priority) |

High ISO Noise Reduction (`0xD1A1` slot, `0xD185` idx 19). Verified [E3] (all 9 values on X-T5 4.32):

| UI | Wire uint16 | LE Bytes | UI | Wire uint16 | LE Bytes |
|---|---|---|---|---|---|
| -4 | 0x8000 | 00 80 | +1 | 0x1000 | 00 10 |
| -3 | 0x7000 | 00 70 | +2 | 0x0000 | 00 00 |
| -2 | 0x4000 | 00 40 | +3 | 0x6000 | 00 60 |
| -1 | 0x3000 | 00 30 | +4 | 0x5000 | 00 50 |
| 0 | 0x2000 | 00 20 | | | |

### 4.3 Required Write Order and Timing

Follow these steps to prevent `0x201C` rejections and overwritten values (Verified [E1], [E3], [E5], [S1], [S8]):

1. Write `0xD18C` (1 to 7) to select the slot, wait 100 ms, and read back `0xD18C`. If it does not match, stop.
2. Write `0xD18D` (slot name) and read it back immediately to detect truncation on older bodies.
3. Wait 20 ms between each SetDevicePropValue call.
4. Write `0xD192` (Film Simulation) first so the camera unlocks Mono WC/MG (`0xD193`/`0xD194`) or Color (`0xD19F`).
5. Write `0xD191` (D-Range Priority) before `0xD190`, `0xD19D`, and `0xD19E`. If unlocking DR and tones, write `0xD191` = 0 first. If target `0xD191` ≠ 0, skip `0xD190`, `0xD19D`, and `0xD19E`.
6. Write `0xD190`, `0xD193`/`0xD194` (tunable mono only), `0xD195`, `0xD196`, `0xD197`, and `0xD198`.
7. Write `0xD199` (WB mode), then `0xD19C` (Kelvin, if `0xD199` = `0x8007`), then `0xD19A` (WB Shift R), then `0xD19B` (WB Shift B). Write `0xD19C` before shifts because it resets both shifts to (0, 0) [E3].
8. Write `0xD19D`, `0xD19E`, `0xD19F` (color sims only), `0xD1A0`, `0xD1A1`, and `0xD1A2`.
9. Read back every written property and make sure that the bytes match (treat Grain Off 1 as equal to 6 or 7).

### 4.4 Cross-Property Quirks

Hidden monochrome and color values stay in camera memory (Verified [E4], [E5], [S1]). If you switch a slot from monochrome to color, `0xD193` and `0xD194` remain readable but reject writes. To restore hidden `0xD19F` (Color) on a monochrome slot, select a color sim (for example Provia), write `0xD19F`, and switch back to monochrome.

Byte-identical restore caveat (Verified [E3]): after monochrome↔color transitions or Large→Off grain transitions, hidden `0xD193`/`0xD194` (which reject writes once back in color) and `0xD195` (writing Grain Off `1` after Large grain reads back `0x07` Off-Large instead of `0x06` Off-Small) can legitimately differ from a pre-test snapshot. This is expected camera firmware behavior rather than a restore regression.

Writing `0xD199` immediately loads the shift stored for that WB mode into `0xD19A` and `0xD19B` (Verified [E3]). Always write shifts after `0xD199` and `0xD19C`.

ImageSize (`0xD18E`) has one open doubt (Suspected [E4]). Changing Image Size on the X-T5 menu from L 3:2 to M 16:9 changed `0xD18E` from `0x07` to `0x08`, while `0x08` is L 16:9 (and `0x05` is M 16:9) in `0xD185` [E3], [S2]. Either `0xD18E` uses a different enum order or L 16:9 was selected in that test.

---

## 5. In-Camera RAW Conversion

The camera processes uploaded RAF files on its own image processor (ISP). This behavior matches Fujifilm X RAW Studio (Verified [E3], [S2], [S3], [S5]).

### 5.1 Conversion Steps

1. Call SendObjectInfo (`0x900C`) with params `[0, 0, 0]`. Send a standard PTP ObjectInfo with `ObjectFormat = 0xF802` (required because `0x5000` fails silently), `CompressedSize = raf.byteLength`, `Filename = "FUP_FILE.dat"`, and 3 empty PTP strings (`00`).
2. Call SendObject2 (`0x900D`) with params `[]`. Send the raw `.RAF` bytes in 512 KiB chunks with a 60 s timeout for 95 MB HDR RAFs.
3. Call GetDevicePropValue(`0xD185`) to read the camera's "As Shot" profile (625 bytes on X-T5 fw 4.32 [E3]).
4. Copy the base profile into a buffer of at least 629 bytes (`n_props = 0x1D`), keep the `0x201`-byte header and untouched EXIF sentinels, overwrite only changed fields, and call SetDevicePropValue(`0xD185`).
5. Clear stale handles with GetObjectHandles and DeleteObject. Then call SetDevicePropValue(`0xD183`) with uint16 `0` for fast preview or `1` for full render.
6. Poll GetObjectHandles (`0x1007`, params `[0xFFFFFFFF, 0, 0]`) every 100 ms until a handle appears.
7. Download the result with GetObject (`0x1009`, up to 120 s timeout for 241 MB 16-bit TIFFs) or GetThumb (`0x100A`, 640×480 JPEG).
8. Call DeleteObject (`0x100B`) to free camera RAM.

While the RAF stays in camera RAM, repeat only steps 4 to 8 for fast re-conversion (380 to 430 ms per JPEG on X-T5 4.32 [E3]).

### 5.2 `0xD185` Binary Layout

The payload has a fixed `0x201`-byte (513 B) header followed by int32 or uint32 LE parameters (Verified on X-T5 4.32 [E3] / Known across generations [S2], [S3]):

```text
Offset      Size  Type      Field
0x000       2     uint16    n_props (0x1D = 29 in standard 629-byte payload)
0x002       1     uint8     IOPCode char count (UTF-16LE, incl. NUL)
0x003..200  510   UTF-16LE  IOPCode string (for example "FA179502"), zero-padded
0x201+4*i   4     int32     Parameter i (0 <= i < n_props)
```

Cameras return 601, 605, 625 (X-T5 4.32), 629, or 632 bytes depending on model and firmware. X-T5 4.32 accepts the standard 629-byte payload (`n_props = 0x1D`) [E3], which matches X RAW Studio [S2].

| Idx | Offset | Field | Wire Encoding (int32 / uint32 LE) | Confidence |
|---|---|---|---|---|
| 0 | 0x201 | ShootingCondition | Camera sentinel (keep from base profile) | Known [S2] |
| 1 | 0x205 | FileType | 0x07 JPEG, 0x09 TIFF 8-bit, 0x0B TIFF 16-bit, 0x12 HEIF | Verified [E3] |
| 2 | 0x209 | ImageSize | 0x07 L 3:2, 0x08 L 16:9, 0x09 L 1:1, 0x04 M 3:2, 0x05 M 16:9, 0x06 M 1:1, 0x01 S 3:2, 0x02 S 16:9, 0x03 S 1:1 | Verified (L 3:2/16:9/1:1, M/S 3:2) [E3] / Known (others) [S2] |
| 3 | 0x20D | ImageQuality | 0x02 Fine, 0x03 Normal | Verified [E3] |
| 4 | 0x211 | ExposureBias | Millistops in 1/3-EV steps (-3000 to +3000, for example +333, -667) | Verified (±3 EV) [E3] / Known [S2] |
| 5 | 0x215 | DynamicRange | 100, 200, 400 | Verified [E3] |
| 6 | 0x219 | WideDRange (DR-P) | 0 Off, 1 Weak, 2 Strong, 3 Plus (HDR800+ RAF only) | Verified [E3] |
| 7 | 0x21D | FilmSimulation | 0x01 to 0x14 (Section 4.2) | Verified [E3] |
| 8 | 0x221 | GrainEffect | 1 Off, 2 Wk-Sm, 3 Str-Sm, 4 Wk-Lg, 5 Str-Lg | Verified [E3] |
| 9 | 0x225 | ColorChrome | 1 Off, 2 Weak, 3 Strong | Verified [E3] |
| 10 | 0x229 | WBShootCond | 1 On (As Shot), 2 Off (use idx 11) | Verified [E3] |
| 11 | 0x22D | WhiteBalance | 0x0000 As Shot, or WB enum (Section 4.2) | Verified [E3] |
| 12 | 0x231 | WBShiftR | -9 to +9 (1:1) | Verified [E3] |
| 13 | 0x235 | WBShiftB | -9 to +9 (1:1) | Verified [E3] |
| 14 | 0x239 | WBColorTemp | Kelvin (2500 to 10000) | Verified [E3] |
| 15 | 0x23D | HighlightTone | ×10 (-20 to +40 on X-T5 4.32, Section 5.3) | Verified [E3] |
| 16 | 0x241 | ShadowTone | ×10 (-20 to +40 on X-T5 4.32, Section 5.3) | Verified [E3] |
| 17 | 0x245 | Color | ×10 (-40 to +40, 0 for mono and Sepia) | Verified [E3] |
| 18 | 0x249 | Sharpness | ×10 (-40 to +40) | Verified [E3] |
| 19 | 0x24D | NoiseReduction | Non-linear NR enum (Section 4.2) | Verified [E3] |
| 20 | 0x251 | LensModulationOpt | 1 On, 2 Off | Known [S2] |
| 21 | 0x255 | ColorSpace | 1 sRGB, 2 Adobe RGB | Verified [E3] |
| 22 | 0x259 | BlackImageTone | Mono Warm/Cool ×10 (-180 to +180 on XP5) | Verified [E3] |
| 23 | 0x25D | SmoothSkin | 1 Off, 2 Weak, 3 Strong | Verified [E3] |
| 24 | 0x261 | CCFxBlue | 1 Off, 2 Weak, 3 Strong | Verified [E3] |
| 25 | 0x265 | MonochromaticRG | Mono Magenta/Green ×10 (-180 to +180 on XP5) | Verified [E3] |
| 26 | 0x269 | Clarity | ×10 (-50 to +50) | Verified [E3] |
| 27 to 28 | 0x26D to 0x271 | Reserved | Keep from base profile (or 0) | Unknown |

### 5.3 Multi-RAF and MakerNote Findings

Tests on X-T5 fw 4.32 [E3] used four RAFs: DR100 (ISO 125, 34.3 MB), DR200 (ISO 250), DR400 (ISO 500), and a 3-frame HDR800+ composite (ISO 125, 94.1 MB). All findings below are Verified:

- DR100 RAF: The ISP ignores DR200, DR400, and all DR-P levels (MakerNote `0x1403` stays 100).
- DR200 RAF: Supports DR100, DR200, and DR-P Weak (1). Strong (2) and Plus (3) cap at Weak.
- DR400 RAF: Supports DR100, DR200, DR400, and DR-P Weak or Strong. Plus (3) caps at Strong.
- HDR800+ RAF (MakerNote `0x1150` = 128, `0x1151` = 3, `0x1152` = 3, `0x1403` = 800): Supports DR-P Weak (1), Strong (2), and Plus (3, MakerNote `0x1443` = 1, `0x1444` = 3). Renders take 2.65 to 3.39 s instead of 0.38 to 0.43 s.
- Non-zero WideDRange zeroes HighlightTone and ShadowTone (MakerNote `0x1040` = 0, `0x1041` = 0).
- Sending -4.0 (-40) for Highlight or Shadow Tone causes the X-T5 ISP to reset both to 0 (`0x1040` = 0, `0x1041` = 0). Valid range is -2.0 to +4.0 in 0.5 steps.
- Sending Acros+R with WC +18 (+180) and MG -18 (-180) succeeds (MakerNote `0x1049` = 18, `0x104B` = 238, unsigned 8-bit two's complement of -18).
- Some older bodies fall back to 2500K on non-preset Kelvin values [S2], so clients can snap to presets (for example 3500K to 3400K). X-T5 4.32 supports 3500K natively in capture and slots [E3], [E4].

### 5.4 Output Formats and Sizes

Tested on X-T5 fw 4.32 with a 40 MP (7728×5152) RAF (Verified [E3]):

| Case | FileType | Requested | Actual Output | Dimensions | Size | Time | Notes |
|---|---|---|---|---|---|---|---|
| JPEG Fine L 3:2 | 0x07 | L 3:2 / Fine | JPEG (sRGB) | 7728×5152 | 15.08 MB | 426 ms | Full 40 MP |
| JPEG Fine M 3:2 | 0x07 | M 3:2 / Fine | JPEG (sRGB) | 5472×3648 | 8.02 MB | 402 ms | 20 MP |
| JPEG Fine S 3:2 | 0x07 | S 3:2 / Fine | JPEG (sRGB) | 3888×2592 | 4.19 MB | 388 ms | 10 MP |
| JPEG Fine L 16:9 | 0x07 | L 16:9 / Fine | JPEG (sRGB) | 7728×4344 | 12.73 MB | 415 ms | 16:9 crop |
| JPEG Fine L 1:1 | 0x07 | L 1:1 / Fine | JPEG (sRGB) | 5152×5152 | 10.21 MB | 415 ms | 1:1 crop |
| JPEG Normal L 3:2 | 0x07 | L 3:2 / Normal | JPEG (sRGB) | 7728×5152 | 6.96 MB | 408 ms | MakerNote `0x1000` = NORMAL |
| JPEG Normal S 3:2 | 0x07 | S 3:2 / Normal | JPEG (sRGB) | 3888×2592 | 1.85 MB | 383 ms | |
| sRGB vs Adobe RGB | 0x07 | S 3:2 / Fine | JPEG | 3888×2592 | 4.19 / 4.14 MB | 390 ms | EXIF ColorSpace = 1 (sRGB) or 65535 (Adobe RGB) |
| HEIF Fine S 3:2 | 0x12 | S 3:2 / Fine | HEIF (`ftyp`) | 3888×2592 | 2.92 MB | 406 ms | Honors ImageSize, 10-bit HEVC |
| TIFF 8-bit | 0x09 | S 3:2 (ignored) | TIFF [8,8,8] | 7728×5152 | 121.8 MB | 909 ms | Ignores ImageSize, always full sensor |
| TIFF 16-bit | 0x0B | S 3:2 (ignored) | TIFF [16,16,16] | 7728×5152 | 241.2 MB | 1164 ms | Ignores ImageSize, always full sensor |
| Fast Preview (`0xD183`=0) | 0x07 | S 3:2 / Normal | JPEG (sRGB) | 3888×2592 | 1.85 MB | 395 ms | Includes EXIF and MakerNote |
| Thumbnail (GetThumb) | 0x07 | `0x100A` | JPEG | 640×480 | 16.6 KB | 385 ms | No EXIF or MakerNote |

---

## 6. Full-Camera Backup and Restore

Cameras expose a full binary snapshot of all menus and C1 to C7 slots as virtual ObjectHandle 0 with ObjectFormat `0x5000` [E5], [S1], [S2], [S4].

### 6.1 Wire Operations

To download a backup (Verified on X100VI 1.10 [E5] / Known on X-T5 [S1], [S2], [S4]):

1. Call GetObjectInfo(0) (`0x1008`, param `[0]`) and make sure that it returns `0x2001`.
2. Call GetObject(0) (`0x1009`, param `[0]`, 60 s timeout) to read the raw `FUJIFILMX-BACKUP` bytes (70,524 bytes on X100VI fw 1.10).

To upload a backup (Known, X-T5 tested in helios [S4], [S1]):

1. Build a 1076-byte ObjectInfo buffer of zeroes with `ObjectFormat = 0x5000` (uint16 LE at `+0x04`) and `ObjectCompressedSize = file.length` (uint32 LE at `+0x08`).
2. Call SendObjectInfo (`0x100C`, params `[0, 0]`) with that 1076-byte buffer.
3. Call SendObject (`0x100D`, params `[]`, 60 s timeout) with the raw backup bytes.

### 6.2 Binary Header

The header format below is Verified [E5] / Known [S4]:

| Offset | Size | Type | Field | Notes |
|---|---|---|---|---|
| 0x00 | 16 | ASCII | Magic | `"FUJIFILMX-BACKUP"` |
| 0x10 | 4 | ASCII | Version | `"0100"` |
| 0x14 | 32 | ASCII | Model | NUL-padded (for example `"X-T5"`, `"X100VI"`). Refuse cross-model restores. |
| 0x34 | 32 | ASCII | Body Identity | Serial-like body ID. Treat backup files as private. |
| 0x98 | 4 | uint32 | payloadStart | Always `0x000000A8` |
| 0xA0 | 4 | uint32 | payloadLength | Must satisfy `payloadStart + payloadLength === file.length` |
| 0xA8… | var | binary | Payload | Global menus, checksum, and C1 to C7 slot records (last seven `0x400`-aligned blocks on X-T5 and X100VI). |

### 6.3 Restore Caveats

All restore caveats below are Known [S4], [S1]:

- Do not send a 1088-byte ObjectInfo. The camera rejects it with `0x200F` (AccessDenied) [S4].
- On X-T5, run restore as the first operation after power-on. A dirty session, a bad checksum, or seven slot names totaling over 95 chars causes `0x200F` [S4].
- Turn the camera off and back on after SendObject returns `0x2001` so all restored menus apply.
- Do not edit or flash backups across models or firmware versions. Offsets and checksums differ between cameras [S1].

---

## 7. USB Write Qualification

Because `0x2001` (OK) does not prove that a slot write persisted, FilmKit Studio ports fujikit v0.2.2's qualification bar (`src/ptp/usb-qualify.ts`) to test camera and firmware pairs on the body's last custom slot only (C7 on 7-slot bodies, or C4 on 4-slot bodies) [E1], [E5], [S1]:

1. Read GetDeviceInfo and make sure that it returns an exact `major.minor` firmware string, a non-empty serial number, and `0xD18C` support.
2. Probe C1 to C7 in order (retrying once on refusal before treating a slot as missing, rejecting gaps, and enforcing known 7-slot counts on X100VI and X-T5). Hash the backup (`backup_sha256`) and save it before any write.
3. Write the canonical `"DialIn Test"` recipe to the last custom slot, make sure that every write returns OK, and read that slot back. Written properties must match (Grain Off 1 equals 6 or 7) and unwritten properties must not change.
4. When the optional `--full` mode is enabled, also write and read back every film simulation, white balance, grain, and color chrome value in that slot and record any refused values under `coverage`. Kelvin is covered only when the target slot's original white balance is `0x8007`.
5. Restore the target slot from the backup (including `0xD191` and hidden monochrome properties), read all existing slots, and make sure that every slot matches the backup byte-for-byte.
6. For the restart test, write `"DialIn Test"` to the target slot, record its hash, power-cycle the camera, and reconnect. Make sure that the target slot still matches the test hash and earlier slots still match the backup, then restore the target slot and re-read all slots byte-for-byte.

FilmKit Studio's port is verified against fujikit v0.2.2's published conformance trace (`conformance/qualify-usb.trace.json`), and the X-T5 4.32 WebUSB evidence record is archived in fujikit at `records/community/X-T5-4.32.json` [S1], [E1].

### Hardware Results (Verified)

| Body | Firmware | Host / Transport | Write | Readback | Exact Restore | Restart Test | Status | Evidence |
|---|---|---|---|---|---|---|---|---|
| X-T5 | 4.32 | Linux (WebUSB / FilmKit Studio) | Pass (16 props + name; `--full`: all 20 film sims, 9 WB modes, grain, color chrome) | Pass | Pass (C1 to C7 identical) | Pass | qualified | [E1] |
| X100VI | 1.10 | macOS (libusb / fujikit) | Pass | Pass | Pass (C1 to C7 identical) | Pass | qualified | [E5] |

---

## 8. Unmapped Operations and Properties

These items were observed on X-T5 fw 4.32 in USB RAW CONV./BACKUP RESTORE mode [E2]. Operation `0x901D` (Unknown) appears in OperationsSupported alongside `0x900C` and `0x900D`, but its purpose is unknown.

Most readable non-slot properties mirror the camera's live shooting state outside C1 to C7 (documented on X-H2 in fujifilm-ptp-recipes [S7] and fujikit [S1]). Four remain Unknown:

| Prop ID | X-T5 4.32 Idle [E2] | Role | Confidence |
|---|---|---|---|
| 0x5005 | (std PTP) | Live White Balance mode | Known [S7], [S1] |
| 0x5015 | (std PTP) | Live Sharpness | Known [S7], [S1] |
| 0xD001 | 1 | Live Film Simulation | Known [S7] / Verified (X100VI) [E5] |
| 0xD007 | 100 | Live Dynamic Range (%) | Known [S7], [S1] |
| 0xD008 | 0 | Live Color (×10) | Known [S7], [S1] |
| 0xD00A | 1 | Live Color Space (1 = sRGB) | Known [S7], [S1] |
| 0xD00B | 0 | Live WB Shift R | Known [S7], [S1] |
| 0xD00C | 0 | Live WB Shift B | Known [S7], [S1] |
| 0xD017 | 0 | Live Color Temperature (K) | Known [S7], [S1] |
| 0xD018 | 4 | Live Image Quality (4 = RAW+FINE) | Known [S7], [S1] |
| 0xD01C | 0x2000 | Live High ISO NR (0) | Known [S7], [S1] |
| 0xD023 | 6 | Live Grain Effect (6 = Off-Small) | Known [S7], [S1] |
| 0xD029 | 1 | Live Color Chrome Effect (1 = Off) | Known [S7], [S1] |
| 0xD02E | 0 | Live D-Range Priority (0 = Off) | Known [S7], [S1] |
| 0xD030 | 1 | Live Color Chrome FX Blue (1 = Off) | Known [S7], [S1] |
| 0xD031 | 0 | Live Monochrome MG | Known [S7], [S1] |
| 0xD032 | 0 | Live Clarity | Known [S7], [S1] |
| 0xD104 | 0 | Live Monochrome WC | Known [S7], [S1] |
| 0xD17B | (unreadable) | Unmapped | Unknown |
| 0xD189 | 1 | Live Smooth Skin (1 = Off) | Known [S7], [S1] |
| 0xD1A5 | 7 | Live Image Size (7 = L 3:2, not slot data) | Known [S7], [S1] |
| 0xD208 | 772 (`04 03`) | Unmapped | Unknown |
| 0xD20B | `""` | Unmapped | Unknown |
| 0xD21C | 1 | Unmapped | Unknown |
| 0xD320 | 0 | Live Highlight Tone (×10) | Known [S7], [S1] |
| 0xD321 | 0 | Live Shadow Tone (×10) | Known [S7], [S1] |
| 0xD34D | 1 | Live Lens Modulation Optimizer (1 = On) | Known [S7], [S1] |

Some legacy libgphoto2 tables give different names to `0xD007` or `0xD104`, but the observed X-T5 idle values (`0xD007` = 100, `0xD01C` = `0x2000`, `0xD023` = 6, `0xD018` = 4) match the live-look roles above [S7], [S1].

---

## 9. Sources and Evidence

### Open-Source References

| ID | Project | Repository | License | Key Contributions |
|---|---|---|---|---|
| [S1] | fujikit | `maam00/fujikit` | MIT | X100VI 1.10 slot protocol, `FUJIFILMX-BACKUP` layout, qualification bar, Grain Off 6/7 |
| [S2] | libfuji (fudge) | `petabyt/libfuji` | MIT | `0xD185` layout, FileType/ImageSize/WideDRange enums, `0xD16E` modes, GetObject(0) backup |
| [S3] | rawji | `pinpox/rawji` | MIT | `0x900C`/`0x900D` RAF upload, 512 KiB chunking, `0xD185` patching, `0xD183` trigger |
| [S4] | helios | `KyleOndy/dotfiles` (`nix/pkgs/helios`) | MIT | X-T5 1076-byte SendObjectInfo restore, checksum and `0x200F` rules |
| [S5] | FilmKit (original) | `eggricesoy/filmkit` | MIT | WebUSB PTP transport, C1 to C7 slot mapping, High ISO NR table, 100 ms slot settle |
| [S6] | libgphoto2 | `gphoto/libgphoto2` | LGPL-2.1 | VID `0x04CB`, PTP property/op catalog, Grain Off 6 read-back |
| [S7] | fujifilm-ptp-recipes | `ILFforever/fujifilm-ptp-recipes` | CC BY 4.0 / MIT | Slot and live-look tables (`0xD0xx`/`0xD3xx`), `0xD1A5` exclusion, gating rules |
| [S8] | omarchy-fujifilm-recipes | `ctl0v0/omarchy-fujifilm-recipes` | MIT | 20 ms write gap, 25-char slot names, `0xD190` = `0xFFFF` DR Auto |
| [S9] | fuji-cli | `po4yka/fuji-cli` | MIT | X-T5 stale-session `0x2006` retry, GetDevicePropDesc `0x2002` stub |
| [S10] | fuji-ptp-android / core | `AlPeFe/fuji-ptp-android` | MIT / Unstated | Name-first write order, empty slot `0xFFFF` read-back |
| [S11] | grawji | `p5k369/grawji` | GPL-3.0 | Physical control lockout over USB |
| [S12] | fuji-ptp-notes | `Junsudo/fuji-ptp-notes` | Unstated | Sticky `0xD18C` edit cursor across sessions |

### Hardware Evidence

| ID | Test Session | Camera and FW | Host / Transport | Scope Tested |
|---|---|---|---|---|
| [E1] | X-T5 Qualification + Restart Test (2026-12) | X-T5, fw 4.32 | Linux (WebUSB / FilmKit Studio) | Full C7 write qualification (`--full` enum sweep covering all 20 film sims and 9 WB modes) and power-cycle restart test. C1 to C7 byte-identical before and after. |
| [E2] | X-T5 Device Info and Props Dump (2026-12) | X-T5, fw 4.32 | Linux (WebUSB / FilmKit Studio) | PID `0x02FC`, EP 1, 20 ops, 61 props, 56 readable vendor props, battery `0xD36B` vs `0xD36A`, no USB shutter count. |
| [E3] | X-T5 Automated Slot and RAW Sweeps (2026-12) | X-T5, fw 4.32 | Linux (WebUSB / FilmKit Studio) | 11 C7 boundary/gating sweeps, 14 format/size/color-space/preview/thumb renders, 4-RAF (DR100/200/400/HDR800+) 44-render MakerNote sweep. |
| [E4] | X-T5 Manual Menu Diffs (2026-12) | X-T5, fw 4.32 | Linux (WebUSB / FilmKit Studio) | 6-round C7 menu diff testing DR Auto, DR-P Auto/Strong, Smooth Skin, WB Auto White Priority, Mono WC/MG, 3500K, half-step tones, LMO, ColorSpace, and `0xD18E`. |
| [E5] | X100VI fujikit Qualification (2026-10) | X100VI, fw 1.10 | macOS (libusb / fujikit) | PID `0x0305`, C1 to C7 read/write/restore, restart test, 70,524-byte `FUJIFILMX-BACKUP` download, Grain Off 1 to 7, `0xD19F` refusal under Acros. |
