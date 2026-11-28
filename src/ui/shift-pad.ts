/**
 * Fujifilm-style interactive 2D color/tone shift pad (WB Shift R/B & Mono WC/MG).
 *
 * Supports pointer click & drag, double-click reset to (0, 0), and keyboard
 * arrow-key nudging when focused. Zero external dependencies, HiDPI canvas.
 */

export interface ShiftPadConfig {
  canvas: HTMLCanvasElement
  readout: HTMLElement
  xLabel: string
  yLabel: string
  /** Axis corner/edge labels: [left (-x), right (+x), top (+y), bottom (-y)] */
  axes: [string, string, string, string]
  /** RGB corner tint colors (0..255) for [left (-x), right (+x), top (+y), bottom (-y)] */
  colors: [[number, number, number], [number, number, number], [number, number, number], [number, number, number]]
  /** Symmetric range (-max..+max). Default 9 (WB) or 18 (XP5 Mono). */
  max: number
  /** Called during drag or keyboard nudge whenever (x, y) changes. */
  onChange: (x: number, y: number) => void
  /** Called on pointerup, dblclick reset, or keydown nudge to commit history. */
  onCommit?: (x: number, y: number) => void
}

export interface ShiftPadController {
  setValue(x: number, y: number): void
  setMax(max: number): void
}

function fmtSigned(v: number): string {
  return v > 0 ? `+${v}` : String(v)
}

