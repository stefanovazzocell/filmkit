/**
 * WebUSB transport layer for PTP communication.
 *
 * This has no direct equivalent in rawji (which uses pyusb). The key differences:
 * - requestDevice() requires a user gesture (click handler)
 * - No kernel driver detach — must use udev rules on Linux
 * - No timeout param on transfers — we wrap with Promise.race
 * - Endpoint discovery uses the WebUSB interface model, not iteration
 */

import { FUJI_VENDOR_ID, PTPOp } from './constants.ts'
import { packContainer, unpackContainer, containerLength, type PTPContainerData } from './container.ts'
import { ContainerType } from './constants.ts'

export type LogFn = (msg: string) => void

const CHUNK_SIZE = 512 * 1024 // 512KB — matches rawji's chunking
const DEFAULT_TIMEOUT = 5000
const MAX_RESPONSE_SIZE = 768 * 1024 * 1024 // 768MB — accommodates GFX100 16-bit TIFFs

export class USBTransport {
  device: USBDevice | null = null
  private epOut = 0
  private epOutPacketSize = 512
  private epIn = 0
  private log: LogFn

  constructor(log: LogFn = console.log) {
    this.log = log
  }

  /** Check if WebUSB is available in this browser */
  static isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'usb' in navigator
  }

  /**
   * Request and open a Fujifilm camera.
   * MUST be called from a user gesture (click handler).
   */
  /** Connection error types for caller-side UI handling */
  static readonly ConnectError = {
    Cancelled: 'cancelled',
    Security: 'security',
    InterfaceBusy: 'interface-busy',
    Other: 'other',
  } as const

  async connect(): Promise<{ ok: true } | { ok: false, error: string, detail: string }> {
    if (!USBTransport.isSupported()) {
      this.log('WebUSB not supported in this browser (need Chromium-based)')
      return { ok: false, error: 'other', detail: 'WebUSB not supported' }
    }

    try {
      // Request device — browser shows picker dialog
      this.device = await navigator.usb.requestDevice({
        filters: [{ vendorId: FUJI_VENDOR_ID }],
      })

      this.log(`Found: ${this.device.productName ?? 'Fujifilm camera'} (PID=0x${this.device.productId.toString(16).padStart(4, '0')})`)

      // Open and claim
      await this.device.open()
      await this.device.selectConfiguration(1)
      await this.device.claimInterface(0)
      this.log('USB interface claimed')

      // Discover endpoints
      this.findEndpoints()
      this.log(`Endpoints: OUT=${this.epOut}, IN=${this.epIn}`)

      return { ok: true }
    } catch (err) {
      if (this.device) {
        try { await this.device.close() } catch { /* ignore */ }
        this.device = null
      }
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        this.log('No camera selected')
        return { ok: false, error: 'cancelled', detail: 'No camera selected' }
      } else if (err instanceof DOMException && err.name === 'SecurityError') {
        this.log('WebUSB blocked — needs HTTPS or localhost')
        return { ok: false, error: 'security', detail: 'WebUSB blocked — needs HTTPS or localhost' }
      } else if (err instanceof DOMException && err.name === 'NetworkError') {
        this.log('Failed to claim USB interface — another application may have the device')
        return { ok: false, error: 'interface-busy', detail: String(err) }
      } else {
        this.log(`Connection failed: ${err}`)
        return { ok: false, error: 'other', detail: String(err) }
      }
    }
  }

  async disconnect(): Promise<void> {
    if (!this.device) return
    try {
      await this.device.releaseInterface(0)
      await this.device.close()
    } catch {
      // Ignore errors on disconnect
    }
    this.device = null
    this.log('Disconnected')
  }

  /**
   * Reset the USB connection without losing the device reference.
   * Releases interface, closes, reopens, reclaims — clears stale PTP state.
   */
  async resetConnection(): Promise<void> {
    if (!this.device) return
    try {
      await this.device.releaseInterface(0)
      await this.device.close()
    } catch {
      // Ignore
    }
    this._transactionId = 0
    await this.device.open()
    await this.device.selectConfiguration(1)
    await this.device.claimInterface(0)
    this.findEndpoints()
    this.log('USB connection reset')
  }

  /** Find bulk IN and OUT endpoints on interface 0 */
  private findEndpoints(): void {
    const intf = this.device!.configuration!.interfaces[0]
    const alt = intf.alternate

    for (const ep of alt.endpoints) {
      if (ep.type === 'bulk') {
        if (ep.direction === 'out') {
          this.epOut = ep.endpointNumber
          this.epOutPacketSize = ep.packetSize || 512
        }
        if (ep.direction === 'in') this.epIn = ep.endpointNumber
      }
    }

    if (!this.epOut || !this.epIn) {
      throw new Error('Could not find bulk endpoints')
    }
  }

  /**
   * Send a PTP container, chunking large transfers at 512KB.
   *
   * Large RAF files (up to 95 MB) must be chunked — WebUSB may reject
   * very large buffers on some platforms.
   */
  async send(container: PTPContainerData): Promise<void> {
    const data = packContainer(container)
    let offset = 0

    while (offset < data.length) {
      const chunk = data.slice(offset, offset + CHUNK_SIZE)
      const result = await this.transferOut(chunk)
      if (result.status !== 'ok') {
        throw new Error(`USB write failed: ${result.status}`)
      }
      offset += chunk.length
    }

    // Send Zero-Length Packet (ZLP) when transfer ends on an exact USB packet boundary
    if (data.length > 0 && data.length % this.epOutPacketSize === 0) {
      const zlp = await this.transferOut(new Uint8Array(0))
      if (zlp.status !== 'ok') {
        throw new Error(`USB ZLP write failed: ${zlp.status}`)
      }
    }
  }

  /**
   * Receive a PTP container, handling multi-packet responses.
   *
   * Reads the first chunk to get the container length from the header,
   * preallocates the exact buffer, and reads remaining bytes directly into it.
   */
  async recv(timeout = DEFAULT_TIMEOUT): Promise<PTPContainerData> {
    // First read (tolerate a leading 0-byte ZLP)
    let firstChunk: Uint8Array | null = null
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await this.transferIn(CHUNK_SIZE, timeout)
      if (res.status !== 'ok' || !res.data) {
        throw new Error(`USB read failed: ${res.status}`)
      }
      const view = new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength)
      if (view.length > 0) {
        firstChunk = view
        break
      }
    }
    if (!firstChunk) {
      throw new Error('USB read returned empty data')
    }

    const totalLength = containerLength(firstChunk)
    if (totalLength < 12) {
      throw new Error(`Invalid PTP container length: ${totalLength}`)
    }
    if (totalLength > MAX_RESPONSE_SIZE) {
      throw new Error(`Response too large: ${totalLength} bytes`)
    }
    if (firstChunk.length >= totalLength) {
      return unpackContainer(firstChunk.subarray(0, totalLength))
    }

    const combined = new Uint8Array(totalLength)
    combined.set(firstChunk, 0)
    let received = firstChunk.length
    let zeroReads = 0

    while (received < totalLength) {
      const moreResult = await this.transferIn(CHUNK_SIZE, timeout)
      if (moreResult.status !== 'ok' || !moreResult.data) {
        throw new Error(`USB read continuation failed: ${moreResult.status}`)
      }
      const more = new Uint8Array(
        moreResult.data.buffer,
        moreResult.data.byteOffset,
        moreResult.data.byteLength,
      )
      if (more.length === 0) {
        // Tolerate a single 0-byte ZLP mid-stream, abort on consecutive empty reads
        if (++zeroReads > 1) {
          throw new Error(`Short container: got ${received} of ${totalLength} bytes`)
        }
        continue
      }
      zeroReads = 0
      const toCopy = Math.min(more.length, totalLength - received)
      combined.set(more.subarray(0, toCopy), received)
      received += toCopy
    }

    return unpackContainer(combined)
  }

  /**
   * Send a PTP command and receive the response.
   *
   * Handles the optional DATA phase: if the camera sends a DATA container
   * before the RESPONSE, we capture the data payload.
   *
   * Returns: { code, params, data }
   */
  async sendCommand(
    opcode: number,
    params: number[] = [],
    timeout = DEFAULT_TIMEOUT,
  ): Promise<{ code: number; params: number[]; data: Uint8Array }> {
    const transactionId = this.nextTransactionId()

    // Send COMMAND container
    await this.send({
      type: ContainerType.Command,
      code: opcode,
      transactionId,
      params,
      data: new Uint8Array(0),
    })

    // Receive — might be DATA then RESPONSE, or just RESPONSE
    let resp = await this.recv(timeout)
    let data = new Uint8Array(0)

    if (resp.type === ContainerType.Data) {
      data = resp.data
      resp = await this.recv(timeout)
    }

    if (resp.type !== ContainerType.Response) {
      throw new Error(`Expected RESPONSE, got type 0x${resp.type.toString(16)}`)
    }
    if (resp.transactionId !== transactionId) {
      throw new Error(`PTP transaction ID mismatch: expected ${transactionId}, got ${resp.transactionId}`)
    }

    return { code: resp.code, params: resp.params, data }
  }

  /**
   * Send a PTP command with a data payload (two-phase: COMMAND then DATA).
   *
   * Used for SetDevicePropValue, SendObjectInfo, SendObject, etc.
   */
  async sendDataCommand(
    opcode: number,
    params: number[],
    data: Uint8Array<ArrayBuffer>,
    timeout = DEFAULT_TIMEOUT,
  ): Promise<{ code: number; params: number[] }> {
    const transactionId = this.nextTransactionId()

    // Send COMMAND container
    await this.send({
      type: ContainerType.Command,
      code: opcode,
      transactionId,
      params,
      data: new Uint8Array(0),
    })

    // Send DATA container
    await this.send({
      type: ContainerType.Data,
      code: opcode,
      transactionId,
      params: [],
      data,
    })

    // Receive RESPONSE
    const resp = await this.recv(timeout)
    if (resp.type !== ContainerType.Response) {
      throw new Error(`Expected RESPONSE, got type 0x${resp.type.toString(16)}`)
    }
    if (resp.transactionId !== transactionId) {
      throw new Error(`PTP transaction ID mismatch: expected ${transactionId}, got ${resp.transactionId}`)
    }

    return { code: resp.code, params: resp.params }
  }

  /**
   * Best-effort CloseSession for page unload — fire and forget.
   * Sends the command packet without waiting for a response.
   */
  fireCloseSession(): void {
    if (!this.device) return
    this.send({
      type: ContainerType.Command,
      code: PTPOp.CloseSession,
      transactionId: this.nextTransactionId(),
      params: [],
      data: new Uint8Array(0),
    }).catch(() => {
      // Best-effort — suppress unhandled rejection on unload/disconnect
    })
  }

  // -- Private helpers --

  private _transactionId = 0

  private nextTransactionId(): number {
    return ++this._transactionId
  }

  /** Race a USB transfer against a timeout, clearing the timer and suppressing late rejections. */
  private withTimeout<T>(transfer: Promise<T>, timeout: number, label: string): Promise<T> {
    let timerId: ReturnType<typeof setTimeout> | undefined
    const timer = new Promise<T>((_, reject) => {
      timerId = setTimeout(() => {
        transfer.catch(() => {}) // prevent unhandled rejection if transfer fails after timeout
        reject(new Error(`${label} (${timeout}ms)`))
      }, timeout)
    })
    return Promise.race([transfer, timer]).finally(() => {
      if (timerId !== undefined) clearTimeout(timerId)
    })
  }

  /** transferOut with timeout and null-device guard */
  private transferOut(data: Uint8Array<ArrayBuffer>, timeout = 30_000): Promise<USBOutTransferResult> {
    if (!this.device) return Promise.reject(new Error('USB device not connected'))
    return this.withTimeout(this.device.transferOut(this.epOut, data), timeout, 'USB write timeout')
  }

  /** transferIn with timeout and null-device guard */
  private transferIn(length: number, timeout: number): Promise<USBInTransferResult> {
    if (!this.device) return Promise.reject(new Error('USB device not connected'))
    return this.withTimeout(this.device.transferIn(this.epIn, length), timeout, 'USB read timeout')
  }
}
