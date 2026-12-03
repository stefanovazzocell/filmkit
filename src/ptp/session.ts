/**
 * Fujifilm camera session — high-level PTP operations implementing CameraBackend.
 *
 * Handles WebUSB session lifecycle, serialized command queue (latest-wins for previews),
 * C1–C7 preset scan/write/verify, 0xD36B battery level, and atomic RAW conversion.
 */

import { USBTransport, type LogFn } from './transport.ts'
import { PTPOp, PTPResp, FujiOp, FujiProp, FujiPropNames, respName } from './constants.ts'
import { packU16, packU32, packPTPString, concat, PTPReader, parsePTPStringRaw } from '../util/binary.ts'
import { patchProfile, readIOPCode } from '../profile/d185.ts'
import { isSlotGrainOff } from '../profile/enums.ts'
import type { CameraBackend, ConvertRequest, ConvertResponse } from './backend.ts'
import { buildNativeBackupObjectInfo, parseNativeBackupHeader } from './native-backup.ts'
import type { QualifyCameraIO } from './usb-qualify.ts'

// ==========================================================================
// Types for device inspection
// ==========================================================================

export interface DeviceInfo {
  model: string
  serialNumber: string
  manufacturer: string
  deviceVersion: string
  properties: number[]
  operations: number[]
}

export interface RawProp {
  id: number
  name: string
  bytes: Uint8Array
  /** Decoded: int16 for 2-byte, uint32 for 4-byte, PTP string if starts with valid length byte */
  value: number | string
}

export interface PresetData {
  slot: number
  name: string
  settings: RawProp[]
}

export interface ConvertOptions {
  /** true → 0xD183=1 (full render at profile FileType/Size/Quality); false → 0xD183=0 (preview) */
  fullResolution?: boolean
  /** true → download only GetThumb (0x100A, ~40KB 640×480) with fallback to GetObject */
  thumbnail?: boolean
  /** Timeout waiting for conversion handle in ms (default 30s, 60s for full renders) */
  timeoutMs?: number
  /** true → latest-wins 'render' queue tag (default: !fullResolution); false → non-cancellable 'default' */
  cancellable?: boolean
}

// ==========================================================================
// Command queue — serializes camera I/O, latest-wins for renders
// ==========================================================================

/** Thrown when a queued action is superseded (e.g. a newer render replaces a pending one). */
export class CancelledError extends Error {
  constructor() { super('Cancelled') }
}

type QueueTag = 'render' | 'load' | 'default'

interface QueueItem {
  tag: QueueTag
  fn: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
}

/** Smart-decode raw property bytes: PTP string, int16, int32, or hex */
function decodePropValue(data: Uint8Array): number | string {
  // Valid PTP string: 1-byte char count (including NUL) + numChars × 2 UTF-16LE bytes (always odd length, NUL-terminated).
  // Checking exact odd length + NUL terminator avoids misfiring on 2-byte/4-byte numeric properties (e.g. int32 value 2).
  if (data.length >= 3 && (data.length & 1) === 1) {
    const numChars = data[0]
    const expectedLen = 1 + numChars * 2
    if (numChars >= 1 && expectedLen === data.length && data[data.length - 2] === 0 && data[data.length - 1] === 0) {
      return parsePTPStringRaw(data)
    }
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)

  // 2 bytes → int16 LE (most common for Fuji properties)
  if (data.length === 2) return view.getInt16(0, true)

  // 4 bytes → int32 LE
  if (data.length === 4) return view.getInt32(0, true)

  // 1 byte
  if (data.length === 1) return data[0]

  // Fallback: hex dump
  return '0x' + Array.from(data.slice(0, 16)).map(b => b.toString(16).padStart(2, '0')).join('')
}

export class FujiCamera implements CameraBackend {
  private transport: USBTransport
  private log: LogFn
  private sessionOpen = false
  private loadedRafId: string | null = null

  /** Camera model name from PTP DeviceInfo (e.g. "X100VI") */
  modelName = ''
  /** Supported device property IDs from PTP DeviceInfo */
  supportedProperties: Set<number> = new Set()
  /** Base profile from the camera (cached after first RAF upload) */
  baseProfile: Uint8Array | null = null
  /** Whether a RAF is currently loaded in camera memory */
  rafLoaded = false

  // Command queue — serializes all camera I/O
  private queue: QueueItem[] = []
  private draining = false

  constructor(log: LogFn = console.log) {
    this.log = log
    this.transport = new USBTransport(log)
  }

