/**
 * Canvas-based image analysis overlays: Live RGB/Luma Histogram and
 * Highlight/Shadow Clipping Zebra.
 */

export const DEFAULT_ZEBRA_HI = '#ff3b30'
export const DEFAULT_ZEBRA_LO = '#3b82f6'

const histScratch = document.createElement('canvas')

export function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const m = hex.match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (!m) return fallback
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
}

/** Render RGB + Luma histogram into `histogramCanvas` from an already-loaded preview image. */
export function renderHistogram(
  img: HTMLImageElement,
  histogramCanvas: HTMLCanvasElement,
  histogramSection: HTMLElement,
): void {
  if (!img.naturalWidth || !img.naturalHeight) return
  histogramSection.hidden = false
  const sw = Math.min(256, img.naturalWidth)
  const sh = Math.max(1, Math.round(img.naturalHeight * (sw / img.naturalWidth)))
  histScratch.width = sw
  histScratch.height = sh
  const sctx = histScratch.getContext('2d', { willReadFrequently: true })
  if (!sctx) return
  sctx.drawImage(img, 0, 0, sw, sh)
  const data = sctx.getImageData(0, 0, sw, sh).data

  const r = new Uint32Array(256)
  const g = new Uint32Array(256)
  const b = new Uint32Array(256)
  const l = new Uint32Array(256)
  for (let i = 0; i < data.length; i += 4) {
    const rv = data[i], gv = data[i + 1], bv = data[i + 2]
    r[rv]++
    g[gv]++
    b[bv]++
    l[Math.round(0.299 * rv + 0.587 * gv + 0.114 * bv)]++
  }

  // Normalize excluding extreme 0/255 clipping bins so spikes don't flatten the curve
  let peak = 1
  for (let i = 2; i < 254; i++) {
    if (r[i] > peak) peak = r[i]
    if (g[i] > peak) peak = g[i]
    if (b[i] > peak) peak = b[i]
    if (l[i] > peak) peak = l[i]
  }

  const ctx = histogramCanvas.getContext('2d')
  if (!ctx) return
  const w = histogramCanvas.width
  const h = histogramCanvas.height
  ctx.clearRect(0, 0, w, h)
  ctx.globalCompositeOperation = 'screen'

  const drawChannel = (bins: Uint32Array, fill: string) => {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.moveTo(0, h)
    for (let i = 0; i < 256; i++) {
      const y = h - Math.min(1, bins[i] / peak) * (h - 2)
      ctx.lineTo(i, y)
    }
    ctx.lineTo(w, h)
    ctx.closePath()
    ctx.fill()
  }

  drawChannel(r, 'rgba(220, 70, 70, 0.45)')
  drawChannel(g, 'rgba(70, 200, 90, 0.45)')
  drawChannel(b, 'rgba(75, 130, 230, 0.45)')
  ctx.globalCompositeOperation = 'source-over'
  ctx.strokeStyle = 'rgba(235, 235, 240, 0.65)'
  ctx.lineWidth = 1
  ctx.beginPath()
  for (let i = 0; i < 256; i++) {
    const y = h - Math.min(1, l[i] / peak) * (h - 2)
    if (i === 0) ctx.moveTo(i, y)
    else ctx.lineTo(i, y)
  }
  ctx.stroke()
}

/** Render Highlight/Shadow Clipping Zebra stripes into `zebraCanvas`. */
export function renderZebraOverlay(
  img: HTMLImageElement,
  zebraCanvas: HTMLCanvasElement,
  enabled: boolean,
  hiColorHex: string,
  loColorHex: string,
): void {
  if (!enabled || !img.naturalWidth || !img.naturalHeight) {
    zebraCanvas.hidden = true
    const zctx = zebraCanvas.getContext('2d', { willReadFrequently: true })
    if (zctx) zctx.clearRect(0, 0, zebraCanvas.width, zebraCanvas.height)
    return
  }
  const sw = Math.min(512, img.naturalWidth)
  const sh = Math.max(1, Math.round(img.naturalHeight * (sw / img.naturalWidth)))
  zebraCanvas.width = sw
  zebraCanvas.height = sh
  const zctx = zebraCanvas.getContext('2d', { willReadFrequently: true })
  if (!zctx) return

  zctx.drawImage(img, 0, 0, sw, sh)
  const imgData = zctx.getImageData(0, 0, sw, sh)
  const d = imgData.data
  const [hr, hg, hb] = parseHexRgb(hiColorHex, [255, 59, 48])
  const [lr, lg, lb] = parseHexRgb(loColorHex, [59, 130, 246])

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4
      const rv = d[i], gv = d[i + 1], bv = d[i + 2]
      const stripe = ((x + y) % 6) < 3
      if (rv >= 253 && gv >= 253 && bv >= 253) {
        d[i] = hr; d[i + 1] = hg; d[i + 2] = hb; d[i + 3] = stripe ? 215 : 95
      } else if (rv <= 2 && gv <= 2 && bv <= 2) {
        d[i] = lr; d[i + 1] = lg; d[i + 2] = lb; d[i + 3] = stripe ? 215 : 95
      } else {
        d[i + 3] = 0
      }
    }
  }
  zctx.putImageData(imgData, 0, 0)
  zebraCanvas.hidden = false
}
