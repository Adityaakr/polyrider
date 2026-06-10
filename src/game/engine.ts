import Matter from 'matter-js'
import { buildTerrain, SEG, type Terrain } from '../lib/terrain'
import type { PricePoint } from '../lib/polymarket'
import { GameAudio } from './audio'

const { Engine, World, Bodies, Body, Composite, Constraint, Events } = Matter

export interface GameState {
  points: number
  distance: number // "blocks" traveled
  timeMs: number
  airborne: boolean
  speed: number // km/h-ish, for HUD flavor
  crashed: boolean
  finished: boolean
  flips: number
  crashes: number
  progress: number // 0..1 along the track
  toast: string | null
  outcome: Outcome // which chart we're riding
}

export type Outcome = 'yes' | 'no'

type Keys = {
  gas: boolean
  wheelie: boolean
  nose: boolean
  jump: boolean
}

type Particle = {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  max: number
  color: string
  size: number
}

const WHEEL_R = 15
const WHEEL_BASE = 46 // distance between axles
const TORQUE = 0.11 // rear-wheel drive (climbing power)
const MAX_WHEEL_AV = 1.6 // wheelspin cap (allows momentum into hills)
const LEAN = 0.16 // air-control torque
const JUMP_FORCE = 0.085

export class GameEngine {
  private engine: Matter.Engine
  private world: Matter.World
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D
  private terrains: Record<Outcome, Terrain>
  private active: Outcome
  private terrain: Terrain // alias for terrains[active]
  private ground!: Matter.Composite
  private audio = new GameAudio()

  private rear!: Matter.Body
  private front!: Matter.Body
  private chassis!: Matter.Body
  private bike!: Matter.Composite

  private keys: Keys = { gas: false, wheelie: false, nose: false, jump: false }
  private groundContacts = new Set<number>() // wheel ids currently touching ground
  private chassisDown = 0 // contact count: chassis touching terrain
  private badContactMs = 0 // time spent tilted while frame drags ground

  private raf = 0
  private lastT = 0
  private running = false
  private started = false // timer started on first throttle

  private camX = 0
  private camY = 0
  private scale = 1
  private particles: Particle[] = []

  private state: GameState = {
    points: 0,
    distance: 0,
    timeMs: 0,
    airborne: false,
    speed: 0,
    crashed: false,
    finished: false,
    flips: 0,
    crashes: 0,
    progress: 0,
    toast: null,
    outcome: 'yes',
  }

  private maxX = 0
  private airAccum = 0 // rotation accumulated while airborne
  private airTime = 0
  private crashAt = 0
  private jumpCooldown = 0
  private toastUntil = 0

  onState?: (s: GameState) => void

  constructor(
    canvas: HTMLCanvasElement,
    histories: Record<Outcome, PricePoint[]>,
    active: Outcome = 'yes',
  ) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')!
    this.terrains = {
      yes: buildTerrain(histories.yes),
      no: buildTerrain(histories.no),
    }
    this.active = active
    this.terrain = this.terrains[active]
    this.state.outcome = active
    this.engine = Engine.create()
    this.engine.gravity.y = 1.1
    this.world = this.engine.world

