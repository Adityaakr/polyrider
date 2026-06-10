import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getPriceHistory,
  getTrending,
  searchTracks,
  type Track,
} from '../lib/polymarket'
import { rateDifficulty, type Difficulty } from '../lib/terrain'
import { loadStats, type Stats } from '../lib/stats'
import { Sparkline } from './Sparkline'

export interface LoadedTrack {
  track: Track
  prices: number[]
  difficulty: Difficulty
  points: number // number of history samples (≈ track length)
  horizon: string // time span of the history, e.g. "1Y", "3M"
}

/** Human time span between two unix-second timestamps. */
function fmtHorizon(firstT: number, lastT: number): string {
  const days = Math.max(1, Math.round((lastT - firstT) / 86400))
  if (days >= 360) return `${Math.round(days / 365)}Y`
  if (days >= 60) return `${Math.round(days / 30)}M`
  if (days >= 14) return `${Math.round(days / 7)}W`
  return `${days}D`
}

async function hydrate(track: Track): Promise<LoadedTrack | null> {
  try {
    const hist = await getPriceHistory(track.yesTokenId, 'max', 720)
    if (hist.length < 2) return null
    return {
      track,
      prices: hist.map((h) => h.p),
      difficulty: rateDifficulty(hist),
      points: hist.length,
      horizon: fmtHorizon(hist[0].t, hist[hist.length - 1].t),
    }
  } catch {
    return null
  }
}

function fmtMoney(n: number): string {
  return '$' + Math.round(n).toLocaleString('en-US')
}

function TrackCard({
  item,
  onPlay,
}: {
  item: LoadedTrack
  onPlay: (t: Track) => void
}) {
  const { track, prices, difficulty, horizon, points } = item
  const lineColor =
    track.change24h >= 0 ? '#34d399' : '#f87171'
  const pct = (track.prob * 100).toFixed(0)
  const chg = (track.change24h * 100).toFixed(1)
  const isLong = points >= 120 // long ride
  return (
    <button
      onClick={() => onPlay(track)}
      className="group relative text-left rounded-xl border border-line bg-panel/70 hover:bg-panel-2 hover:border-mint/40 transition-all duration-200 overflow-hidden p-4 hover:-translate-y-0.5"
    >
      <div className="flex items-start justify-between gap-3 mb-1">
        <div className="min-w-0">
          <div className="font-mono text-[13px] tracking-wide text-fg font-semibold truncate uppercase">
            {track.label}
          </div>
          <div className="font-mono text-[10px] text-muted mt-0.5 flex items-center gap-1.5">
            <span>{horizon} track</span>
            {isLong && (
              <span className="text-mint-dim uppercase tracking-wider">
                · long
              </span>
            )}
          </div>
        </div>
        <span
          className="shrink-0 text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-md border"
          style={{
            color: difficulty.color,
            borderColor: difficulty.color + '55',
            background: difficulty.color + '14',
          }}
        >
          {difficulty.label}
        </span>
      </div>
      <div className="h-[70px] -mx-1 my-2 opacity-90 group-hover:opacity-100 transition-opacity">
        <Sparkline data={prices} color={lineColor} />
      </div>
      <div className="flex items-end justify-between">
        <div className="text-[12px] text-muted truncate pr-2 leading-snug">
          {track.question}
        </div>
        <div className="text-right shrink-0">
          <div className="font-mono text-sm text-fg">{pct}%</div>
          <div
            className="font-mono text-[11px]"
            style={{ color: lineColor }}
          >
            {track.change24h >= 0 ? '+' : ''}
            {chg}
          </div>
        </div>
      </div>
    </button>
  )
}