  /**
   * Enqueue a camera action. Only one action runs at a time.
   * Tag 'render' enables latest-wins: pending renders are cancelled when a new one arrives.
   */
  private enqueue<T>(tag: QueueTag, fn: () => Promise<T>): Promise<T> {
    if (tag === 'render' || tag === 'load') {
      // Latest-wins: cancel pending renders (and pending loads when a new load arrives)
      for (let i = this.queue.length - 1; i >= 0; i--) {
        const queuedTag = this.queue[i].tag
        if (queuedTag === 'render' || (tag === 'load' && queuedTag === 'load')) {
          this.queue[i].reject(new CancelledError())
          this.queue.splice(i, 1)
        }
      }
    }

    return new Promise<T>((resolve, reject) => {
      this.queue.push({ tag, fn, resolve: resolve as (v: unknown) => void, reject })
      if (!this.draining) this.drain()
    })
  }

  private async drain(): Promise<void> {
    this.draining = true
    while (this.queue.length > 0) {
      const item = this.queue.shift()!
      try {
        const result = await item.fn()
        item.resolve(result)
      } catch (err) {
        item.reject(err)
      }
    }
    this.draining = false
  }

  /** Cancel all pending queue items (used on disconnect). */
  private clearQueue(): void {
    for (const item of this.queue) {
      item.reject(new CancelledError())
    }
    this.queue = []
  }

  get connected(): boolean {
    return this.transport.device !== null
  }

  get usbDevice(): USBDevice | null {
    return this.transport.device
  }

  get deviceName(): string {
    return this.transport.device?.productName ?? 'Unknown camera'
  }

  /** Connect to camera (opens USB device + PTP session) */
  async connect(): Promise<{ ok: true } | { ok: false, error: string }> {
    const result = await this.transport.connect()
    if (!result.ok) return result

    if (!await this.openSession()) {
      await this.transport.disconnect()
      return { ok: false, error: 'other' }
    }

    // Fetch model name + supported properties from PTP DeviceInfo
    try {
      const info = await this.getDeviceInfo()
      this.modelName = info.model
      this.supportedProperties = new Set(info.properties)
    } catch {
      // Non-fatal — fall back to USB product name
      this.modelName = this.transport.device?.productName ?? 'Unknown camera'
    }
    return { ok: true }
  }

  /** Best-effort session close for page unload — fire and forget, no await. */
  emergencyClose(): void {
    if (this.sessionOpen) {
      this.transport.fireCloseSession()
    }
  }

  /** Disconnect (close session + release USB). Pass skipCloseSession=true on physical unplug. */
  async disconnect(skipCloseSession = false): Promise<void> {
    this.clearQueue()
    this.rafLoaded = false
    this.baseProfile = null
    this.loadedRafId = null
    if (this.sessionOpen) {
      if (skipCloseSession) {
        this.sessionOpen = false
      } else {
        await this.closeSession()
      }
    }
    await this.transport.disconnect()
  }

  private async openSession(): Promise<boolean> {
    this.log('Opening PTP session...')

    const sessionId = 1
    const { code } = await this.transport.sendCommand(PTPOp.OpenSession, [sessionId])

    if (code === PTPResp.OK) {
      this.sessionOpen = true
      this.log('Session opened')
      return true
    }

    if (code === PTPResp.SessionAlreadyOpen) {
      // Stale session from a previous page load. CloseSession clears the
      // camera's PTP state, but the transport is left confused (transaction
      // IDs out of sync). Reset the USB connection after closing so the
      // retry starts with a clean transport — same as a manual reconnect.
      this.log('Stale session detected, closing and resetting...')
      try {
        await this.transport.sendCommand(PTPOp.CloseSession)
      } catch {
        // Ignore — best-effort
      }
      await this.transport.resetConnection()
      const retry = await this.transport.sendCommand(PTPOp.OpenSession, [sessionId])
      if (retry.code === PTPResp.OK) {
        this.sessionOpen = true
        this.log('Session opened')
        return true
      }
      this.log(`OpenSession failed after reset: ${respName(retry.code)}`)
      return false
    }

    this.log(`OpenSession failed: ${respName(code)}`)
    return false
  }

  private async closeSession(): Promise<void> {
    this.log('Closing session...')
    try {
      const { code } = await this.transport.sendCommand(PTPOp.CloseSession)
      if (code === PTPResp.OK) {
        this.log('Session closed')
      }
    } catch {
      // Ignore errors on close
    }
    this.sessionOpen = false
  }

  // ==========================================================================
  // Device inspection — enumerate & read camera properties
  // ==========================================================================

