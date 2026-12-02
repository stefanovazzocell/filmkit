/**
 * Atomic, serializable CameraBackend abstraction for Fujifilm RAW conversion
 * and preset management.
 *
 * Isolates all camera I/O behind a single transport-agnostic interface so
 * WebUSB (FujiCamera), future WebSocket/bridge backends, or test mocks can
 * implement it interchangeably.
 */

import type { ConversionParams } from '../profile/d185.ts'
import type { ConvertOptions, DeviceInfo, PresetData, RawProp } from './session.ts'
import type { QualifyCameraIO } from './usb-qualify.ts'

export interface ConvertRequest {
  /** Raw RAF file bytes. Required on first load or when switching RAFs. */
  raf?: ArrayBuffer
  /** Stable identifier for this RAF (e.g. name+size); skips re-upload if already loaded. */
  rafId?: string
  /** Optional profile overrides; if omitted, renders the camera's unmodified base profile. */
  params?: ConversionParams
  /** Conversion options (fullResolution, thumbnail, timeoutMs, cancellable). */
  options?: ConvertOptions
}

export interface ConvertResponse {
  /** Converted JPEG/TIFF/HEIF image bytes returned by the camera ISP. */
  image: Uint8Array
  /** The camera's base 0xD185 profile for the loaded RAF. */
  baseProfile?: Uint8Array
}

export interface CameraBackend {
  readonly connected: boolean
  readonly modelName: string
  readonly supportedProperties: ReadonlySet<number>
  readonly baseProfile: Uint8Array | null
  readonly rafLoaded: boolean
  readonly usbDevice?: USBDevice | null

  connect(): Promise<{ ok: true } | { ok: false; error: string }>
  disconnect(skipCloseSession?: boolean): Promise<void>
  emergencyClose(): void
  heartbeat(): Promise<void>
  getDeviceInfo(): Promise<DeviceInfo>
  /** Read battery percentage (0–100), or null if unsupported by the camera. */
  getBatteryLevel(): Promise<number | null>
  /** Queue-safe single device property read. */
  readProperty(propId: number): Promise<RawProp | null>
  scanProperties(): Promise<RawProp[]>
  scanPresets(): Promise<PresetData[]>
  writePreset(slot: number, name: string, settings: RawProp[]): Promise<{ ok: boolean; warnings: string[] }>

  /** Download the camera's native FUJIFILMX-BACKUP binary settings file (ObjectHandle 0). */
  downloadNativeBackup(): Promise<Uint8Array>
  /** Restore a validated native FUJIFILMX-BACKUP binary settings file to the camera. */
  restoreNativeBackup(data: Uint8Array): Promise<void>
  /** Run an exclusive slot I/O workflow inside the serialized command queue. */
  withExclusiveSlotIO<T>(fn: (io: QualifyCameraIO) => Promise<T>): Promise<T>

  /**
   * Single atomic, serializable RAW conversion operation.
   * Uploads `req.raf` if provided and not already loaded (`req.rafId !== loadedRafId`),
   * reads `baseProfile`, patches with `req.params` if provided, triggers `0xD183`,
   * waits for the ISP result, and returns `{ image, baseProfile }`.
   */
  convert(req: ConvertRequest): Promise<ConvertResponse>

  /** Sequentially convert a sequence of requests via convert(). */
  convertBatch(
    requests: Iterable<ConvertRequest> | AsyncIterable<ConvertRequest>,
    signal?: AbortSignal,
  ): AsyncGenerator<ConvertResponse>

  /** Convenience wrapper: upload RAF and render (with optional profile builder). */
  loadRaf(
    data: ArrayBuffer,
    options?: ConvertOptions,
    buildProfile?: (base: Uint8Array) => Uint8Array<ArrayBuffer>,
  ): Promise<Uint8Array>

  /** Convenience wrapper: re-render currently loaded RAF with a profile builder. */
  reconvert(
    buildProfile: (base: Uint8Array) => Uint8Array<ArrayBuffer>,
    options?: ConvertOptions,
  ): Promise<Uint8Array>
}
