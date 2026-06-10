// Tiny WebAudio engine: a throttle-tracking hum + jump/crash/flip blips.
// Lazily created on first use (after a user gesture) and fully mutable.
export class GameAudio {
  private ctx: AudioContext | null = null
  private hum: OscillatorNode | null = null
  private humGain: GainNode | null = null
  muted = true

  private ensure() {
    if (this.ctx) return
    const AC =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext
    this.ctx = new AC()
    this.hum = this.ctx.createOscillator()
    this.humGain = this.ctx.createGain()
    this.hum.type = 'sawtooth'
    this.hum.frequency.value = 60
    this.humGain.gain.value = 0
    this.hum.connect(this.humGain).connect(this.ctx.destination)
    this.hum.start()
  }

  setMuted(m: boolean) {
    this.muted = m
    if (!m) this.ensure()
    if (m && this.humGain) this.humGain.gain.value = 0
  }

  /** throttle 0..1, wheelSpeed for pitch */
  engine(throttle: number, speed: number) {
    if (this.muted || !this.ctx || !this.hum || !this.humGain) return
    const f = 55 + Math.min(Math.abs(speed), 30) * 7
    this.hum.frequency.setTargetAtTime(f, this.ctx.currentTime, 0.05)
    this.humGain.gain.setTargetAtTime(throttle * 0.05, this.ctx.currentTime, 0.05)
  }

  private blip(freq: number, dur: number, type: OscillatorType, vol = 0.12) {
    if (this.muted || !this.ctx) return
    const o = this.ctx.createOscillator()
    const g = this.ctx.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, this.ctx.currentTime)
    o.frequency.exponentialRampToValueAtTime(
      freq * 0.5,
      this.ctx.currentTime + dur,
    )
    g.gain.setValueAtTime(vol, this.ctx.currentTime)
    g.gain.exponentialRampToValueAtTime(0.0001, this.ctx.currentTime + dur)
    o.connect(g).connect(this.ctx.destination)
    o.start()
    o.stop(this.ctx.currentTime + dur)
  }

  jump() {
    this.blip(420, 0.18, 'square', 0.08)
  }
  flip() {
    this.blip(700, 0.22, 'triangle', 0.1)
  }
  crash() {
    if (this.muted || !this.ctx) return
    const o = this.ctx.createOscillator()
    const g = this.ctx.createGain()
    o.type = 'sawtooth'
    o.frequency.setValueAtTime(180, this.ctx.currentTime)
    o.frequency.exponentialRampToValueAtTime(40, this.ctx.currentTime + 0.4)
    g.gain.setValueAtTime(0.18, this.ctx.currentTime)
    g.gain.exponentialRampToValueAtTime(0.0001, this.ctx.currentTime + 0.4)
    o.connect(g).connect(this.ctx.destination)
    o.start()
    o.stop(this.ctx.currentTime + 0.4)
  }
}