  /** Internal non-enqueued DeviceInfo fetch (called by getDeviceInfo and scanProperties). */
  private async fetchDeviceInfo(): Promise<DeviceInfo> {
    const { code, data } = await this.transport.sendCommand(PTPOp.GetDeviceInfo)
    if (code !== PTPResp.OK) {
      throw new Error(`GetDeviceInfo failed: ${respName(code)}`)
    }

    const r = new PTPReader(data)
    r.u16()       // StandardVersion
    r.u32()       // VendorExtensionID
    r.u16()       // VendorExtensionVersion
    r.str()       // VendorExtensionDesc
    r.u16()       // FunctionalMode

    const operations = r.u16array()
    r.u16array()  // EventsSupported
    const properties = r.u16array()
    r.u16array()  // CaptureFormats
    r.u16array()  // ImageFormats

    const manufacturer = r.str()
    const model = r.str()
    const deviceVersion = r.str()
    const serialNumber = r.str()

    this.log(`${model} (${deviceVersion}), ${properties.length} properties supported`)
    return { model, serialNumber, manufacturer, deviceVersion, properties, operations }
  }

  /** Read PTP DeviceInfo to discover supported operations and properties */
  async getDeviceInfo(): Promise<DeviceInfo> {
    return this.enqueue('default', () => this.fetchDeviceInfo())
  }

  /** Read a single property value (GetDevicePropValue), smart-decoded */
  async readProp(propId: number): Promise<RawProp | null> {
    try {
      const { code, data } = await this.transport.sendCommand(
        PTPOp.GetDevicePropValue, [propId],
      )
      if (code !== PTPResp.OK || data.length === 0) return null

      const name = FujiPropNames[propId] ?? `0x${propId.toString(16).toUpperCase()}`
      return { id: propId, name, bytes: data, value: decodePropValue(data) }
    } catch {
      return null
    }
  }

  /** Internal helper for SetDevicePropValue. */
  private async writeProp(propId: number, data: Uint8Array<ArrayBuffer>): Promise<boolean> {
    const { code } = await this.transport.sendDataCommand(
      PTPOp.SetDevicePropValue, [propId], data,
    )
    return code === PTPResp.OK
  }

  /** Write a uint16 value to a device property */
  async writePropU16(propId: number, value: number): Promise<boolean> {
    return this.writeProp(propId, packU16(value) as Uint8Array<ArrayBuffer>)
  }

  /** Write raw bytes to a device property */
  async writePropRaw(propId: number, bytes: Uint8Array): Promise<boolean> {
    return this.writeProp(propId, new Uint8Array(bytes) as Uint8Array<ArrayBuffer>)
  }

  /** Write a PTP string to a device property */
  async writePropString(propId: number, value: string): Promise<boolean> {
    return this.writeProp(propId, packPTPString(value) as Uint8Array<ArrayBuffer>)
  }

  /** Delay helper (extracted as a method for unit-test timing verification). */
  private sleep(ms: number): Promise<void> {
    return new Promise(r => setTimeout(r, ms))
  }

