import { useEffect, useState } from 'react'
import { Landing } from './components/Landing'
import { GameScreen } from './components/GameScreen'
import { getTrackByConditionId, type Track } from './lib/polymarket'

type Route = { name: 'home' } | { name: 'game'; track: Track }

export default function App() {
  const [route, setRoute] = useState<Route>({ name: 'home' })

  // Deep link: #play=<conditionId> loads straight into a track.
  useEffect(() => {
    const m = window.location.hash.match(/play=([^&]+)/)
    if (!m) return
    let alive = true
    getTrackByConditionId(decodeURIComponent(m[1])).then((t) => {
      if (alive && t) setRoute({ name: 'game', track: t })
    })
    return () => {
      alive = false
    }
  }, [])

  const play = (track: Track) => {
    window.location.hash = `play=${encodeURIComponent(track.conditionId)}`
    setRoute({ name: 'game', track })
  }

  const back = () => {
    window.location.hash = ''
    setRoute({ name: 'home' })
  }

  if (route.name === 'game') {
    return <GameScreen track={route.track} onBack={back} />
  }
  return <Landing onPlay={play} />
}
