// Local persistent stats shown on the landing page.
const KEY = 'polyrider:stats:v1'

export interface Stats {
  rides: number
  crashes: number
  volume: number // sum of market volume "ridden"
}

export function loadStats(): Stats {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) return { rides: 0, crashes: 0, volume: 0, ...JSON.parse(raw) }
  } catch {
    /* ignore */
  }
  // seed with lively starting numbers so the page never looks empty
  return { rides: 412, crashes: 1987, volume: 1_284_500 }
}

export function saveStats(s: Stats) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s))
  } catch {
    /* ignore */
  }
}

export function recordRide(opts: { crashes: number; volume: number }) {
  const s = loadStats()
  s.rides += 1
  s.crashes += opts.crashes
  s.volume += Math.round(opts.volume)
  saveStats(s)
  return s
}
