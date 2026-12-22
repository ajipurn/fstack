export type SpringConfig = { omega: number; zeta?: number } | { stiffness: number; damping: number };

export type SpringOptions = SpringConfig & {
  /** The spring rests, and snaps onto its target, once it is within `eps` of it... */
  eps?: number;
  /** ...and moving slower than `restSpeed` (default `eps * 10`). */
  restSpeed?: number;
};

const DT = 1 / 240;

const coefficients = (config: SpringConfig): [k: number, c: number] =>
  "omega" in config ? [config.omega * config.omega, 2 * (config.zeta ?? 1) * config.omega] : [config.stiffness, config.damping];

export class Spring {
  v = 0;
  target: number;
  private k: number;
  private c: number;
  private readonly eps: number;
  private readonly restSpeed: number;
  x: number;
  constructor(
    x: number,
    options: SpringOptions,
  ) {
    this.x = x;
    this.target = x;
    [this.k, this.c] = coefficients(options);
    this.eps = options.eps ?? 0.001;
    this.restSpeed = options.restSpeed ?? this.eps * 10;
  }
  /** Changes the physics mid-flight; position, velocity and target carry over. */
  tune(config: SpringConfig) {
    [this.k, this.c] = coefficients(config);
  }
  snap(to = this.target) {
    this.x = this.target = to;
    this.v = 0;
  }
  /** Advances `dt` seconds (at most 64 ms, so a stalled tab resumes rather than jumps) in 240 Hz substeps. */
  step(dt: number) {
    for (let left = Math.min(dt, 0.064); left > 1e-9; left -= DT) {
      const h = Math.min(DT, left);
      this.v += (-this.k * (this.x - this.target) - this.c * this.v) * h;
      this.x += this.v * h;
    }
    if (this.resting) this.snap();
  }
  get resting() {
    return Math.abs(this.x - this.target) < this.eps && Math.abs(this.v) < this.restSpeed;
  }
}

/** A requestAnimationFrame loop that runs while `frame` returns true; `dt` is in seconds since the previous frame. */
export class Ticker {
  private raf = 0;
  private last = 0;
  private readonly frame: (dt: number, now: number) => boolean;
  constructor(frame: (dt: number, now: number) => boolean) {
    this.frame = frame;
  }
  get running() {
    return this.raf !== 0;
  }
  kick() {
    if (this.raf) return;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.run);
  }
  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
  private run = (now: number) => {
    const dt = Math.max(0, (now - this.last) / 1000);
    this.last = now;
    this.raf = 0;
    if (this.frame(dt, now)) this.raf = requestAnimationFrame(this.run);
  };
}

/** Closed-form step: offset `d0` and velocity `v0` after `t` seconds, exact for any frame length. */
export function springStep(d0: number, v0: number, config: SpringConfig, t: number): [d: number, v: number] {
  const w0 = "omega" in config ? config.omega : Math.sqrt(config.stiffness);
  const z = "omega" in config ? (config.zeta ?? 1) : config.damping / (2 * w0);
  if (z < 1) {
    const wd = w0 * Math.sqrt(1 - z * z);
    const e = Math.exp(-z * w0 * t);
    const B = (v0 + z * w0 * d0) / wd;
    const cos = Math.cos(wd * t);
    const sin = Math.sin(wd * t);
    return [e * (d0 * cos + B * sin), e * ((B * wd - z * w0 * d0) * cos - (d0 * wd + z * w0 * B) * sin)];
  }
  const s = Math.sqrt(Math.max(0, z * z - 1));
  const r1 = -w0 * (z - s);
  const r2 = -w0 * (z + s);
  if (r1 - r2 < 1e-6) {
    const e = Math.exp(-w0 * t);
    const B = v0 + w0 * d0;
    return [e * (d0 + B * t), e * (B - w0 * (d0 + B * t))];
  }
  const B = (v0 - r1 * d0) / (r2 - r1);
  const A = d0 - B;
  return [A * Math.exp(r1 * t) + B * Math.exp(r2 * t), A * r1 * Math.exp(r1 * t) + B * r2 * Math.exp(r2 * t)];
}

/** Like Motion, a move under 5 px settles to a finer threshold than a long one. */
const restFor = (travel: number) => (Math.abs(travel) < 5 ? { delta: 0.005, speed: 0.01 } : { delta: 0.5, speed: 2 });

/**
 * A spring solved in closed form, so a frame of any length lands exactly where the motion would be, and a retarget
 * keeps the velocity. It snaps onto its target once within the rest threshold for the distance it set out to travel.
 */
export class ExactSpring {
  v = 0;
  target: number;
  private rest = restFor(0);
  x: number;
  config: SpringConfig;
  constructor(
    x: number,
    config: SpringConfig,
  ) {
    this.x = x;
    this.config = config;
    this.target = x;
  }
  /** Sends the spring to `target`, switching to `config` when one is given. */
  set(target: number, config = this.config) {
    if (target !== this.target) this.rest = restFor(target - this.x);
    this.target = target;
    this.config = config;
  }
  snap(to = this.target) {
    this.x = this.target = to;
    this.v = 0;
  }
  step(dt: number) {
    const [d, v] = springStep(this.x - this.target, this.v, this.config, dt);
    this.x = this.target + d;
    this.v = v;
    if (this.resting) this.snap();
  }
  get resting() {
    return Math.abs(this.x - this.target) <= this.rest.delta && Math.abs(this.v) <= this.rest.speed;
  }
}
