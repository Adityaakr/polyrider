import type { PricePoint } from './polymarket'

// World is measured in pixels. Higher probability = higher hill (smaller y).
export const SEG = 24 // horizontal px between terrain samples
export const AMPLITUDE = 300 // vertical px between min and max probability
export const GROUND_TOP = 140 // headroom above the highest peak
const LEAD_IN = 8 // flat samples before the chart (spawn ramp)
const RUN_OUT = 12 // flat samples after the chart (safe landing)
const MIN_RANGE = 0.04 // floor so micro-moves still make rideable hills
const MAX_SLOPE = 0.85 // clamp |dy/seg| so climbs stay rideable (~40°)

export type Vec = { x: number; y: number }

export interface Terrain {
  points: Vec[] // top edge, left → right
  worldWidth: number
  worldTop: number
  worldBottom: number
  startX: number // bike spawn x
  finishX: number // x of the last real chart point
  raw: PricePoint[] // original price points (for the minimap / HUD)
  norm: number[] // per-point normalized 0..1 (1 = highest prob)
}

export type Difficulty = {
  label: 'Easy' | 'Medium' | 'Hard' | 'Insane'
  color: string
  score: number
}

/** Linearly resample a series to `n` points. Upsampling spreads sharp jumps
 *  across more segments → gentler, longer, rideable terrain. */
function resample(vals: number[], n: number): number[] {
  if (vals.length === n || vals.length < 2) return vals.slice()
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const t = (i / (n - 1)) * (vals.length - 1)
    const lo = Math.floor(t)
    const hi = Math.min(vals.length - 1, lo + 1)
    const f = t - lo
    out.push(vals[lo] * (1 - f) + vals[hi] * f)
  }
  return out
}

/** Light moving-average to kill single-point spikes that become walls. */
function smooth(vals: number[], window = 1): number[] {
  if (window <= 0) return vals.slice()
  const out: number[] = []
  for (let i = 0; i < vals.length; i++) {
    let sum = 0
    let n = 0
    for (let k = -window; k <= window; k++) {
      const j = i + k
      if (j >= 0 && j < vals.length) {
        sum += vals[j]
        n++
      }
    }
    out.push(sum / n)
  }
  return out
}

/** Build a rideable terrain from a market's price history. */
export function buildTerrain(raw: PricePoint[]): Terrain {
  const prices = raw.map((r) => r.p).filter((p) => Number.isFinite(p))
  // Guard against empty / tiny series.
  const safe = prices.length >= 2 ? prices : [0.5, 0.5, 0.5]

  // Resample to a consistent resolution: short/spiky markets get upsampled
  // (gentler ramps, longer track); dense ones get trimmed for performance.
  const target = Math.min(280, Math.max(110, safe.length))
  const sampled = resample(safe, target)

  const min = Math.min(...sampled)
  const max = Math.max(...sampled)
  const range = Math.max(max - min, MIN_RANGE)

  // Normalize to 0..1 then smooth the corners.
  const norm0 = sampled.map((p) => (p - min) / range)
  const norm = smooth(norm0, 2)

  const pts: Vec[] = []
  let x = 0
  const yFor = (n: number) => GROUND_TOP + (1 - n) * AMPLITUDE

  // Flat lead-in at the first level.
  for (let i = 0; i < LEAD_IN; i++) {
    pts.push({ x, y: yFor(norm[0]) })
    x += SEG
  }
  const startX = (LEAD_IN - 3) * SEG

  // The chart itself, with slope clamping so nothing is a vertical wall.
  for (let i = 0; i < norm.length; i++) {
    const target = yFor(norm[i])
    const prevY = pts[pts.length - 1].y
    const maxDy = SEG * MAX_SLOPE
    const dy = Math.max(-maxDy, Math.min(maxDy, target - prevY))
    pts.push({ x, y: prevY + dy })
    x += SEG
  }
  const finishX = x - SEG

  // Flat run-out at the final level.
  const lastY = pts[pts.length - 1].y
  for (let i = 0; i < RUN_OUT; i++) {
    pts.push({ x, y: lastY })
    x += SEG
  }

  const ys = pts.map((p) => p.y)
  return {
    points: pts,
    worldWidth: x,
    worldTop: Math.min(...ys) - GROUND_TOP,
    worldBottom: Math.max(...ys) + 1400, // deep pit below for fall-detection
    startX,
    finishX,
    raw: raw.length >= 2 ? raw : safe.map((p, i) => ({ t: i, p })),
    norm,
  }
}

/** Difficulty from volatility: more/bigger probability swings = harder. */
export function rateDifficulty(raw: PricePoint[]): Difficulty {
  const prices = raw.map((r) => r.p).filter((p) => Number.isFinite(p))
  if (prices.length < 3) {
    return { label: 'Easy', color: '#34d399', score: 0 }
  }
  let totalAbs = 0
  let maxJump = 0
  for (let i = 1; i < prices.length; i++) {
    const d = Math.abs(prices[i] - prices[i - 1])
    totalAbs += d
    if (d > maxJump) maxJump = d
  }
  const avg = totalAbs / (prices.length - 1)
  // Sustained roughness dominates; one big cliff only adds a little.
  const score = avg * 200 + Math.min(maxJump, 0.5) * 30

  if (score >= 18) return { label: 'Insane', color: '#f87171', score }
  if (score >= 9) return { label: 'Hard', color: '#fbbf24', score }
  if (score >= 3.5) return { label: 'Medium', color: '#fbbf24', score }
  return { label: 'Easy', color: '#34d399', score }
}
