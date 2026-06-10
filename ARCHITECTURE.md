# Architecture

PolyRider is a client-only SPA. There is no backend — Polymarket's Gamma and
CLOB APIs both send `access-control-allow-origin: *`, so the browser fetches
market data directly.

## Data flow

```
Polymarket APIs ──> lib/polymarket.ts ──> lib/terrain.ts ──> game/engine.ts ──> <canvas>
   (Gamma/CLOB)        (fetch + parse)      (terrain build)     (physics + render)
```

1. **`lib/polymarket.ts`** — typed client. `getTrending()` merges the
   `volume` and `volume24hr` orderings; `searchTracks()` flattens
   `public-search` events into markets; `getPriceHistory()` returns the
   `{t, p}` series for a token. Gamma returns some fields as JSON-encoded
   strings, so parsing is defensive.

2. **`lib/terrain.ts`** — turns a price series into rideable ground:
   normalize 0..1 → **resample** (sparse/spiky series become gentle, longer
   hills) → smooth → slope-clamp. `rateDifficulty()` scores volatility.

3. **`game/engine.ts`** — the core. A Matter.js world with:
   - a static ground built from sloped plank segments,
   - a two-wheel bike (chassis + wheels + suspension constraints),
   - slope-aware auto-balance + anti-stall grunt so any hill is climbable,
   - camera, scoring (distance/airtime/flips), crash detection,
   - a custom `<canvas>` renderer (culled terrain, cheap glow, particles),
   - dual Yes/No terrains the rider can switch between.

4. **`game/audio.ts`** — small WebAudio engine hum + jump/crash/flip blips.

## UI

- **`components/Landing.tsx`** — hero, search, trending track grid.
- **`components/GameScreen.tsx`** — canvas host + HUD + minimap; owns the
  keyboard loop and feeds input to the engine.
- **`components/Sparkline.tsx`** — inline chart for track cards.
- **`App.tsx`** — tiny state router with `#play=<conditionId>` deep links.

## Performance notes

- Terrain is **culled** to the visible x-range each frame.
- Glow is a double-stroke (no per-frame `shadowBlur`).
- Device-pixel-ratio is capped at 1.5.
- HUD React state is throttled to ~20 fps; the game loop runs at full rAF.