    this.ground = Composite.create({ label: 'ground' })
    World.add(this.world, this.ground)
    this.buildGround()
    this.buildBike()
    this.bindCollisions()
  }

  getTerrain() {
    return this.terrain
  }

  getActive() {
    return this.active
  }

  getGhostTerrain() {
    return this.terrains[this.active === 'yes' ? 'no' : 'yes']
  }

  /** Hop to the other outcome's chart, keeping horizontal progress. */
  switchOutcome() {
    if (this.state.crashed) return
    this.active = this.active === 'yes' ? 'no' : 'yes'
    this.terrain = this.terrains[this.active]
    this.state.outcome = this.active
    this.rebuildGround()
    // place the bike on the new terrain at the same x (clamped to track)
    const x = Math.min(
      this.terrain.finishX,
      Math.max(this.terrain.startX, this.chassis.position.x),
    )
    this.placeBike(x)
    this.flash(`RIDING ${this.active.toUpperCase()}`)
    this.burst(x, this.chassis.position.y, '#5eead4', 16)
  }

  // ---- world construction -------------------------------------------------

  private groundYAt(x: number): number {
    const pts = this.terrain.points
    if (x <= pts[0].x) return pts[0].y
    const i = Math.min(pts.length - 1, Math.max(1, Math.floor(x / SEG)))
    const a = pts[i - 1]
    const b = pts[i] ?? a
    const t = b.x === a.x ? 0 : (x - a.x) / (b.x - a.x)
    return a.y + (b.y - a.y) * t
  }

  /** Angle of the terrain under x (radians, matches chassis.angle convention).
   *  Uphill-to-the-right is negative (nose-up). */
  private groundSlopeAt(x: number): number {
    const d = WHEEL_BASE / 2
    const y1 = this.groundYAt(x - d)
    const y2 = this.groundYAt(x + d)
    return Math.atan2(y2 - y1, 2 * d)
  }

  private buildGround() {
    const pts = this.terrain.points
    const T = 60 // plank thickness
    const planks: Matter.Body[] = []
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      const dx = b.x - a.x
      const dy = b.y - a.y
      const len = Math.hypot(dx, dy) || 1
      const angle = Math.atan2(dy, dx)
      // downward normal
      let nx = -dy / len
      let ny = dx / len
      if (ny < 0) {
        nx = -nx
        ny = -ny
      }
      const cx = (a.x + b.x) / 2 + nx * (T / 2)
      const cy = (a.y + b.y) / 2 + ny * (T / 2)
      planks.push(
        Bodies.rectangle(cx, cy, len + 2, T, {
          isStatic: true,
          angle,
          friction: 1,
          label: 'terrain',
          render: { visible: false },
        }),
      )
    }
    // left wall so you can't reverse off the world
    planks.push(
      Bodies.rectangle(-30, 0, 60, 6000, { isStatic: true, label: 'wall' }),
    )
    Composite.add(this.ground, planks)
  }

  private rebuildGround() {
    Composite.clear(this.ground, false, true)
    this.groundContacts.clear()
    this.chassisDown = 0
    this.buildGround()
  }

  /** Reposition the whole bike onto the ground at world-x, at rest. */
  private placeBike(x: number) {
    const y = this.groundYAt(x) - 60
    Body.setPosition(this.chassis, { x, y })
    Body.setAngle(this.chassis, 0)
    Body.setVelocity(this.chassis, { x: 0, y: 0 })
    Body.setAngularVelocity(this.chassis, 0)
    Body.setPosition(this.rear, { x: x - WHEEL_BASE / 2, y: y + 16 })
    Body.setPosition(this.front, { x: x + WHEEL_BASE / 2, y: y + 16 })
    for (const w of [this.rear, this.front]) {
      Body.setVelocity(w, { x: 0, y: 0 })
      Body.setAngularVelocity(w, 0)
      Body.setAngle(w, 0)
    }
    if (x > this.maxX) this.maxX = x
  }

  private buildBike() {
    const x = this.terrain.startX
    const y = this.groundYAt(x) - 60
    const group = Body.nextGroup(true)

    this.chassis = Bodies.rectangle(x, y, WHEEL_BASE + 8, 12, {
      collisionFilter: { group },
      density: 0.0016,
      friction: 0.4,
      chamfer: { radius: 4 },
      label: 'chassis',
    })
    this.rear = Bodies.circle(x - WHEEL_BASE / 2, y + 16, WHEEL_R, {
      collisionFilter: { group },
      density: 0.0014,
      friction: 1,
      frictionStatic: 4,
      label: 'wheel',
    })
    this.front = Bodies.circle(x + WHEEL_BASE / 2, y + 16, WHEEL_R, {
      collisionFilter: { group },
      density: 0.0011,
      friction: 1,
      frictionStatic: 4,
      label: 'wheel',
    })

    const axel = (wheel: Matter.Body, ox: number) =>
      Constraint.create({
        bodyA: this.chassis,
        pointA: { x: ox, y: 14 },
        bodyB: wheel,
        stiffness: 0.65,
        damping: 0.2,
        length: 6,
      })

    this.bike = Composite.create({ label: 'bike' })
    Composite.add(this.bike, [
      this.chassis,
      this.rear,
      this.front,
      axel(this.rear, -WHEEL_BASE / 2),
      axel(this.front, WHEEL_BASE / 2),
    ])
    World.add(this.world, this.bike)
    this.maxX = x
  }

  private bindCollisions() {
    Events.on(this.engine, 'collisionStart', (e) => {
      for (const pair of e.pairs) {
        const wheel = this.wheelOf(pair)
        if (wheel) this.groundContacts.add(wheel.id)
        if (this.isChassisTerrain(pair)) this.chassisDown++
      }
    })
    Events.on(this.engine, 'collisionEnd', (e) => {
      for (const pair of e.pairs) {
        const wheel = this.wheelOf(pair)
        if (wheel) this.groundContacts.delete(wheel.id)
        if (this.isChassisTerrain(pair)) {
          this.chassisDown = Math.max(0, this.chassisDown - 1)
        }
      }
    })
  }

  private wheelOf(pair: Matter.Pair): Matter.Body | null {
    const { bodyA, bodyB } = pair
    if (bodyA.label === 'wheel' && bodyB.label === 'terrain') return bodyA
    if (bodyB.label === 'wheel' && bodyA.label === 'terrain') return bodyB
    return null
  }

  private isChassisTerrain(pair: Matter.Pair): boolean {
    return (
      (pair.bodyA.label === 'chassis' && pair.bodyB.label === 'terrain') ||
      (pair.bodyB.label === 'chassis' && pair.bodyA.label === 'terrain')
    )
  }

  // ---- input --------------------------------------------------------------

  setKey(k: keyof Keys, v: boolean) {
    if (k === 'gas' && v) this.started = true
    if (k === 'jump' && v) this.tryJump()
    this.keys[k] = v
  }

  private tryJump() {
    if (this.state.crashed || this.state.finished) return
    if (this.jumpCooldown > 0 || this.groundContacts.size === 0) return
    this.jumpCooldown = 0.4
    for (const b of [this.chassis, this.rear, this.front]) {
      Body.applyForce(b, b.position, { x: 0, y: -JUMP_FORCE * b.mass * 12 })
    }
    this.audio.jump()
  }

  reset() {
    this.maxX = this.terrain.startX
    this.placeBike(this.terrain.startX)
    this.state.crashed = false
    this.state.finished = false
    this.state.points = 0
    this.state.distance = 0
    this.state.flips = 0
    this.state.timeMs = 0
    this.airAccum = 0
    this.airTime = 0
    this.badContactMs = 0
    this.chassisDown = 0
    this.maxX = this.terrain.startX
    this.started = false
    this.particles = []
  }

  setMuted(m: boolean) {
    this.audio.setMuted(m)
  }

  // ---- loop ---------------------------------------------------------------

  start() {
    if (this.running) return
    this.running = true
    this.lastT = performance.now()
    this.scale = this.computeScale()
    this.camX = this.chassis.position.x
    this.camY = this.chassis.position.y
    const loop = (t: number) => {
      if (!this.running) return
      const dt = Math.min(0.033, (t - this.lastT) / 1000)
      this.lastT = t
      this.update(dt)
      this.render()
      this.raf = requestAnimationFrame(loop)
    }
    this.raf = requestAnimationFrame(loop)
  }

  destroy() {
    this.running = false
    cancelAnimationFrame(this.raf)
    Events.off(this.engine, undefined as never, undefined as never)
    World.clear(this.world, false)
    Engine.clear(this.engine)
  }

  private computeScale() {
    // Show ~1180 world px across the canvas width.
    return this.canvas.clientWidth / 1180
  }

  private update(dt: number) {
    if (this.jumpCooldown > 0) this.jumpCooldown -= dt

    const grounded = this.groundContacts.size > 0
    this.state.airborne = !grounded

    if (!this.state.crashed && !this.state.finished) {
      // drive
      if (this.keys.gas) {
        this.started = true
        if (Math.abs(this.rear.angularVelocity) < MAX_WHEEL_AV) {
          this.rear.torque += TORQUE
        }
        // anti-stall grunt: when crawling under power (e.g. grinding up a
        // steep climb from near standstill), add extra torque so the bike can
        // never get permanently stuck. Fades out once it's moving.
        if (grounded && Math.abs(this.chassis.velocity.x) < 0.6) {
          this.rear.torque += TORQUE * 0.9
        }
      }
      // air control / weight shift
      if (this.keys.wheelie) this.chassis.torque -= LEAN
      if (this.keys.nose) this.chassis.torque += LEAN

      // timer
      if (this.started) this.state.timeMs += dt * 1000

      // flips while airborne
      if (!grounded) {
        this.airAccum += this.chassis.angularVelocity
        this.airTime += dt
        if (Math.abs(this.airAccum) >= Math.PI * 2) {
          this.airAccum -= Math.sign(this.airAccum) * Math.PI * 2
          this.state.flips++
          this.state.points += 250
          this.flash('FLIP +250')
          this.audio.flip()
          this.burst(this.chassis.position.x, this.chassis.position.y, '#5eead4', 14)
        }
      } else {
        if (this.airTime > 0.6) {
          const bonus = Math.round(this.airTime * 60)
          this.state.points += bonus
          if (bonus > 40) this.flash(`AIR +${bonus}`)
        }
        this.airAccum = 0
        this.airTime = 0
        // auto-balance: when grounded and not actively leaning, align the
        // frame to the GROUND SLOPE (not horizontal). This holds the correct
        // nose-up posture on climbs / nose-down on descents, so we can run
        // high torque for hill-climbing without looping over on the flats.
        if (!this.keys.wheelie && !this.keys.nose) {
          const slope = this.groundSlopeAt(this.chassis.position.x)
          const err = this.normAngle(slope - this.chassis.angle)
          Body.setAngularVelocity(
            this.chassis,
            this.chassis.angularVelocity * 0.8 + err * 5 * 0.2,
          )
        }
      }
    }

    Engine.update(this.engine, dt * 1000)

    // forgiving crash: only when the frame drags the ground while heavily
    // tilted for a moment, or when fully inverted. Scrapes recover fast.
    if (!this.state.crashed && !this.state.finished) {
      const tilt = Math.abs(this.normAngle(this.chassis.angle))
      if (this.chassisDown > 0 && tilt > 1.3) {
        this.badContactMs += dt * 1000
      } else {
        this.badContactMs = Math.max(0, this.badContactMs - dt * 2200)
      }
      if (this.badContactMs > 480 || (this.chassisDown > 0 && tilt > 2.6)) {
        this.crash()
      }
    }

    // distance / points / progress
    const x = this.chassis.position.x
    if (x > this.maxX) {
      const gained = Math.floor((x - this.maxX) / SEG)
      if (gained > 0) {
        this.state.points += gained
        this.maxX = x
      }
    }
    this.state.distance = Math.max(
      0,
      Math.floor((this.maxX - this.terrain.startX) / SEG),
    )
    this.state.progress = Math.min(
      1,
      Math.max(0, (x - this.terrain.startX) / (this.terrain.finishX - this.terrain.startX)),
    )
    this.state.speed = Math.round(Math.abs(this.chassis.velocity.x) * 3.6)

    // engine sound
    this.audio.engine(
      this.keys.gas && !this.state.crashed ? 1 : 0,
      this.rear.angularVelocity * 10,
    )

    // dust under driven rear wheel
    if (this.keys.gas && grounded && Math.abs(this.rear.angularVelocity) > 0.2) {
      this.burst(this.rear.position.x - 6, this.rear.position.y + 8, '#3a4a59', 2, 0.4)
    }

    // finish
    if (!this.state.finished && x >= this.terrain.finishX) {
      this.state.finished = true
      this.flash('FINISH!')
      this.burst(x, this.chassis.position.y, '#34d399', 40)
    }

    // fell into the pit
    if (this.chassis.position.y > this.terrain.worldBottom - 200) this.crash()

    // crash auto-reset
    if (this.state.crashed && performance.now() - this.crashAt > 1100) {
      this.state.crashes++
      this.reset()
    }

    this.updateParticles(dt)
    this.updateCamera(dt)

    if (this.toastUntil && performance.now() > this.toastUntil) {
      this.state.toast = null
      this.toastUntil = 0
    }

    this.onState?.({ ...this.state })
  }

  private crash() {
    if (this.state.crashed || this.state.finished) return
    this.state.crashed = true
    this.crashAt = performance.now()
    this.flash('CRASHED', 1100)
    this.burst(this.chassis.position.x, this.chassis.position.y, '#f87171', 30, 1.4)
    this.audio.crash()
  }

  private flash(msg: string, ms = 900) {
    this.state.toast = msg
    this.toastUntil = performance.now() + ms
  }

  private normAngle(a: number): number {
    let x = a % (Math.PI * 2)
    if (x > Math.PI) x -= Math.PI * 2
    if (x < -Math.PI) x += Math.PI * 2
    return x
  }

  private updateCamera(dt: number) {
    const lead = this.chassis.velocity.x * 16
    const targetX = this.chassis.position.x + lead
    const targetY = this.chassis.position.y - 40
    const k = 1 - Math.pow(0.0001, dt) // smooth follow
    this.camX += (targetX - this.camX) * k
    this.camY += (targetY - this.camY) * k
  }

  // ---- particles ----------------------------------------------------------

  private burst(x: number, y: number, color: string, n: number, power = 1) {
    if (this.particles.length > 160) return
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2
      const s = (1 + Math.random() * 4) * power
      this.particles.push({
        x,
        y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s - 1,
        life: 0,
        max: 0.5 + Math.random() * 0.7,
        color,
        size: 1.5 + Math.random() * 2.5,
      })
    }
  }

  private updateParticles(dt: number) {
    for (const p of this.particles) {
      p.life += dt
      p.x += p.vx
      p.y += p.vy
      p.vy += 0.25
      p.vx *= 0.98
    }
    this.particles = this.particles.filter((p) => p.life < p.max)
  }

  // ---- rendering ----------------------------------------------------------

  private toScreen(x: number, y: number): [number, number] {
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    return [
      (x - this.camX) * this.scale + w * 0.38,
      (y - this.camY) * this.scale + h * 0.52,
    ]
  }

  private render() {
    const ctx = this.ctx
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    // cap device-pixel-ratio: retina (2x+) quadruples fill cost for no
    // meaningful gain on a neon line game.
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    if (this.canvas.width !== Math.round(w * dpr)) {
      this.canvas.width = Math.round(w * dpr)
      this.canvas.height = Math.round(h * dpr)
      this.scale = this.computeScale()
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // backdrop
    const g = ctx.createLinearGradient(0, 0, 0, h)
    g.addColorStop(0, '#0a0f17')
    g.addColorStop(1, '#070a0f')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)
    this.drawGrid(w, h)
    this.drawGhostTerrain()
    this.drawTerrain(h)
    this.drawFinishStart()
    this.drawParticles()
    this.drawBike()
  }

  /** Visible point index range for a terrain, given the camera. */
  private visibleRange(t: Terrain): [number, number] {
    const w = this.canvas.clientWidth
    const left = this.camX - (w * 0.38) / this.scale - SEG * 2
    const right = this.camX + (w * 0.62) / this.scale + SEG * 2
    const n = t.points.length - 1
    const i0 = Math.max(0, Math.min(n, Math.floor(left / SEG)))
    const i1 = Math.max(0, Math.min(n, Math.ceil(right / SEG)))
    return [i0, i1]
  }

  private drawGrid(w: number, h: number) {
    const ctx = this.ctx
    const step = 90 * this.scale
    const ox = (-this.camX * this.scale + w * 0.38) % step
    const oy = (-this.camY * this.scale + h * 0.52) % step
    ctx.strokeStyle = 'rgba(94,234,212,0.04)'
    ctx.lineWidth = 1
    ctx.beginPath()
    for (let x = ox; x < w; x += step) {
      ctx.moveTo(x, 0)
      ctx.lineTo(x, h)
    }
    for (let y = oy; y < h; y += step) {
      ctx.moveTo(0, y)
      ctx.lineTo(w, y)
    }
    ctx.stroke()
  }

  /** The inactive outcome's chart, drawn as a dim reference "ghost". */
  private drawGhostTerrain() {
    const t = this.terrains[this.active === 'yes' ? 'no' : 'yes']
    const pts = t.points
    const [i0, i1] = this.visibleRange(t)
    if (i1 <= i0) return
    const ctx = this.ctx
    ctx.beginPath()
    let [sx, sy] = this.toScreen(pts[i0].x, pts[i0].y)
    ctx.moveTo(sx, sy)
    for (let i = i0 + 1; i <= i1; i++) {
      ;[sx, sy] = this.toScreen(pts[i].x, pts[i].y)
      ctx.lineTo(sx, sy)
    }
    ctx.strokeStyle = 'rgba(248,113,113,0.28)'
    ctx.lineWidth = 1.5
    ctx.setLineDash([5, 5])
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.setLineDash([])
  }

  private drawTerrain(h: number) {
    const ctx = this.ctx
    const pts = this.terrain.points
    const [i0, i1] = this.visibleRange(this.terrain)
    if (i1 <= i0) return

    // fill under the visible slice
    ctx.beginPath()
    let [sx, sy] = this.toScreen(pts[i0].x, pts[i0].y)
    ctx.moveTo(sx, sy)
    for (let i = i0 + 1; i <= i1; i++) {
      ;[sx, sy] = this.toScreen(pts[i].x, pts[i].y)
      ctx.lineTo(sx, sy)
    }
    const [lx] = this.toScreen(pts[i1].x, pts[i1].y)
    const [fx] = this.toScreen(pts[i0].x, pts[i0].y)
    ctx.lineTo(lx, h + 40)
    ctx.lineTo(fx, h + 40)
    ctx.closePath()
    const fill = ctx.createLinearGradient(0, 0, 0, h)
    fill.addColorStop(0, 'rgba(45,212,191,0.16)')
    fill.addColorStop(0.5, 'rgba(45,212,191,0.04)')
    fill.addColorStop(1, 'rgba(45,212,191,0)')
    ctx.fillStyle = fill
    ctx.fill()

    // top line: build the path once, stroke twice (wide faint + crisp) for a
    // cheap glow — far cheaper than per-frame shadowBlur.
    ctx.beginPath()
    ;[sx, sy] = this.toScreen(pts[i0].x, pts[i0].y)
    ctx.moveTo(sx, sy)
    for (let i = i0 + 1; i <= i1; i++) {
      ;[sx, sy] = this.toScreen(pts[i].x, pts[i].y)
      ctx.lineTo(sx, sy)
    }
    ctx.lineJoin = 'round'
    ctx.strokeStyle = 'rgba(94,234,212,0.14)'
    ctx.lineWidth = 7
    ctx.stroke()
    ctx.strokeStyle = '#5eead4'
    ctx.lineWidth = 2.5
    ctx.stroke()
  }

  private drawFinishStart() {
    const ctx = this.ctx
    const drawFlag = (worldX: number, color: string) => {
      const top = this.groundYAt(worldX)
      const [x, y] = this.toScreen(worldX, top)
      ctx.strokeStyle = color
      ctx.globalAlpha = 0.5
      ctx.setLineDash([6, 6])
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x, y - 140 * this.scale)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.globalAlpha = 1
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(x, y - 140 * this.scale)
      ctx.lineTo(x + 22 * this.scale, y - 130 * this.scale)
      ctx.lineTo(x, y - 120 * this.scale)
      ctx.closePath()
      ctx.fill()
    }
    drawFlag(this.terrain.finishX, '#34d399')
  }

  private drawParticles() {
    const ctx = this.ctx
    for (const p of this.particles) {
      const [x, y] = this.toScreen(p.x, p.y)
      ctx.globalAlpha = Math.max(0, 1 - p.life / p.max)
      ctx.fillStyle = p.color
      ctx.beginPath()
      ctx.arc(x, y, p.size * this.scale, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  private drawBike() {
    const ctx = this.ctx
    const s = this.scale
    const drawWheel = (b: Matter.Body) => {
      const [x, y] = this.toScreen(b.position.x, b.position.y)
      ctx.save()
      ctx.translate(x, y)
      ctx.rotate(b.angle)
      ctx.strokeStyle = '#cdd8e2'
      ctx.lineWidth = 2.5 * s
      ctx.beginPath()
      ctx.arc(0, 0, WHEEL_R * s, 0, Math.PI * 2)
      ctx.stroke()
      // hub + spokes (show spin)
      ctx.strokeStyle = 'rgba(205,216,226,0.5)'
      ctx.lineWidth = 1.4 * s
      ctx.beginPath()
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2
        ctx.moveTo(0, 0)
        ctx.lineTo(Math.cos(a) * WHEEL_R * s, Math.sin(a) * WHEEL_R * s)
      }
      ctx.stroke()
      ctx.restore()
    }
    drawWheel(this.rear)
    drawWheel(this.front)

    // frame
    const [rx, ry] = this.toScreen(this.rear.position.x, this.rear.position.y)
    const [fx, fy] = this.toScreen(this.front.position.x, this.front.position.y)
    const [cx, cy] = this.toScreen(this.chassis.position.x, this.chassis.position.y)
    ctx.strokeStyle = this.state.crashed ? '#f87171' : '#34d399'
    ctx.lineWidth = 3 * s
    ctx.lineJoin = 'round'
    ctx.beginPath()
    ctx.moveTo(rx, ry)
    ctx.lineTo(cx, cy)
    ctx.lineTo(fx, fy)
    ctx.stroke()

    // rider (simple leaning figure on the chassis)
    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(this.chassis.angle)
    ctx.strokeStyle = this.state.crashed ? '#f87171' : '#f4f7fa'
    ctx.lineWidth = 3 * s
    ctx.lineCap = 'round'
    const u = s
    ctx.beginPath()
    // torso
    ctx.moveTo(-2 * u, -2 * u)
    ctx.lineTo(-10 * u, -18 * u)
    // head
    ctx.stroke()
    ctx.fillStyle = '#f87171'
    ctx.beginPath()
    ctx.arc(-12 * u, -22 * u, 4 * u, 0, Math.PI * 2)
    ctx.fill()
    // arms to handlebar
    ctx.strokeStyle = this.state.crashed ? '#f87171' : '#cdd8e2'
    ctx.beginPath()
    ctx.moveTo(-9 * u, -16 * u)
    ctx.lineTo(14 * u, -6 * u)
    // legs
    ctx.moveTo(-4 * u, -3 * u)
    ctx.lineTo(6 * u, 6 * u)
    ctx.stroke()
    ctx.restore()
  }
}