  /**
   * Write a complete preset to a camera slot with verification.
   * Returns { ok, warnings }. Write failures on individual properties are
   * non-fatal warnings (some properties such as D193/D194, D19C, D19F, or
   * D190/D19D/D19E are conditionally gated by film sim, WB mode, or D-Range Priority).
   * Only slot selection or name write failure is fatal.
   */
  async writePreset(
    slot: number,
    name: string,
    settings: RawProp[],
  ): Promise<{ ok: boolean; warnings: string[] }> {
    return this.enqueue('default', async () => {
      const warnings: string[] = []

      // 1. Select slot — fatal if fails or read-back disagrees (prevents writing wrong slot)
      if (!await this.writePropU16(0xD18C, slot)) {
        return { ok: false, warnings: ['Failed to select slot'] }
      }
      await this.sleep(100)
      const verifySlot = await this.readProp(0xD18C)
      if (verifySlot && typeof verifySlot.value === 'number' && verifySlot.value !== slot) {
        return { ok: false, warnings: [`Slot select verify failed: requested C${slot}, camera at C${verifySlot.value}`] }
      }

      // 2. Write and immediately verify name before mutating slot settings
      if (!await this.writePropString(0xD18D, name)) {
        return { ok: false, warnings: ['Failed to write preset name'] }
      }
      const verifyName = await this.readProp(0xD18D)
      if (verifyName && typeof verifyName.value === 'string' && verifyName.value !== name) {
        if (verifyName.value.length > 0 && name.startsWith(verifyName.value)) {
          warnings.push(`Name truncated by camera to "${verifyName.value}"`)
        } else {
          return { ok: false, warnings: [`Name verify failed: wrote "${name}" read "${verifyName.value}"`] }
        }
      }

      // 3. Write all settings with a 20 ms inter-write gap (FILMKIT_PROTOCOL §4.3)
      // Conditional properties (D193/D194, D19C, D19F) are already excluded
      // by translateUIToPresetProps() when they shouldn't be written.
      const written = new Set<number>()
      for (const s of settings) {
        await this.sleep(20)
        const ok = await this.writePropRaw(s.id, s.bytes)
        if (ok) {
          written.add(s.id)
        } else {
          const propName = FujiPropNames[s.id] ?? '0x' + s.id.toString(16)
          const hex = Array.from(s.bytes).map(b => b.toString(16).padStart(2, '0')).join(' ')
          warnings.push(`${propName}: write rejected [${hex}]`)
        }
      }

      // 4. Verify only successfully written properties
      for (const s of settings) {
        if (!written.has(s.id)) continue
        const rb = await this.readProp(s.id)
        if (!rb) continue
        if (s.bytes.length === rb.bytes.length) {
          let match = true
          for (let i = 0; i < s.bytes.length; i++) {
            if (s.bytes[i] !== rb.bytes[i]) { match = false; break }
          }
          if (!match) {
            // Grain Off quirk (FILMKIT_PROTOCOL §4.1/§4.3): writing 1 (Off) reads back as 6 (Off-Small) or 7 (Off-Large)
            const wroteVal = s.bytes.length === 2 ? new DataView(s.bytes.buffer, s.bytes.byteOffset, 2).getUint16(0, true) : -1
            const readVal = rb.bytes.length === 2 ? new DataView(rb.bytes.buffer, rb.bytes.byteOffset, 2).getUint16(0, true) : -1
            const isGrainOffQuirk = s.id === 0xD195 && wroteVal === 1 && isSlotGrainOff(readVal)
            if (!isGrainOffQuirk) {
              const propName = FujiPropNames[s.id] ?? '0x' + s.id.toString(16)
              return { ok: false, warnings: [`${propName}: verify mismatch after successful write`] }
            }
          }
        } else {
          const propName = FujiPropNames[s.id] ?? '0x' + s.id.toString(16)
          warnings.push(`${propName}: verify length mismatch (wrote ${s.bytes.length}B, read ${rb.bytes.length}B)`)
        }
      }

      this.log(`Slot ${slot}: wrote ${written.size}/${settings.length} properties`)
      return { ok: true, warnings }
    })
  }

  /** Lightweight read to check if camera is still connected. Enqueued to avoid USB conflicts. */
  async heartbeat(): Promise<void> {
    return this.enqueue('default', async () => {
      const prop = await this.readProp(0xD212)
      if (!prop) throw new Error('heartbeat failed')
    })
  }

  /** Scan all Fuji vendor properties (uses GetDevicePropValue) */
  async scanProperties(): Promise<RawProp[]> {
    return this.enqueue('default', async () => {
      const info = await this.fetchDeviceInfo()
      const fujiProps = info.properties.filter(p => p >= 0xD000)
      this.log(`Scanning ${fujiProps.length} Fuji properties...`)

      const results: RawProp[] = []
      for (const propId of fujiProps) {
        if (propId === FujiProp.RawConvProfile) continue
        const prop = await this.readProp(propId)
        if (prop) results.push(prop)
      }

      this.log(`Read ${results.length} properties`)
      return results
    })
  }

  /**
   * Scan all 7 custom presets (C1-C7).
   *
   * D18C selects the preset slot, D18D holds its name, and D18E-D1A4 hold its
   * 23 slot properties (excluding live D1A5). We cycle D18C through 1-7, reading
   * the settings for each slot.
   */
  async scanPresets(): Promise<PresetData[]> {
    return this.enqueue('default', async () => {
      // Check if camera supports preset properties (X-Processor 4 may not)
      if (this.supportedProperties.size > 0 && !this.supportedProperties.has(0xD18C)) {
        this.log('Camera does not advertise preset properties (D18C) — skipping preset scan')
        return []
      }

      // Save current slot so we can restore it
      const origSlot = await this.readProp(0xD18C)
      const origSlotVal = origSlot && typeof origSlot.value === 'number' ? origSlot.value : 1

      const presets: PresetData[] = []

      for (let slot = 1; slot <= 7; slot++) {
        const ok = await this.writePropU16(0xD18C, slot)
        if (!ok) {
          this.log(`Failed to select slot ${slot}`)
          if (slot === 1) {
            this.log('Slot selection not supported — aborting preset scan')
            break
          }
          continue
        }

        await new Promise(r => setTimeout(r, 100))

        const nameProp = await this.readProp(0xD18D)
        const name = nameProp && typeof nameProp.value === 'string' ? nameProp.value : `(slot ${slot})`

        const settings: RawProp[] = []
        // D18E..D1A4 are slot properties; D1A5 is live image size (not slot data)
        for (let pid = 0xD18E; pid <= 0xD1A4; pid++) {
          const prop = await this.readProp(pid)
          if (prop) settings.push(prop)
        }

        presets.push({ slot, name, settings })
        this.log(`C${slot}: "${name}" (${settings.length} settings)`)
      }

      await this.writePropU16(0xD18C, origSlotVal)
      return presets
    })
  }