export function createShiftPad(cfg: ShiftPadConfig): ShiftPadController {
  const { canvas, readout, xLabel, yLabel, axes, colors, onChange, onCommit } = cfg
  let max = cfg.max
  let curX = 0
  let curY = 0
  let dragging = false
  let changedDuringDrag = false

  const CSS_SIZE = 148
  const PAD = 12

  function clamp(v: number): number {
    return Math.max(-max, Math.min(max, Math.round(v)))
  }

  function updateReadout() {
    readout.textContent = `${xLabel}:${fmtSigned(curX)} ${yLabel}:${fmtSigned(curY)}`
  }

  function draw() {
    const dpr = window.devicePixelRatio || 1
    const px = Math.round(CSS_SIZE * dpr)
    if (canvas.width !== px || canvas.height !== px) {
      canvas.width = px
      canvas.height = px
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, CSS_SIZE, CSS_SIZE)

    const inner = CSS_SIZE - PAD * 2

    // Background 2D tint gradient (bilinear blend of 4 axis colors on dark neutral base)
    ctx.fillStyle = '#18181a'
    ctx.fillRect(PAD, PAD, inner, inner)

    const [cLeft, cRight, cTop, cBottom] = colors
    const gradX = ctx.createLinearGradient(PAD, 0, PAD + inner, 0)
    gradX.addColorStop(0, `rgba(${cLeft[0]}, ${cLeft[1]}, ${cLeft[2]}, 0.42)`)
    gradX.addColorStop(0.5, 'rgba(24, 24, 26, 0)')
    gradX.addColorStop(1, `rgba(${cRight[0]}, ${cRight[1]}, ${cRight[2]}, 0.42)`)
    ctx.fillStyle = gradX
    ctx.fillRect(PAD, PAD, inner, inner)

    const gradY = ctx.createLinearGradient(0, PAD, 0, PAD + inner)
    gradY.addColorStop(0, `rgba(${cTop[0]}, ${cTop[1]}, ${cTop[2]}, 0.42)`)
    gradY.addColorStop(0.5, 'rgba(24, 24, 26, 0)')
    gradY.addColorStop(1, `rgba(${cBottom[0]}, ${cBottom[1]}, ${cBottom[2]}, 0.42)`)
    ctx.fillStyle = gradY
    ctx.fillRect(PAD, PAD, inner, inner)

    // Subtle grid lines (step 3 for ±9, step 6 for ±18)
    const gridStep = max > 9 ? 6 : 3
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
    ctx.lineWidth = 1
    for (let v = -max; v <= max; v += gridStep) {
      const t = (v + max) / (max * 2)
      const gx = Math.round(PAD + t * inner) + 0.5
      const gy = Math.round(PAD + (1 - t) * inner) + 0.5
      ctx.beginPath()
      ctx.moveTo(gx, PAD)
      ctx.lineTo(gx, PAD + inner)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(PAD, gy)
      ctx.lineTo(PAD + inner, gy)
      ctx.stroke()
    }

    // Center crosshair
    const mid = Math.round(PAD + inner / 2) + 0.5
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)'
    ctx.beginPath()
    ctx.moveTo(mid, PAD)
    ctx.lineTo(mid, PAD + inner)
    ctx.moveTo(PAD, mid)
    ctx.lineTo(PAD + inner, mid)
    ctx.stroke()

    // Outer border
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
    ctx.strokeRect(PAD + 0.5, PAD + 0.5, inner - 1, inner - 1)

    // Axis labels
    ctx.fillStyle = 'rgba(255, 255, 255, 0.52)'
    ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(axes[2], CSS_SIZE / 2, 6)
    ctx.fillText(axes[3], CSS_SIZE / 2, CSS_SIZE - 5)
    ctx.fillText(axes[0], 6, CSS_SIZE / 2)
    ctx.fillText(axes[1], CSS_SIZE - 6, CSS_SIZE / 2)

    // Current position reticle
    const rx = PAD + ((curX + max) / (max * 2)) * inner
    const ry = PAD + ((max - curY) / (max * 2)) * inner

    ctx.beginPath()
    ctx.arc(rx, ry, 5, 0, Math.PI * 2)
    ctx.fillStyle = '#0d0d0d'
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = '#ffffff'
    ctx.stroke()

    ctx.restore()
  }

  function pointToValues(clientX: number, clientY: number): [number, number] {
    const rect = canvas.getBoundingClientRect()
    const innerW = rect.width - (PAD * 2 * rect.width) / CSS_SIZE
    const innerH = rect.height - (PAD * 2 * rect.height) / CSS_SIZE
    const padX = (PAD * rect.width) / CSS_SIZE
    const padY = (PAD * rect.height) / CSS_SIZE
    const nx = Math.max(0, Math.min(1, (clientX - rect.left - padX) / innerW))
    const ny = Math.max(0, Math.min(1, (clientY - rect.top - padY) / innerH))
    return [
      clamp(nx * (max * 2) - max),
      clamp((1 - ny) * (max * 2) - max),
    ]
  }

  function applyInteraction(nx: number, ny: number, commit: boolean) {
    const cx = clamp(nx)
    const cy = clamp(ny)
    const changed = cx !== curX || cy !== curY
    curX = cx
    curY = cy
    updateReadout()
    draw()
    if (changed) {
      changedDuringDrag = true
      onChange(curX, curY)
    }
    if (commit) {
      onCommit?.(curX, curY)
    }
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    canvas.focus()
    canvas.setPointerCapture(e.pointerId)
    dragging = true
    changedDuringDrag = false
    const [nx, ny] = pointToValues(e.clientX, e.clientY)
    applyInteraction(nx, ny, false)
  })

  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return
    const [nx, ny] = pointToValues(e.clientX, e.clientY)
    applyInteraction(nx, ny, false)
  })

  const endDrag = (e: PointerEvent) => {
    if (!dragging) return
    dragging = false
    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId)
    }
    if (changedDuringDrag) {
      changedDuringDrag = false
      onCommit?.(curX, curY)
    }
  }
  canvas.addEventListener('pointerup', endDrag)
  canvas.addEventListener('pointercancel', endDrag)

  canvas.addEventListener('dblclick', (e) => {
    e.preventDefault()
    applyInteraction(0, 0, true)
  })

  canvas.addEventListener('keydown', (e) => {
    let dx = 0
    let dy = 0
    if (e.key === 'ArrowLeft') dx = -1
    else if (e.key === 'ArrowRight') dx = 1
    else if (e.key === 'ArrowUp') dy = 1
    else if (e.key === 'ArrowDown') dy = -1
    else if (e.key === '0' || e.key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      applyInteraction(0, 0, true)
      return
    } else {
      return
    }
    e.preventDefault()
    e.stopPropagation()
    applyInteraction(curX + dx, curY + dy, true)
  })

  updateReadout()
  draw()

  return {
    setValue(x: number, y: number) {
      curX = clamp(x)
      curY = clamp(y)
      updateReadout()
      draw()
    },
    setMax(newMax: number) {
      max = newMax
      curX = clamp(curX)
      curY = clamp(curY)
      updateReadout()
      draw()
    },
  }
}
