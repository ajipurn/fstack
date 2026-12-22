export type MascotStatus = "idle" | "listening" | "thinking" | "writing" | "done" | "error";

/** Every value a status sets. A status change blends each one over 420ms. */
export interface Pose {
  /** Body: float offset, tilt in degrees about the base (60, 96), and squash. */
  ty: number;
  rot: number;
  sx: number;
  sy: number;
  /** Eyes: size, openness (1 open pill, -1 happy squint, 0 a closed line), brow opacity and height. */
  eyeScale: number;
  open: number;
  brow: number;
  browY: number;
  /** Gaze target in drawing units, the gaze spring's rate, the weight of idle glances and pointer following. */
  lookX: number;
  lookY: number;
  spring: number;
  glance: number;
  follow: number;
  /** Companion dot: centre, radius, opacity, depth (1 in front of the body, -1 behind it). */
  dotX: number;
  dotY: number;
  dotR: number;
  dotOpacity: number;
  depth: number;
  /** Done sparkle: presence, the two star scales and spins. */
  sparkle: number;
  star0: number;
  star1: number;
  spin0: number;
  spin1: number;
  /** Writing line: its end and opacity. */
  lineX: number;
  lineOpacity: number;
}

export const POSE_KEYS: readonly (keyof Pose)[] = [
  "ty", "rot", "sx", "sy", "eyeScale", "open", "brow", "browY", "lookX", "lookY", "spring", "glance", "follow",
  "dotX", "dotY", "dotR", "dotOpacity", "depth", "sparkle", "star0", "star1", "spin0", "spin1", "lineX", "lineOpacity",
];

interface Rest {
  x: number;
  y: number;
  r: number;
}

/** Below 56px the compact drawing frames tighter and draws bolder eyes and a bigger dot, with no ground. */
export interface Drawing {
  compact: boolean;
  viewBox: readonly [number, number, number, number];
  eyeHalf: number;
  eyeWidth: number;
  squintWidth: number;
  browWidth: number;
  /** Gaze offsets shrink on the compact face. */
  look: readonly [number, number];
  dotR: number;
  /** Where the dot rests (idle floats around its spot), with its radius. */
  rest: Record<"idle" | "listening" | "done" | "error", Rest> & { listeningStill: number };
  orbit: { cy: number; rx: number; ry: number };
  pen: { x0: number; x1: number; y: number; r: number; opacity: number };
  stars: readonly { dx: number; dy: number; scale: number; twinkle: number; spin: number }[];
}

export const DRAWINGS: Record<"full" | "compact", Drawing> = {
  full: {
    compact: false,
    viewBox: [4, 8, 112, 112],
    eyeHalf: 4,
    eyeWidth: 8,
    squintWidth: 4,
    browWidth: 3.2,
    look: [1, 1],
    dotR: 4.5,
    rest: { idle: { x: 94, y: 24, r: 4.5 }, listening: { x: 91, y: 20, r: 4.5 }, done: { x: 95, y: 23, r: 0 }, error: { x: 93, y: 32, r: 3.83 }, listeningStill: 4.68 },
    orbit: { cy: 25, rx: 46, ry: 9 },
    pen: { x0: 36, x1: 84, y: 115, r: 4.5, opacity: 1 },
    stars: [
      { dx: 0, dy: 0, scale: 1, twinkle: 0.07, spin: 10 },
      { dx: 11, dy: 15, scale: 0.5, twinkle: -0.066, spin: -14 },
    ],
  },
  compact: {
    compact: true,
    viewBox: [18, 16, 84, 84],
    eyeHalf: 3.25,
    eyeWidth: 10.5,
    squintWidth: 5.4,
    browWidth: 4.4,
    look: [0.8125, 0.75],
    dotR: 7,
    rest: { idle: { x: 92, y: 26, r: 7 }, listening: { x: 90, y: 24, r: 7 }, done: { x: 90, y: 27, r: 0 }, error: { x: 91, y: 31, r: 5.95 }, listeningStill: 7.28 },
    orbit: { cy: 26, rx: 35, ry: 6.5 },
    pen: { x0: 38, x1: 82, y: 111, r: 4.2, opacity: 0 },
    stars: [{ dx: 0, dy: 0, scale: 1.4, twinkle: 0.07, spin: 10 }],
  },
};