  /**
   * Download the camera's native FUJIFILMX-BACKUP binary settings file (ObjectHandle 0, format 0x5000).
   */
  async downloadNativeBackup(): Promise<Uint8Array> {
    return this.enqueue('default', async () => {
      this.log('Downloading native camera settings backup...')
      const info = await this.transport.sendCommand(PTPOp.GetObjectInfo, [0])
      if (info.code !== PTPResp.OK) {
        throw new Error(`GetObjectInfo(0) failed: ${respName(info.code)}`)
      }
      const obj = await this.transport.sendCommand(PTPOp.GetObject, [0], 60_000)
      if (obj.code !== PTPResp.OK) {
        throw new Error(`GetObject(0) failed: ${respName(obj.code)}`)
      }
      const parsed = parseNativeBackupHeader(obj.data)
      if (!parsed.ok) {
        throw new Error(`Camera returned invalid native backup: ${parsed.error}`)
      }
      this.log(`Downloaded native backup (${parsed.model}, ${(parsed.size / 1024).toFixed(1)} KB)`)
      return obj.data
    })
  }

  /**
   * Restore a validated FUJIFILMX-BACKUP binary settings file to the camera.
   * Refuses cross-model files and uses the required 1076-byte ObjectInfo (format 0x5000).
   */
  async restoreNativeBackup(data: Uint8Array): Promise<void> {
    return this.enqueue('default', async () => {
      const parsed = parseNativeBackupHeader(data)
      if (!parsed.ok) throw new Error(parsed.error)
      if (this.modelName && parsed.model.toLowerCase() !== this.modelName.trim().toLowerCase()) {
        throw new Error(`Model mismatch: backup is for "${parsed.model}", but connected camera is "${this.modelName}".`)
      }

      this.log(`Restoring native camera backup (${parsed.model}, ${(parsed.size / 1024).toFixed(1)} KB)...`)
      const oi = buildNativeBackupObjectInfo(data.length)
      const r1 = await this.transport.sendDataCommand(PTPOp.SendObjectInfo, [0, 0], oi)
      if (r1.code !== PTPResp.OK) {
        throw new Error(`SendObjectInfo refused: ${respName(r1.code)}`)
      }
      const r2 = await this.transport.sendDataCommand(PTPOp.SendObject, [], data as Uint8Array<ArrayBuffer>, 60_000)
      if (r2.code !== PTPResp.OK) {
        const hint = r2.code === PTPResp.AccessDenied
          ? ' (0x200F: bad checksum or unclean session — power-cycle the camera and restore as the first action)'
          : ''
        throw new Error(`SendObject refused: ${respName(r2.code)}${hint}`)
      }
      this.log(`Restored native backup (${parsed.size} bytes) — power-cycle the camera so all settings take effect`)
    })
  }

  /** Run an exclusive slot I/O workflow (e.g. USB qualification) inside the serialized command queue. */
  async withExclusiveSlotIO<T>(fn: (io: QualifyCameraIO) => Promise<T>): Promise<T> {
    return this.enqueue('default', () => fn({
      getDeviceInfo: () => this.fetchDeviceInfo(),
      readProp: async (propId: number) => {
        const { code, data } = await this.transport.sendCommand(PTPOp.GetDevicePropValue, [propId])
        if (code !== PTPResp.OK || data.length === 0) return null
        return data
      },
      writeProp: async (propId: number, bytes: Uint8Array) => {
        const { code } = await this.transport.sendDataCommand(
          PTPOp.SetDevicePropValue,
          [propId],
          new Uint8Array(bytes) as Uint8Array<ArrayBuffer>,
        )
        return code === PTPResp.OK
      },
    }))
  }

  // ==========================================================================
  // Phase 2: RAF Upload + Profile Read
  // ==========================================================================

