/** PTP standard operation codes (ISO 15740) */
export const PTPOp = {
  GetDeviceInfo:      0x1001,
  OpenSession:        0x1002,
  CloseSession:       0x1003,
  GetStorageIDs:      0x1004,
  GetStorageInfo:     0x1005,
  GetNumObjects:      0x1006,
  GetObjectHandles:   0x1007,
  GetObjectInfo:      0x1008,
  GetObject:          0x1009,
  GetThumb:           0x100A,
  DeleteObject:       0x100B,
  SendObjectInfo:     0x100C,
  SendObject:         0x100D,
  GetDevicePropDesc:  0x1014,
  GetDevicePropValue: 0x1015,
  SetDevicePropValue: 0x1016,
} as const

/** Fujifilm vendor-specific operation codes */
export const FujiOp = {
  SendObjectInfo: 0x900C,
  SendObject2:    0x900D,
} as const

/** PTP response codes */
export const PTPResp = {
  OK:                    0x2001,
  GeneralError:          0x2002,
  SessionNotOpen:        0x2003,
  InvalidTransactionID:  0x2004,
  OperationNotSupported: 0x2005,
  ParameterNotSupported: 0x2006,
  IncompleteTransfer:    0x2007,
  InvalidStorageID:      0x2008,
  InvalidObjectHandle:    0x2009,
  DevicePropNotSupported: 0x200A,
  AccessDenied:           0x200F,
  DeviceBusy:             0x2019,
  InvalidDevicePropValue: 0x201C,
  SessionAlreadyOpen:     0x201E,
} as const

/** PTP container types */
export const ContainerType = {
  Command:  0x0001,
  Data:     0x0002,
  Response: 0x0003,
  Event:    0x0004,
} as const

/** Fujifilm device property codes */
export const FujiProp = {
  BatteryLevel:        0x5001,
  RawConvProfile:      0xD185,
  StartRawConversion:  0xD183,
  BatteryInfo1:        0xD36A,
  BatteryInfo2:        0xD36B,
} as const

/** Known Fuji device property names (for display) */
export const FujiPropNames: Record<number, string> = {
  0x5001: 'BatteryLevel',
  0xD36A: 'BatteryInfo1',
  0xD36B: 'BatteryInfo2',
  // Camera live shooting properties (D001-D1xx; see FILMKIT_PROTOCOL.md §8)
  0xD001: 'FilmSimulation',
  0xD002: 'FilmSimulationTune',
  0xD003: 'DRangeMode',
  0xD007: 'DynamicRange',
  0xD008: 'Color',
  0xD00A: 'ColorSpace',
  0xD00B: 'WBShiftR',
  0xD00C: 'WBShiftB',
  0xD00F: 'FocusMode',
  0xD017: 'ColorTemperature',
  0xD019: 'ShadowHighlight',
  0xD100: 'ExposureIndex',
  0xD104: 'MonoWC',
  0xD10A: 'ShutterSpeed',
  0xD10B: 'ImageAspectRatio',
  0xD171: 'RawConversionEdit',
  0xD183: 'StartRawConversion',
  0xD184: 'IOPCodes',
  0xD185: 'RawConvProfile',
  0xD186: 'FirmwareVersion',
  0xD187: 'FirmwareVersion2',

  // Custom preset properties (D18C-D1A4, plus live D1A5)
  //
  // Confirmed mapping via cross-referencing 7 camera presets (X100VI, 2026-03).
  // Encoding differs from d185 profile format:
  //   Effects:  1=Off 2=Weak 3=Strong (not 0/2/3)
  //   Grain:    flat enum 1=Off 2=WeakSmall 3=StrongSmall 4=WeakLarge 5=StrongLarge
  //   DynRange: raw percentage 100/200/400 (not enum 1/2/3)
  //   WB:       uint16 values (read as int16 — mask with 0xFFFF for lookup)
  //   Tone:     ×10 encoding (same as d185)
  //
  // RESOLVED via Wireshark captures (2026-03) and X-T5 fw 4.32 hardware verification:
  //   D191: D-Range Priority — 0=Off, 1=Weak, 2=Strong, 0x8000=Auto (non-zero locks D190/D19D/D19E)
  //   D193: MonoWC (Warm/Cool) — ×10 encoding (-180..+180 incl. 0), only for tunable B&W sims (excludes Sepia)
  //   D194: MonoMG (Magenta/Green) — same encoding and gating as D193
  //   D1A1: HighIsoNR — Fuji-specific encoding (NOT ×10): -4→0x8000, 0→0x2000, +4→0x5000
  //   D1A3: Lens Modulation Optimizer — 1=On, 2=Off
  //   D1A4: Color Space — 1=sRGB, 2=AdobeRGB
  //   D1A5: LiveImageSize — live camera setting, NOT per-slot data
  //
  0xD18C: 'PresetSlot',
  0xD18D: 'PresetName',
  0xD18E: 'P:ImageSize',
  0xD18F: 'P:ImageQuality',
  0xD190: 'P:DynamicRange%',
  0xD191: 'P:DRangePriority',
  0xD192: 'P:FilmSimulation',
  0xD193: 'P:MonoWC×10',
  0xD194: 'P:MonoMG×10',
  0xD195: 'P:GrainEffect',
  0xD196: 'P:ColorChrome',
  0xD197: 'P:ColorChromeFxBlue',
  0xD198: 'P:SmoothSkin',
  0xD199: 'P:WhiteBalance',
  0xD19A: 'P:WBShiftR',
  0xD19B: 'P:WBShiftB',
  0xD19C: 'P:ColorTemp(K)',
  0xD19D: 'P:HighlightTone×10',  // confirmed: matches camera menu order
  0xD19E: 'P:ShadowTone×10',
  0xD19F: 'P:Color×10',
  0xD1A0: 'P:Sharpness×10',
  0xD1A1: 'P:HighIsoNR',
  0xD1A2: 'P:Clarity×10',
  0xD1A3: 'P:LensModOpt',
  0xD1A4: 'P:ColorSpace',
  0xD1A5: 'LiveImageSize',       // NOT slot data — current live image size
}

/** PTP data type names */
export const PTPDataTypeNames: Record<number, string> = {
  0x0001: 'INT8',
  0x0002: 'UINT8',
  0x0003: 'INT16',
  0x0004: 'UINT16',
  0x0005: 'INT32',
  0x0006: 'UINT32',
  0x0007: 'INT64',
  0x0008: 'UINT64',
  0x4002: 'UINT8[]',
  0x4004: 'UINT16[]',
  0x4006: 'UINT32[]',
  0xFFFF: 'String',
}

/** USB identifiers */
export const FUJI_VENDOR_ID = 0x04CB

/** Human-readable response code name */
export function respName(code: number): string {
  for (const [name, val] of Object.entries(PTPResp)) {
    if (val === code) return name
  }
  return `0x${code.toString(16).toUpperCase().padStart(4, '0')}`
}