export function Landing({ onPlay }: { onPlay: (t: Track) => void }) {
  const [trending, setTrending] = useState<LoadedTrack[]>([])
  const [results, setResults] = useState<LoadedTrack[] | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)
  const [stats] = useState<Stats>(loadStats)
  const debounce = useRef<number>(0)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const tracks = await getTrending(24)
        const loaded = (await Promise.all(tracks.map(hydrate))).filter(
          (x): x is LoadedTrack => x !== null,
        )
        // Need enough history to make a real track.
        const rich = loaded.filter((l) => l.points >= 12)
        const pool = rich.length >= 6 ? rich : loaded
        // Curate a mix: guarantee the longest tracks (substantial rides) get
        // featured, then fill the rest with the most volatile (most fun).
        const byLength = [...pool].sort((a, b) => b.points - a.points)
        const byVolatility = [...pool].sort(
          (a, b) => b.difficulty.score - a.difficulty.score,
        )
        const picked: LoadedTrack[] = []
        const add = (t?: LoadedTrack) => {
          if (t && !picked.includes(t) && picked.length < 9) picked.push(t)
        }
        byLength.slice(0, 4).forEach(add) // 4 longest
        byVolatility.forEach(add) // fill with the most volatile
        // show longest first so the "long tracks" read at a glance
        picked.sort((a, b) => b.points - a.points)
        if (alive) setTrending(picked)
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    window.clearTimeout(debounce.current)
    const q = query.trim()
    if (!q) {
      setResults(null)
      setSearching(false)
      return
    }
    setSearching(true)
    debounce.current = window.setTimeout(async () => {
      try {
        const tracks = await searchTracks(q, 28)
        const loaded = (await Promise.all(tracks.map(hydrate))).filter(
          (x): x is LoadedTrack => x !== null,
        )
        // Drop unrideable stubs (hourly/strike markets with ~1-2 points),
        // keeping search relevance order. Fall back if too few remain.
        const rideable = loaded.filter((l) => l.prices.length >= 6)
        setResults((rideable.length >= 3 ? rideable : loaded).slice(0, 12))
      } catch {
        setResults([])
      } finally {
        setSearching(false)
      }
    }, 380)
    return () => window.clearTimeout(debounce.current)
  }, [query])

  const shown = results ?? trending
  const heading = results !== null ? 'SEARCH RESULTS' : 'TRENDING TRACKS'

  const onRide = () => {
    const first = (results ?? trending)[0]
    if (first) onPlay(first.track)
  }

  const statItems = useMemo(
    () => [
      { v: stats.rides.toLocaleString(), label: 'rides completed', color: 'text-mint' },
      { v: fmtMoney(stats.volume), label: 'virtual volume ridden', color: 'text-fg' },
      { v: stats.crashes.toLocaleString(), label: 'total crashes', color: 'text-red' },
    ],
    [stats],
  )

  return (
    <div className="min-h-screen w-full max-w-6xl mx-auto px-5 pb-20">
      {/* nav */}
      <header className="flex items-center justify-between py-5">
        <div className="font-mono font-bold tracking-tight text-fg">
          POLY<span className="text-mint">RIDER</span>
        </div>
        <a
          href="https://polymarket.com"
          target="_blank"
          rel="noreferrer"
          className="text-[11px] font-mono uppercase tracking-widest text-muted hover:text-mint transition-colors"
        >
          data · polymarket ↗
        </a>
      </header>

      {/* hero */}
      <section className="text-center pt-10 pb-2 fade-up">
        <div className="text-[11px] font-mono uppercase tracking-[0.35em] text-mint-dim mb-5">
          motocross meets prediction markets
        </div>
        <h1 className="text-5xl md:text-6xl font-semibold tracking-tight text-fg">
          Ride any prediction market.
        </h1>
        <div className="mt-5 inline-block text-[12px] font-mono text-muted border border-line rounded-full px-4 py-1.5 bg-panel/60">
          pick a track — try not to crash.
        </div>
      </section>

      {/* stats */}
      <section className="flex items-center justify-center gap-10 md:gap-16 py-9 fade-up">
        {statItems.map((s) => (
          <div key={s.label} className="text-center">
            <div className={`font-mono text-2xl md:text-3xl ${s.color}`}>
              {s.v}
            </div>
            <div className="text-[10px] uppercase tracking-widest text-muted mt-1">
              {s.label}
            </div>
          </div>
        ))}
      </section>

      {/* search */}
      <section className="flex justify-center gap-3 pb-12 fade-up">
        <div className="relative w-full max-w-xl">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onRide()}
            placeholder="Search any market...  (bitcoin, fed, election, ...)"
            className="w-full bg-panel/80 border border-line focus:border-mint/60 rounded-lg px-4 py-3 font-mono text-sm text-fg placeholder:text-muted outline-none transition-colors"
          />
          {searching && (
            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-mono text-muted">
              …
            </span>
          )}
        </div>
        <button
          onClick={onRide}
          className="shrink-0 bg-mint text-ink font-semibold font-mono px-7 rounded-lg hover:bg-green transition-colors disabled:opacity-40"
          disabled={shown.length === 0}
        >
          Ride
        </button>
      </section>

      {/* tracks */}
      <section>
        <div className="text-[11px] font-mono uppercase tracking-[0.3em] text-muted mb-4">
          {heading}
        </div>
        {loading && shown.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="h-[168px] rounded-xl border border-line bg-panel/40 animate-pulse"
              />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <div className="text-center text-muted font-mono text-sm py-16">
            {searching ? 'searching…' : 'no rideable markets found — try another search.'}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {shown.map((item) => (
              <TrackCard
                key={item.track.conditionId}
                item={item}
                onPlay={onPlay}
              />
            ))}
          </div>
        )}
      </section>

      <footer className="text-center text-[11px] font-mono text-muted/70 pt-16">
        polyrider · terrain generated live from polymarket probability history
      </footer>
    </div>
  )
}