  /**
   * Upload a RAF file to the camera.
   *
   * Two-step process using Fuji vendor commands:
   * 1. SendObjectInfo (0x900C) — tells camera about the incoming file
   * 2. SendObject2 (0x900D) — sends the actual RAF data
   *
   * The ObjectInfo structure must match what the camera expects exactly —
   * wrong ObjectFormat (e.g., 0x5000 instead of 0xF802) causes silent failure.
   */
  async sendRaf(data: ArrayBuffer): Promise<void> {
    const sizeMB = (data.byteLength / 1024 / 1024).toFixed(1)
    this.log(`Sending RAF file (${sizeMB} MB)...`)

    // Build PTP ObjectInfo structure
    const objectInfo = concat(
      packU32(0),              // StorageID
      packU16(0xF802),         // ObjectFormat — MUST be 0xF802 for RAF
      packU16(0),              // ProtectionStatus
      packU32(data.byteLength),// CompressedSize
      packU16(0),              // ThumbFormat
      packU32(0),              // ThumbCompressedSize
      packU32(0),              // ThumbPixWidth
      packU32(0),              // ThumbPixHeight
      packU32(0),              // ImagePixWidth
      packU32(0),              // ImagePixHeight
      packU32(0),              // ImageBitDepth
      packU32(0),              // ParentObject
      packU16(0),              // AssociationType
      packU32(0),              // AssociationDesc
      packU32(0),              // SequenceNumber
      packPTPString('FUP_FILE.dat'), // Filename
      new Uint8Array([0]),     // CaptureDate (empty)
      new Uint8Array([0]),     // ModificationDate (empty)
      new Uint8Array([0]),     // Keywords (empty)
    )

    // Step 1: Send ObjectInfo
    this.log('Sending object info...')
    const infoResult = await this.transport.sendDataCommand(
      FujiOp.SendObjectInfo,
      [0, 0, 0], // storage_id, handle, 0
      objectInfo,
    )
    if (infoResult.code !== PTPResp.OK) {
      throw new Error(`SendObjectInfo failed: ${respName(infoResult.code)}`)
    }

    // Step 2: Send RAF data
    this.log('Uploading RAF data...')
    const sendResult = await this.transport.sendDataCommand(
      FujiOp.SendObject2,
      [],
      new Uint8Array(data),
      60_000, // 60s timeout for large files
    )
    if (sendResult.code !== PTPResp.OK) {
      throw new Error(`SendObject failed: ${respName(sendResult.code)}`)
    }

    this.log('RAF file uploaded')
  }

  /**
   * Read the current RAW conversion profile from the camera (property 0xD185).
   *
   * This returns the camera's d185 binary profile — a 605-byte or 632-byte
   * structure containing all current conversion parameters.
   * The camera needs a RAF loaded first for this to return valid data.
   */
  async getProfile(): Promise<Uint8Array> {
    this.log('Reading profile from camera...')

    const { code, data } = await this.transport.sendCommand(
      PTPOp.GetDevicePropValue,
      [FujiProp.RawConvProfile],
    )

    if (code !== PTPResp.OK) {
      throw new Error(`GetDevicePropValue(0xD185) failed: ${respName(code)}`)
    }

    if (data.length === 0) {
      throw new Error('Profile data is empty — is a RAF file loaded?')
    }

    const nProps = data.length >= 2
      ? new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(0, true)
      : 0
    const iopCode = readIOPCode(data) ?? 'unknown'
    this.log(`Profile received: ${data.length} bytes (n_props=${nProps}, IOPCode=${iopCode})`)
    return data
  }

  // ==========================================================================
  // Phase 3: Profile Write + Conversion
  // ==========================================================================

  /** Send a modified profile to the camera (property 0xD185) */
  async setProfile(profile: Uint8Array<ArrayBuffer>): Promise<void> {
    this.log(`Sending modified profile (${profile.length} bytes)...`)

    const { code } = await this.transport.sendDataCommand(
      PTPOp.SetDevicePropValue,
      [FujiProp.RawConvProfile],
      profile,
    )

    if (code !== PTPResp.OK) {
      throw new Error(`SetDevicePropValue(0xD185) failed: ${respName(code)}`)
    }

    this.log('Profile sent')
  }

  /**
   * Trigger RAW conversion (property 0xD183).
   *   0 = fast preview (reduced resolution)
   *   1 = full-resolution render honoring profile FileType / ImageSize / ImageQuality
   */
  async triggerConversion(fullResolution = false): Promise<void> {
    this.log(`Triggering conversion (${fullResolution ? 'full' : 'preview'})...`)

    const data = packU16(fullResolution ? 1 : 0) as Uint8Array<ArrayBuffer>
    const { code } = await this.transport.sendDataCommand(
      PTPOp.SetDevicePropValue,
      [FujiProp.StartRawConversion],
      data,
    )

    if (code !== PTPResp.OK) {
      throw new Error(`StartRawConversion failed: ${respName(code)}`)
    }

    this.log('Conversion started')
  }

