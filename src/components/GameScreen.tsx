import { useEffect, useRef, useState } from 'react'
import { getPriceHistory, type Track } from '../lib/polymarket'
import { GameEngine, type GameState } from '../game/engine'
import { recordRide } from '../lib/stats'

function fmtTime(ms: number): string {
  const total = ms / 1000
  const m = Math.floor(total / 60)
  const s = (total % 60).toFixed(1).padStart(4, '0')
  return `${m}:${s}`
}

function horizon(firstT: number, lastT: number): string {
  const days = Math.max(1, Math.round((lastT - firstT) / 86400))
  if (days >= 360) return `${Math.round(days / 365)}Y`
  if (days >= 60) return `${Math.round(days / 30)}M`
  if (days >= 14) return `${Math.round(days / 7)}W`
  return `${days}D`
}

const KEY_MAP: Record<string, 'gas' | 'wheelie' | 'nose' | 'jump'> = {
  ArrowUp: 'gas',
  KeyW: 'gas',
  ArrowLeft: 'wheelie',
  KeyA: 'wheelie',
  ArrowRight: 'nose',
  KeyD: 'nose',
  Space: 'jump',
}

export function GameScreen({
  track,
  onBack,
}: {
  track: Track
  onBack: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const miniRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<GameEngine | null>(null)
  const lastEmit = useRef(0)
  const recorded = useRef(false)
  const latest = useRef<GameState | null>(null)

  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [hud, setHud] = useState<GameState | null>(null)
  const [span, setSpan] = useState('MAX')
  const [muted, setMuted] = useState(true)

  // boot
  useEffect(() => {
    let alive = true
    let engine: GameEngine | null = null
    ;(async () => {
      try {
        const [yes, noRaw] = await Promise.all([
          getPriceHistory(track.yesTokenId, 'max', 120),
          getPriceHistory(track.noTokenId, 'max', 120).catch(() => []),
        ])
        if (!alive) return
        if (yes.length < 4) {
          setStatus('error')
          return
        }
        // No should mirror Yes; derive it if the API gave us too little.
        const no =
          noRaw.length >= 4 ? noRaw : yes.map((p) => ({ t: p.t, p: 1 - p.p }))
        setSpan(horizon(yes[0].t, yes[yes.length - 1].t))
        const canvas = canvasRef.current!
        engine = new GameEngine(canvas, { yes, no }, 'yes')
        engineRef.current = engine
        engine.onState = (s) => {
          latest.current = s
          const now = performance.now()
          // throttle HUD to ~20fps
          if (now - lastEmit.current > 48 || s.crashed || s.finished) {
            lastEmit.current = now
            setHud(s)
            drawMini(s)
          }
        }
        engine.start()
        setStatus('ready')
      } catch {
        if (alive) setStatus('error')
      }
    })()
    return () => {
      alive = false
      if (!recorded.current && engine) {
        recordRide({
          crashes: latest.current?.crashes ?? 0,
          volume: track.volume,
        })
        recorded.current = true
      }
      engine?.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.yesTokenId])

  // keyboard
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'KeyR') {
        engineRef.current?.reset()
        return
      }
      if (e.code === 'KeyT' || e.code === 'Tab') {
        e.preventDefault()
        engineRef.current?.switchOutcome()
        return
      }
      if (e.code === 'Escape') {
        onBack()
        return
      }
      const k = KEY_MAP[e.code]
      if (k) {
        e.preventDefault()
        engineRef.current?.setKey(k, true)
      }
    }
    const up = (e: KeyboardEvent) => {
      const k = KEY_MAP[e.code]
      if (k) {
        e.preventDefault()
        engineRef.current?.setKey(k, false)
      }
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [onBack])

  function drawMini(s: GameState) {
    const c = miniRef.current
    const eng = engineRef.current
    if (!c || !eng) return
    const ctx = c.getContext('2d')!
    const dpr = window.devicePixelRatio || 1
    const w = c.clientWidth
    const h = c.clientHeight
    if (c.width !== w * dpr || c.height !== h * dpr) {
      c.width = w * dpr
      c.height = h * dpr
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const norm = eng.getTerrain().norm
    if (norm.length < 2) return
    const pad = 4
    const line = (vals: number[], stroke: string, lw: number, dash: number[]) => {
      ctx.beginPath()
      vals.forEach((n, i) => {
        const x = pad + (i / (vals.length - 1)) * (w - pad * 2)
        const y = pad + (1 - n) * (h - pad * 2)
        i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
      })
      ctx.strokeStyle = stroke
      ctx.lineWidth = lw
      ctx.setLineDash(dash)
      ctx.stroke()
      ctx.setLineDash([])
    }
    // ghost (inactive outcome) then active
    line(eng.getGhostTerrain().norm, 'rgba(248,113,113,0.4)', 1, [3, 3])
    line(norm, 'rgba(94,234,212,0.9)', 1.4, [])
    // marker
    const mi = s.progress * (norm.length - 1)
    const idx = Math.max(0, Math.min(norm.length - 1, Math.round(mi)))
    const mx = pad + (idx / (norm.length - 1)) * (w - pad * 2)
    const my = pad + (1 - norm[idx]) * (h - pad * 2)
    ctx.fillStyle = '#fbbf24'
    ctx.beginPath()
    ctx.arc(mx, my, 3, 0, Math.PI * 2)
    ctx.fill()
  }

  const toggleMute = () => {
    const next = !muted
    setMuted(next)
    engineRef.current?.setMuted(next)
  }

  return (
    <div className="fixed inset-0 bg-ink overflow-hidden select-none">
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />

      {/* top-left: market + stats */}
      <div className="absolute top-4 left-4 font-mono pointer-events-none">
        <button
          onClick={onBack}
          className="pointer-events-auto text-[11px] uppercase tracking-widest text-muted hover:text-mint transition-colors mb-2 block"
        >
          ‹ tracks
        </button>
        <div className="text-[12px] uppercase tracking-wide text-fg/90 max-w-[280px] truncate">
          {track.label} <span className="text-muted">· {span}</span>
        </div>
        <div className="mt-1.5 flex items-center gap-1.5 pointer-events-auto">
          {(['yes', 'no'] as const).map((o) => {
            const on = (hud?.outcome ?? 'yes') === o
            return (
              <button
                key={o}
                onClick={() => {
                  if (!on) engineRef.current?.switchOutcome()
                }}
                className={`font-mono text-[10px] uppercase tracking-wider px-2 py-0.5 rounded border transition-colors ${
                  on
                    ? o === 'yes'
                      ? 'border-mint/60 text-mint bg-mint/10'
                      : 'border-red/60 text-red bg-red/10'
                    : 'border-line text-muted hover:text-fg'
                }`}
              >
                {o}
              </button>
            )
          })}
          <span className="text-[10px] text-muted/70 ml-1">
            press <kbd className="text-fg">T</kbd> to switch
          </span>
        </div>
        <div className="mt-1.5 flex items-baseline gap-2">
          <span className="text-3xl text-mint leading-none">
            {hud?.points ?? 0}
          </span>
          <span className="text-[11px] text-muted">pts</span>
        </div>
        <div className="text-[11px] text-muted mt-1">
          Air:{' '}
          <span className={hud?.airborne ? 'text-amber' : 'text-green'}>
            {hud?.airborne ? 'airborne' : 'grounded'}
          </span>
          <span className="ml-3 text-muted">
            {hud?.speed ?? 0} <span className="opacity-60">km/h</span>
          </span>
        </div>
      </div>

      {/* center: timer */}
      <div className="absolute top-4 left-1/2 -translate-x-1/2 font-mono text-3xl text-fg tabular-nums pointer-events-none">
        {fmtTime(hud?.timeMs ?? 0)}
      </div>

      {/* top-right: minimap + sound */}
      <div className="absolute top-4 right-4 flex flex-col items-end gap-2">
        <canvas
          ref={miniRef}
          className="w-[160px] h-[54px] rounded-md border border-line bg-panel/70"
        />
        <button
          onClick={toggleMute}
          className="font-mono text-[11px] text-muted hover:text-mint transition-colors border border-line rounded-md px-2 py-1 bg-panel/70"
        >
          {muted ? '🔇 sound' : '🔊 sound'}
        </button>
      </div>

      {/* toast */}
      {hud?.toast && (
        <div
          className={`absolute top-1/3 left-1/2 -translate-x-1/2 font-mono text-2xl tracking-wide pointer-events-none ${
            hud.crashed ? 'text-red' : hud.finished ? 'text-green' : 'text-mint'
          }`}
          style={{ textShadow: '0 0 18px currentColor' }}
        >
          {hud.toast}
        </div>
      )}

      {/* finish banner */}
      {hud?.finished && (
        <div className="absolute inset-0 flex items-center justify-center bg-ink/60 backdrop-blur-sm">
          <div className="text-center font-mono">
            <div className="text-green text-sm uppercase tracking-[0.3em] mb-2">
              track cleared
            </div>
            <div className="text-5xl text-fg mb-1">{hud.points} pts</div>
            <div className="text-muted text-sm mb-6">
              {fmtTime(hud.timeMs)} · {hud.flips} flips · {hud.crashes} crashes
            </div>
            <div className="flex gap-3 justify-center pointer-events-auto">
              <button
                onClick={() => engineRef.current?.reset()}
                className="bg-mint text-ink font-semibold px-6 py-2 rounded-lg hover:bg-green transition-colors"
              >
                Ride again
              </button>
              <button
                onClick={onBack}
                className="border border-line text-fg px-6 py-2 rounded-lg hover:border-mint/50 transition-colors"
              >
                New track
              </button>
            </div>
          </div>
        </div>
      )}

      {/* controls legend */}
      <div className="absolute bottom-4 right-4 font-mono text-[10px] text-muted bg-panel/70 border border-line rounded-lg p-2.5 leading-relaxed pointer-events-none">
        <div className="grid grid-cols-2 gap-x-4 gap-y-1">
          <span>
            <kbd className="text-fg">↑</kbd> gas
          </span>
          <span>
            <kbd className="text-fg">←</kbd> wheelie
          </span>
          <span>
            <kbd className="text-fg">→</kbd> nose dive
          </span>
          <span>
            <kbd className="text-fg">space</kbd> jump
          </span>
          <span>
            <kbd className="text-fg">T</kbd> yes/no
          </span>
          <span>
            <kbd className="text-fg">R</kbd> reset
          </span>
          <span>
            <kbd className="text-fg">esc</kbd> back
          </span>
        </div>
      </div>

      {/* brand */}
      <div className="absolute bottom-4 left-1/2 -translate-x-1/2 font-mono text-[11px] text-muted/70 pointer-events-none">
        poly<span className="text-mint/70">rider</span>
      </div>

      {/* loading / error */}
      {status !== 'ready' && (
        <div className="absolute inset-0 flex items-center justify-center bg-ink">
          <div className="text-center font-mono">
            {status === 'loading' ? (
              <>
                <div className="text-mint text-sm uppercase tracking-[0.3em] pulse-glow">
                  building terrain…
                </div>
                <div className="text-muted text-xs mt-2">{track.label}</div>
              </>
            ) : (
              <>
                <div className="text-red text-sm uppercase tracking-[0.3em]">
                  not enough price history
                </div>
                <button
                  onClick={onBack}
                  className="mt-4 text-muted hover:text-mint text-xs underline"
                >
                  ‹ back to tracks
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