export const PEBBLE = "M60 28C84 28 96 44 96 64C96 84 82 96 60 96C38 96 24 84 24 64C24 44 36 28 60 28Z";
export const STAR = "M0 -7C.9 -1.6 1.6 -.9 7 0C1.6 .9 .9 1.6 0 7C-.9 1.6 -1.6 .9 -7 0C-1.6 -.9 -.9 -1.6 0 -7Z";
export const SQUINT = "M-6.5 2.5Q0 -5.5 6.5 2.5";
export const LINE_DASH = "9 5.5 4.5 5.5 12 5.5 6 5.5 10 5.5";

export const n = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};

const clamp01 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 1 : v);
export const easeInOutCubic = (k: number) => (k <= 0 ? 0 : k >= 1 ? 1 : k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

/* ---------- Writing ---------- */

/** One writing cycle: three words written in 4/3s, the pen lifts and glides back in 0.41s, a short rest. */
export const WRITE_CYCLE = 1.75;
const STROKE = 4 / 3;
const RETURN = 0.41;

export interface Pen {
  x: number;
  y: number;
  /** End of the drawn line and its opacity. */
  line: number;
  lineOpacity: number;
}

/** The pen at `u` seconds into the cycle: a cursive wobble along the baseline, then an arc back. */
export function penAt(u: number, d: Drawing): Pen {
  const { x0, x1, y } = d.pen;
  const t = ((u % WRITE_CYCLE) + WRITE_CYCLE) % WRITE_CYCLE;
  if (t < STROKE) {
    const v = t / STROKE;
    const s =
      v + 0.006 * Math.sin(Math.PI * v) - 0.1047 * Math.sin(2 * Math.PI * v) - 0.0105 * Math.sin(4 * Math.PI * v) - 0.0032 * Math.sin(6 * Math.PI * v) + 0.0107 * Math.sin(8 * Math.PI * v);
    const x = x0 + (x1 - x0) * s;
    // The line emerges from under the pen over its first 4 units.
    return { x, y: y + 0.5 * Math.sin(2 * Math.PI * 6.9646 * v + 0.2783), line: x, lineOpacity: Math.min(1, ((x - x0) / 4) ** 2) };
  }
  const r = clamp01((t - STROKE) / RETURN);
  return { x: x1 - (x1 - x0) * easeInOutCubic(r), y: y - 7 * Math.sin(Math.PI * r), line: x1, lineOpacity: (1 - r) ** 2 };
}

/** Reduced motion: two thirds of a line written, the pen at its tip. */
function stillPen(d: Drawing): Pen {
  const x = d.pen.x0 + (d.pen.x1 - d.pen.x0) * 0.66155;
  return { x, y: d.pen.y + 0.48, line: x, lineOpacity: 1 };
}

/* ---------- The states ---------- */

const TAU = 2 * Math.PI;
/** The body floats and breathes on one 3.6s sine; idle and done sway at half that rate. */
const FLOAT = TAU / 3.6;
/** The thinking orbit takes 2.4s and starts above the right shoulder, where the dot rests. */
const ORBIT = TAU / 2.4;
const ORBIT_START = -0.46;
const STILL_ORBIT = 0.7 * Math.PI;

export interface Clock {
  /** Seconds the mascot has been animating, and seconds since the status began. */
  t: number;
  since: number;
}

const BASE: Pose = {
  ty: 0, rot: 0, sx: 1, sy: 1, eyeScale: 1, open: 1, brow: 0, browY: 3, lookX: 0, lookY: 0, spring: 30, glance: 0, follow: 1,
  dotX: 0, dotY: 0, dotR: 0, dotOpacity: 1, depth: 1, sparkle: 0, star0: 0, star1: 0, spin0: 0, spin1: 0, lineX: 0, lineOpacity: 0,
};

/**
 * The pose of a status at a moment. `still` freezes every oscillator for the reduced-motion and
 * first-paint pose: eyes up with the dot over the head, two thirds of a line, the squint and sparkle.
 */
export function sample(status: MascotStatus, clock: Clock, d: Drawing, still = false): Pose {
  const { t, since } = clock;
  const osc = still ? 0 : 1;
  const b = osc * Math.sin(FLOAT * t);
  const sway = osc * 0.8 * Math.sin((FLOAT / 2) * t - Math.PI / 2);
  const [lx, ly] = d.look;
  const p: Pose = { ...BASE, lineX: d.pen.x0, dotR: d.dotR };
  const rest = (r: Rest) => {
    p.dotX = r.x;
    p.dotY = r.y;
    p.dotR = r.r;
  };

  switch (status) {
    case "idle": {
      p.ty = 1.3 * b;
      p.rot = sway;
      p.sx = 1 + 0.012 * b;
      p.sy = 1 - 0.0195 * b;
      p.glance = 1;
      rest(d.rest.idle);
      p.dotX += osc * 1.2 * Math.sin((TAU / 4.8) * t - 2.3517);
      p.dotY += osc * 1.8 * Math.sin(FLOAT * t - 2.035);
      break;
    }
    case "listening": {
      p.ty = -1 + osc * 0.55 * Math.sin((TAU / 1.7) * t + 2.797);
      p.sx = 1.03 + 0.01 * b;
      p.sy = 1.04 - 0.012 * b;
      p.eyeScale = 1.16;
      p.lookY = 0.48 * ly;
      p.spring = 15;
      rest(d.rest.listening);
      // The dot pulses like a voice level: three sines around 1.07 of its size.
      const level = 0.55 * Math.sin(7.1 * t - 0.207) + 0.3 * Math.sin(11.3 * t - 0.153) + 0.15 * Math.sin(3.7 * t - 0.4);
      p.dotR = still ? d.rest.listeningStill : d.dotR * (1.07 + 0.15 * level);
      break;
    }
    case "thinking": {
      const a = still ? STILL_ORBIT : ORBIT_START + ORBIT * since;
      const depth = Math.sin(a);
      p.ty = -1 + 0.8 * b;
      p.rot = 3 + osc * 0.6 * Math.sin((Math.PI / 2) * t + 3.4587);
      p.sx = 1 + 0.012 * b;
      p.sy = 1 - 0.0195 * b;
      // Eyes look up and follow the dot around the head.
      p.lookX = 4.4 * lx * Math.cos(a);
      p.lookY = -6 * ly + 0.8 * depth;
      p.spring = 9;
      p.follow = 0;
      p.dotX = 60 + d.orbit.rx * Math.cos(a);
      p.dotY = d.orbit.cy + d.orbit.ry * depth;
      p.dotR = d.dotR * (0.84 + 0.16 * depth);
      p.dotOpacity = 0.9 + 0.1 * depth;
      p.depth = depth;
      break;
    }
    case "writing": {
      const pen = still ? stillPen(d) : penAt(since, d);
      const mid = (d.pen.x0 + d.pen.x1) / 2;
      const half = (d.pen.x1 - d.pen.x0) / 2;
      p.ty = osc * 0.7 * Math.sin(((2 * TAU) / WRITE_CYCLE) * since) + 0.6 * b;
      p.rot = 0.045 * (pen.x - 60);
      p.sx = 1 + 0.012 * b;
      p.sy = 1 - 0.0195 * b;
      // Eyes look down and read along the line.
      p.lookX = 4 * lx * ((pen.x - mid) / half);
      p.lookY = 4.5 * ly;
      p.spring = 28;
      p.follow = 0;
      p.dotX = pen.x;
      p.dotY = pen.y;
      p.dotR = d.pen.r;
      p.dotOpacity = d.pen.opacity;
      p.lineX = pen.line;
      p.lineOpacity = pen.lineOpacity;
      break;
    }
    case "done": {
      p.ty = -1.5 + 1.1 * b;
      p.rot = sway;
      p.sx = 1 + 0.012 * b;
      p.sy = 1.0145 - 0.016 * b;
      p.eyeScale = 1.04;
      p.open = -1;
      p.lookY = -1.5 * ly;
      p.spring = 12.8;
      rest(d.rest.done);
      p.sparkle = 1;
      const twinkle = osc * Math.sin((TAU / 2.2) * t + 1.13);
      const spin = osc * Math.sin((TAU / 3.2) * t + 2.7546);
      const [s0, s1] = d.stars;
      p.star0 = s0.scale * (1 + s0.twinkle * twinkle);
      p.spin0 = s0.spin * spin;
      if (s1) {
        p.star1 = s1.scale * (1 + s1.twinkle * twinkle);
        p.spin1 = s1.spin * spin;
      }
      break;
    }
    case "error": {
      p.ty = 1 + 0.5 * b;
      p.sx = 1.01 + 0.007 * b;
      p.sy = 0.9875 - 0.0065 * b;
      p.eyeScale = 0.86;
      p.brow = 1;
      p.browY = 0;
      p.lookY = 2.52 * ly;
      p.spring = 15;
      rest(d.rest.error);
      p.dotOpacity = 0.55;
      break;
    }
  }
  return p;
}

export const stillPose = (status: MascotStatus, d: Drawing) => sample(status, { t: 0, since: 0 }, d, true);

export function mixPose(a: Pose, b: Pose, k: number): Pose {
  const out = { ...b };
  for (const key of POSE_KEYS) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}

/* ---------- Gaze, blinks and the shake ---------- */

/** Pointer offset from the body centre (drawing units) to a gaze offset that eases off toward the edges. */
export function pointerLook(u: number, v: number, d: Drawing): [number, number] {
  return [8.6 * Math.tanh(u / 64.8) * d.look[0], 6.57 * Math.tanh(v / 66.2) * d.look[1]];
}

/** Lid travel for a blink `t` seconds in: shuts over 55ms, holds, opens over 90ms. 0 open, 1 shut. */
export function blinkAt(t: number) {
  if (t <= 0 || t >= 0.16) return 0;
  if (t < 0.055) return Math.sin((Math.PI / 2) * (t / 0.055));
  if (t < 0.07) return 1;
  return Math.cos((Math.PI / 2) * ((t - 0.07) / 0.09));
}

/** The error shake `t` seconds after the status changed: one decaying side-to-side swing, at rest in ~0.7s. */
export function shakeAt(t: number) {
  const s = t - 0.077;
  if (s <= 0 || s > 1.5) return 0;
  return 3.3 * Math.exp(-s / 0.166) * Math.sin((TAU * s) / 0.182);
}

/* ---------- One frame ---------- */

export interface Frame {
  group: string;
  ground: string;
  lineX: string;
  lineOpacity: string;
  dot: { cx: string; cy: string; r: string };
  back: string;
  front: string;
  glint: string;
  eyes: [string, string];
  squints: [{ transform: string; opacity: string }, { transform: string; opacity: string }];
  brows: { transform: string; opacity: string };
  stars: { transform: string; opacity: string }[];
}

export interface FrameInput {
  pose: Pose;
  drawing: Drawing;
  /** Eye offset after the gaze spring, lid travel 0..1, and the error shake in units. */
  gaze: { x: number; y: number };
  lid: number;
  shake: number;
}

export function composeFrame({ pose: p, drawing: d, gaze, lid, shake }: FrameInput): Frame {
  const tx = shake;
  const rot = p.rot + 0.5 * shake;
  const es = p.eyeScale;
  const spread = 10 + 3 * es;
  const pill = es * Math.max(0.06, p.open * (1 - 0.94 * lid));
  const eye = (x: number) => `translate(${n(x + gaze.x)} ${n(60 + gaze.y)}) scale(${n(es)} ${n(pill)})`;
  const squint = (x: number) => ({
    transform: `translate(${n(x + 0.4 * gaze.x)} ${n(59 + 0.4 * gaze.y)}) scale(${n(es)} ${n(Math.max(0.06, -p.open))})`,
    opacity: n(clamp01(-p.open / 0.14)),
  });

  // The dot switches layers only near the ends of the orbit, and fades into the eye colour over the body.
  const front = clamp01(0.5 + 4 * p.depth);
  const inside = Math.hypot((p.dotX - 60) / 36, (p.dotY - p.ty - 62) / 34);
  const glint = clamp01((1.05 - inside) / 0.15);
  const stars = d.stars.map((s, i) => ({
    transform: `translate(${n(p.dotX + s.dx)} ${n(p.dotY + s.dy)}) rotate(${n(i ? p.spin1 : p.spin0)}) scale(${n(i ? p.star1 : p.star0)})`,
    opacity: n(Math.min(1, 4 * p.sparkle)),
  }));

  return {
    group: `translate(${n(tx)} ${n(p.ty)}) translate(60 96) rotate(${n(rot)}) scale(${n(p.sx)} ${n(p.sy)}) translate(-60 -96)`,
    ground: `translate(60 104) scale(${n(p.sx + 0.018 * p.ty)} 1)`,
    lineX: n(p.lineX),
    lineOpacity: n(p.lineOpacity),
    dot: { cx: n(p.dotX), cy: n(p.dotY), r: n(Math.max(0, p.dotR)) },
    back: n(p.dotOpacity * (1 - front)),
    front: n(p.dotOpacity * front),
    glint: n(p.dotOpacity * front * glint),
    eyes: [eye(60 - spread), eye(60 + spread)],
    squints: [squint(47), squint(73)],
    brows: { transform: `translate(${n(0.5 * gaze.x)} ${n(p.browY + 0.4 * gaze.y)})`, opacity: n(p.brow) },
    stars,
  };
}

/** Reduced motion and first paint: the still pose with the eyes resting on its gaze. */
export function stillFrame(status: MascotStatus, d: Drawing): Frame {
  const pose = stillPose(status, d);
  return composeFrame({ pose, drawing: d, gaze: { x: pose.lookX, y: pose.lookY }, lid: 0, shake: 0 });
}
