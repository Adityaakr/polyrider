interface Props {
  data: number[]
  color: string
  width?: number
  height?: number
}

/** Minimal inline sparkline for the track cards. */
export function Sparkline({ data, color, width = 220, height = 70 }: Props) {
  if (data.length < 2) {
    return <div style={{ width, height }} />
  }
  const min = Math.min(...data)
  const max = Math.max(...data)
  const range = Math.max(max - min, 1e-6)
  const stepX = width / (data.length - 1)
  const pad = 6
  const usable = height - pad * 2
  const pts = data.map((v, i) => {
    const x = i * stepX
    const y = pad + (1 - (v - min) / range) * usable
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const path = `M ${pts.join(' L ')}`
  const areaPath = `${path} L ${width},${height} L 0,${height} Z`
  const gid = `spark-${color.replace('#', '')}`

  return (
    <svg
      width="100%"
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity="0.28" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gid})`} />
      <path
        d={path}
        fill="none"
        stroke={color}
        strokeWidth="2"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  )
}
