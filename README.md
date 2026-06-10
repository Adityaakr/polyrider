# 🏍️ PolyRider

**Motocross meets prediction markets.** Ride a physics dirt bike across the
probability-history chart of *any* Polymarket prediction market. The chart line
*is* the terrain.

Inspired by STONKRIDER — but instead of stock charts, you ride live Polymarket
odds.

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # production build → dist/
```

No API keys, no backend. Polymarket's Gamma and CLOB APIs both send
`access-control-allow-origin: *`, so the browser fetches market data directly.

## How it works

1. **Pick a track** — the landing page pulls trending Polymarket markets (ranked
   by probability *volatility* so the terrain is fun) and lets you search any
   market.
2. **Terrain** — the chosen market's "Yes" probability history is fetched from
   the CLOB `prices-history` endpoint, normalized, **resampled** (so sparse/spiky
   series become gentle, longer, rideable hills), smoothed, and slope-clamped.
3. **Ride** — a two-wheel bike (Matter.js: chassis + wheels + suspension
   constraints) rolls over a static ground built from sloped plank segments.
   Score points for distance, airtime, and flips. Don't faceplant.

### Controls

| Key | Action |
|-----|--------|
| `↑` / `W` | gas |
| `←` / `A` | wheelie (lean back) |
| `→` / `D` | nose dive (lean forward) |
| `Space` | jump |
| `R` | reset to start |
| `Esc` | back to tracks |

## Stack

- **Vite + React + TypeScript**
- **Matter.js** — 2D physics
- **Tailwind v4** — styling
- Custom `<canvas>` renderer (neon terrain, particles, parallax grid)

## Layout

```
src/
├── lib/
│   ├── polymarket.ts   # Gamma + CLOB client (search, trending, price history)
│   ├── terrain.ts      # price history → rideable terrain + difficulty rating
│   └── stats.ts        # localStorage ride/crash stats
├── game/
│   ├── engine.ts       # Matter.js world, bike, camera, scoring, rendering
│   └── audio.ts        # WebAudio engine hum + blips
└── components/
    ├── Landing.tsx     # hero, search, trending track grid
    ├── GameScreen.tsx  # canvas + HUD + minimap
    └── Sparkline.tsx   # track-card charts
```

Market data via [Polymarket](https://polymarket.com).