  /**
   * Poll for the converted image and download it.
   *
   * After triggering conversion, the camera processes the RAF and creates
   * a temporary object. We poll GetObjectHandles until it appears,
   * download it (via GetThumb if thumbnail=true, else GetObject), then delete it.
   */
  async waitForResult(timeoutMs = 30_000, thumbnail = false): Promise<Uint8Array> {
    this.log('Waiting for result...')
    const start = Date.now()

    while (Date.now() - start < timeoutMs) {
      const { code, data } = await this.transport.sendCommand(
        PTPOp.GetObjectHandles,
        [0xFFFFFFFF, 0x0000, 0x00000000],
      )

      if (code !== PTPResp.OK) {
        throw new Error(`GetObjectHandles failed: ${respName(code)}`)
      }

      // Parse handle array: uint32 count, then uint32[] handles
      if (data.length >= 8) {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
        const numHandles = view.getUint32(0, true)

        if (numHandles > 0) {
          const handle = view.getUint32(4, true)
          this.log(`Conversion complete (handle=0x${handle.toString(16).padStart(8, '0')})`)

          try {
            let image: Uint8Array | null = null
            if (thumbnail) {
              this.log('Downloading thumbnail...')
              const thumbResult = await this.transport.sendCommand(
                PTPOp.GetThumb,
                [handle],
                15_000,
              )
              if (thumbResult.code === PTPResp.OK && thumbResult.data.length > 0) {
                image = thumbResult.data
              } else {
                this.log(`GetThumb unavailable (${respName(thumbResult.code)}), falling back to full download`)
              }
            }

            if (!image) {
              this.log('Downloading image...')
              const getResult = await this.transport.sendCommand(
                PTPOp.GetObject,
                [handle],
                120_000, // Large 16-bit TIFFs (~240 MB) need extra transfer time
              )

              if (getResult.code !== PTPResp.OK) {
                throw new Error(`GetObject failed: ${respName(getResult.code)}`)
              }
              image = getResult.data
            }

            const sizeLabel = image.length >= 1024 * 1024
              ? `${(image.length / 1024 / 1024).toFixed(1)} MB`
              : `${Math.round(image.length / 1024)} KB`
            this.log(`Downloaded ${sizeLabel}`)

            return image
          } finally {
            // Always clean up temp object even if download fails or times out
            try {
              await this.transport.sendCommand(PTPOp.DeleteObject, [handle])
            } catch {
              // Non-fatal
            }
          }
        }
      }

      // Poll every 100ms for snappy preview turnaround
      await new Promise(r => setTimeout(r, 100))
    }

    throw new Error(`Conversion timeout after ${timeoutMs / 1000}s`)
  }

  /** Delete any leftover temp objects from a previously timed-out conversion. */
  private async deleteStaleHandles(): Promise<void> {
    try {
      const { code, data } = await this.transport.sendCommand(
        PTPOp.GetObjectHandles,
        [0xFFFFFFFF, 0x0000, 0x00000000],
      )
      if (code !== PTPResp.OK || data.length < 4) return
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      const count = Math.min(view.getUint32(0, true), Math.floor((data.length - 4) / 4))
      for (let i = 0; i < count; i++) {
        const handle = view.getUint32(4 + i * 4, true)
        this.log(`Cleaning stale object handle 0x${handle.toString(16).padStart(8, '0')}`)
        try {
          await this.transport.sendCommand(PTPOp.DeleteObject, [handle])
        } catch {
          // Non-fatal
        }
      }
    } catch {
      // Non-fatal
    }
  }

  /** Shared conversion tail: clean stale handles, set profile, trigger, wait for result. */
  private async runConversion(
    profile: Uint8Array<ArrayBuffer>,
    options?: ConvertOptions,
  ): Promise<Uint8Array> {
    const full = options?.fullResolution ?? false
    const thumb = options?.thumbnail ?? false
    const timeoutMs = options?.timeoutMs ?? (full ? 60_000 : 30_000)

    await this.deleteStaleHandles()
    await this.setProfile(profile)
    await this.triggerConversion(full)
    return this.waitForResult(timeoutMs, thumb)
  }

  /** Queue-safe single device property read for external callers. */
  async readProperty(propId: number): Promise<RawProp | null> {
    return this.enqueue('default', () => this.readProp(propId))
  }

