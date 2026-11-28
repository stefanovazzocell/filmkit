/**
 * Simple in-memory LRU cache for rendered preview ObjectURLs.
 * Automatically revokes evicted ObjectURLs (unless currently displayed).
 */

export interface CachedPreview {
  url: string
  byteLength: number
  blob?: Blob
}

export class PreviewCache {
  private map = new Map<string, CachedPreview>()
  private readonly maxEntries: number
  private readonly maxBytes: number
  private totalBytes = 0

  constructor(maxEntries = 25, maxBytes = 100 * 1024 * 1024) {
    this.maxEntries = maxEntries
    this.maxBytes = maxBytes
  }

  get byteSize(): number {
    return this.totalBytes
  }

  get(key: string): CachedPreview | undefined {
    const hit = this.map.get(key)
    if (!hit) return undefined
    // Refresh recency
    this.map.delete(key)
    this.map.set(key, hit)
    return hit
  }

  /**
   * Insert or update an entry, enforcing both entry-count and byte-size caps.
   * Returns any evicted protectedUrl so the caller can revoke it when replaced.
   */
  set(key: string, entry: CachedPreview, protectedUrl: string | null = null): string | null {
    const existing = this.map.get(key)
    if (existing) {
      this.map.delete(key)
      this.totalBytes -= existing.byteLength
      if (existing.url !== entry.url && existing.url !== protectedUrl) {
        URL.revokeObjectURL(existing.url)
      }
    }
    this.map.set(key, entry)
    this.totalBytes += entry.byteLength

    let evictedProtected: string | null = null
    while (this.map.size > this.maxEntries || (this.totalBytes > this.maxBytes && this.map.size > 1)) {
      const oldestKey = this.map.keys().next().value!
      const oldest = this.map.get(oldestKey)!
      this.map.delete(oldestKey)
      this.totalBytes -= oldest.byteLength
      if (oldest.url !== protectedUrl) {
        URL.revokeObjectURL(oldest.url)
      } else {
        evictedProtected = oldest.url
      }
    }
    return evictedProtected
  }

  hasUrl(url: string | null): boolean {
    if (!url) return false
    for (const v of this.map.values()) {
      if (v.url === url) return true
    }
    return false
  }

  clear(protectedUrl?: string | null) {
    for (const v of this.map.values()) {
      if (v.url !== protectedUrl) URL.revokeObjectURL(v.url)
    }
    this.map.clear()
    this.totalBytes = 0
  }
}
