// Polymarket data layer — direct browser fetch (Gamma + CLOB both send
// `access-control-allow-origin: *`, so no proxy is required).

const GAMMA = 'https://gamma-api.polymarket.com'
const CLOB = 'https://clob.polymarket.com'

export type PricePoint = { t: number; p: number }

export interface Track {
  /** condition id — unique market id, used in URLs */
  conditionId: string
  /** "Yes" outcome CLOB token id — its price history is the terrain */
  yesTokenId: string
  /** "No" outcome CLOB token id — the mirror terrain */
  noTokenId: string
  question: string
  slug: string
  /** short label, e.g. "Bitcoin" or the group item title */
  label: string
  icon?: string
  /** current Yes probability 0..1 */
  prob: number
  /** 24h change in probability (points, e.g. +0.043) */
  change24h: number
  volume: number
}

/** A JSON-encoded array string like `["a","b"]` → string[]. */
function parseJsonArray(v: unknown): string[] {
  if (Array.isArray(v)) return v as string[]
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v)
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }
  return []
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === 'string' ? parseFloat(v) : (v as number)
  return Number.isFinite(n) ? n : fallback
}

/** Map a raw Gamma market object → Track, or null if unusable as a track. */
function toTrack(m: any): Track | null {
  const tokenIds = parseJsonArray(m?.clobTokenIds)
  const outcomes = parseJsonArray(m?.outcomes)
  const prices = parseJsonArray(m?.outcomePrices)
  // Need a binary Yes/No market with an active orderbook and two token ids.
  if (tokenIds.length < 2) return null
  if (m?.enableOrderBook === false) return null

  const yesIdx = Math.max(0, outcomes.findIndex((o) => /yes/i.test(o)))
  const noIdx = yesIdx === 0 ? 1 : 0
  const yesTokenId = tokenIds[yesIdx] ?? tokenIds[0]
  const noTokenId = tokenIds[noIdx] ?? tokenIds[1] ?? tokenIds[0]
  const prob = num(prices[yesIdx] ?? prices[0], num(m?.lastTradePrice, 0.5))

  const label: string =
    m?.groupItemTitle?.trim?.() ||
    m?.question?.replace(/\?$/, '') ||
    m?.slug ||
    'Market'

  return {
    conditionId: String(m?.conditionId ?? m?.id ?? ''),
    yesTokenId: String(yesTokenId),
    noTokenId: String(noTokenId),
    question: String(m?.question ?? label),
    slug: String(m?.slug ?? ''),
    label,
    icon: m?.icon || m?.image || undefined,
    prob,
    change24h: num(m?.oneDayPriceChange, 0),
    volume: num(m?.volumeNum ?? m?.volume, 0),
  }
}

/** Trending markets for the landing "tracks" grid. Merges two orderings:
 *  total `volume` (long-running, popular markets → long tracks) and
 *  `volume24hr` (currently hot). Returns a pool for the caller to rank. */
export async function getTrending(limit = 24): Promise<Track[]> {
  const urls = [
    `${GAMMA}/markets?active=true&closed=false&order=volume&ascending=false&limit=${limit}`,
    `${GAMMA}/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=${limit}`,
  ]
  const results = await Promise.all(
    urls.map((u) =>
      fetch(u)
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []),
    ),
  )
  const tracks: Track[] = []
  const seen = new Set<string>()
  for (const data of results) {
    for (const m of Array.isArray(data) ? data : []) {
      const t = toTrack(m)
      if (!t || !t.yesTokenId || seen.has(t.conditionId)) continue
      seen.add(t.conditionId)
      tracks.push(t)
    }
  }
  return tracks.slice(0, limit)
}

/** Free-text market search via Gamma public-search → flattened markets. */
export async function searchTracks(query: string, limit = 12): Promise<Track[]> {
  const q = query.trim()
  if (!q) return []
  const url = `${GAMMA}/public-search?q=${encodeURIComponent(
    q,
  )}&limit_per_type=20&events_status=active`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`search ${res.status}`)
  const data = await res.json()
  const events = Array.isArray(data?.events) ? data.events : []
  const tracks: Track[] = []
  const seen = new Set<string>()
  for (const ev of events) {
    const markets = Array.isArray(ev?.markets) ? ev.markets : []
    for (const m of markets) {
      // event markets often omit the group title — borrow the event title.
      const t = toTrack({ groupItemTitle: m?.groupItemTitle || ev?.title, ...m })
      if (!t || !t.yesTokenId || seen.has(t.conditionId)) continue
      seen.add(t.conditionId)
      tracks.push(t)
      if (tracks.length >= limit) return tracks
    }
  }
  return tracks
}

/** Fetch one market (Track) by condition id or slug, for deep links. */
export async function getTrackByConditionId(
  conditionId: string,
): Promise<Track | null> {
  // Try condition id first, then slug.
  for (const param of [`condition_ids=${conditionId}`, `slug=${conditionId}`]) {
    const res = await fetch(`${GAMMA}/markets?${param}`)
    if (!res.ok) continue
    const data = await res.json()
    const arr = Array.isArray(data) ? data : []
    for (const m of arr) {
      const t = toTrack(m)
      if (t?.yesTokenId) return t
    }
  }
  return null
}

export type Interval = '1d' | '1w' | '1m' | 'max'

/** Price history for a token — the raw material for the terrain. */
export async function getPriceHistory(
  tokenId: string,
  interval: Interval = 'max',
  fidelity = 120,
): Promise<PricePoint[]> {
  const url = `${CLOB}/prices-history?market=${tokenId}&interval=${interval}&fidelity=${fidelity}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`prices-history ${res.status}`)
  const data = await res.json()
  const hist = Array.isArray(data?.history) ? data.history : []
  return hist
    .map((h: any) => ({ t: num(h.t), p: num(h.p) }))
    .filter((h: PricePoint) => Number.isFinite(h.p))
}