  /**
   * Read camera battery percentage (0–100), serialized through the command queue.
   * Prefers Fujifilm 0xD36B (BatteryInfo2, comma-separated string like "75,0,0")
   * over standard PTP 0x5001 (BatteryLevel). Does NOT use raw 0xD36A (BatteryInfo1),
   * which encodes Fuji's internal bar/state enum (e.g. 11 for ~75%) rather than percent.
   */
  async getBatteryLevel(): Promise<number | null> {
    return this.enqueue('default', async () => {
      const candidates = [FujiProp.BatteryInfo2, FujiProp.BatteryLevel]
      for (const propId of candidates) {
        if (this.supportedProperties.size > 0 && !this.supportedProperties.has(propId)) continue
        try {
          const prop = await this.readProp(propId)
          if (!prop) continue
          let pct: number | null = null
          if (typeof prop.value === 'string' && !/^\s*0x/i.test(prop.value)) {
            const m = prop.value.match(/^\s*(\d+)/)
            if (m) pct = parseInt(m[1], 10)
          } else if (typeof prop.value === 'number' && Number.isFinite(prop.value)) {
            pct = prop.value
          }
          if (pct !== null && pct >= 0 && pct <= 100) {
            return Math.round(pct)
          }
        } catch {
          // Try next candidate
        }
      }
      return null
    })
  }

  /**
   * Single atomic, serializable RAW conversion operation.
   * Uploads `req.raf` if provided and not already loaded (`req.rafId !== loadedRafId`),
   * reads `baseProfile`, patches with `req.params` (or standardizes to 629B), triggers `0xD183`,
   * waits for the ISP result, and returns `{ image, baseProfile }`.
   */
  async convert(req: ConvertRequest): Promise<ConvertResponse> {
    const full = req.options?.fullResolution ?? false
    const mayUpload = req.raf !== undefined && (
      !this.rafLoaded || !this.baseProfile || !req.rafId || req.rafId !== this.loadedRafId
    )
    const tag: QueueTag = mayUpload
      ? (req.options?.cancellable ? 'load' : 'default')
      : ((req.options?.cancellable ?? !full) ? 'render' : 'default')

    return this.enqueue(tag, async () => {
      // Re-evaluate inside the serialized queue so concurrent convert() calls never double-upload
      const needsUpload = req.raf !== undefined && (
        !this.rafLoaded || !this.baseProfile || !req.rafId || req.rafId !== this.loadedRafId
      )
      if (needsUpload) {
        this.rafLoaded = false
        this.baseProfile = null
        this.loadedRafId = null
        await this.sendRaf(req.raf!)
        this.baseProfile = await this.getProfile()
        this.rafLoaded = true
        this.loadedRafId = req.rafId ?? null
      } else if (!this.rafLoaded || !this.baseProfile) {
        throw new Error('No RAF loaded — provide req.raf')
      }

      const profile = patchProfile(this.baseProfile, req.params ?? {})
      const image = await this.runConversion(profile, req.options)
      return { image, baseProfile: this.baseProfile }
    })
  }

  /** Sequentially convert a sequence of requests via convert(). */
  async *convertBatch(
    requests: Iterable<ConvertRequest> | AsyncIterable<ConvertRequest>,
    signal?: AbortSignal,
  ): AsyncGenerator<ConvertResponse> {
    for await (const req of requests) {
      if (signal?.aborted) break
      yield await this.convert(req)
    }
  }

  /**
   * Upload a RAF and cache the base profile. Call this once per file.
   * After this, use reconvert() for fast re-renders with different settings.
   */
  async loadRaf(
    data: ArrayBuffer,
    options?: ConvertOptions,
    buildProfile?: (base: Uint8Array) => Uint8Array<ArrayBuffer>,
  ): Promise<Uint8Array> {
    const tag: QueueTag = options?.cancellable ? 'load' : 'default'
    return this.enqueue(tag, async () => {
      this.rafLoaded = false
      this.baseProfile = null
      this.loadedRafId = null
      await this.sendRaf(data)
      this.baseProfile = await this.getProfile()
      this.rafLoaded = true

      const profile = buildProfile
        ? buildProfile(this.baseProfile)
        : (this.baseProfile as Uint8Array<ArrayBuffer>)
      return this.runConversion(profile, options)
    })
  }

  /**
   * Re-convert the already-loaded RAF with new settings.
   * Preview renders use the 'render' tag (latest-wins); explicit full renders
   * pass cancellable: false so a queued preview cannot cancel them.
   */
  async reconvert(
    buildProfile: (base: Uint8Array) => Uint8Array<ArrayBuffer>,
    options?: ConvertOptions,
  ): Promise<Uint8Array> {
    const full = options?.fullResolution ?? false
    const cancellable = options?.cancellable ?? !full
    const tag: QueueTag = cancellable ? 'render' : 'default'

    return this.enqueue(tag, async () => {
      if (!this.rafLoaded || !this.baseProfile) {
        throw new Error('No RAF loaded — call loadRaf() first')
      }

      const modified = buildProfile(this.baseProfile)
      return this.runConversion(modified, options)
    })
  }
}
