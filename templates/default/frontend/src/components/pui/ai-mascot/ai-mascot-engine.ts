import {
  blinkAt,
  composeFrame,
  easeInOutCubic,
  mixPose,
  pointerLook,
  sample,
  shakeAt,
  stillPose,
  type Drawing,
  type Frame,
  type MascotStatus,
  type Pose,
} from "./ai-mascot-model";

/** A status change blends the two poses over this long, eased in and out. */
export const BLEND = 0.42;

const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** What a blend starts from: the old status still running, or a frozen frame (first paint, or a change mid-blend). */
type Source = { status: MascotStatus; since: number } | { pose: Pose };

/**
 * The animation state of one mascot. Its clock only advances while frames are drawn, so a paused or hidden
 * mascot resumes on the frame it left. The gaze rides a critically damped spring whose rate comes from the
 * pose; glances, blinks and the error shake sit on top of the blended pose.
 */
export class MascotEngine {
  time = 0;
  status: MascotStatus;
  since = 0;
  private from: Source;
  private changedAt = 0;
  private pose: Pose;
  private gaze: { x: number; y: number };
  private velocity = { x: 0, y: 0 };
  private glance = { x: 0, y: 0 };
  private nextGlance = rand(0.5, 1);
  private blinkStart = -Infinity;
  private nextBlink = rand(1.5, 4);
  private shakeStart = -Infinity;
  /** Pointer offset from the body centre in drawing units, and whether it is over the mascot. */
  pointer = { u: 0, v: 0 };
  hovering = false;
  /** How much the gaze follows the pointer; eases toward hovering at 10/s so entering and leaving glide. */
  private hover = 0;

  constructor(status: MascotStatus, drawing: Drawing) {
    this.status = status;
    this.pose = stillPose(status, drawing);
    // The first paint is the still pose; the loop eases out of it.
    this.from = { pose: this.pose };
    this.gaze = { x: this.pose.lookX, y: this.pose.lookY };
  }

  setStatus(status: MascotStatus) {
    if (status === this.status) return;
    const blending = this.time - this.changedAt < BLEND;
    this.from = blending ? { pose: this.pose } : { status: this.status, since: this.since };
    this.changedAt = this.since = this.time;
    this.status = status;
    if (status === "error") this.shakeStart = this.time;
    if (status === "idle") this.nextGlance = this.time + rand(0.5, 1);
  }

  frame(dt: number, drawing: Drawing): Frame {
    const t = (this.time += Math.min(dt, 0.064));
    let pose = sample(this.status, { t, since: t - this.since }, drawing);
    const k = (t - this.changedAt) / BLEND;
    if (k < 1) {
      const from = "pose" in this.from ? this.from.pose : sample(this.from.status, { t, since: t - this.from.since }, drawing);
      pose = mixPose(from, pose, easeInOutCubic(k));
    }
    this.pose = pose;

    if (t >= this.nextGlance) {
      const home = Math.random() < 0.2;
      this.glance = home ? { x: 0, y: 0 } : { x: rand(-7, 7) * drawing.look[0], y: rand(-4.5, 4.5) * drawing.look[1] };
      this.nextGlance = t + rand(1.4, 3);
    }
    let lookX = pose.lookX + pose.glance * this.glance.x;
    let lookY = pose.lookY + pose.glance * this.glance.y;
    this.hover += ((this.hovering ? 1 : 0) - this.hover) * (1 - Math.exp(-10 * Math.min(dt, 0.064)));
    const follow = pose.follow * this.hover;
    if (follow > 1e-4) {
      const [px, py] = pointerLook(this.pointer.u, this.pointer.v, drawing);
      lookX += (px - lookX) * follow;
      lookY += (py - lookY) * follow;
    }
    this.springGaze(dt, lookX, lookY, pose.spring);

    if (t >= this.nextBlink) {
      this.blinkStart = t;
      this.nextBlink = t + (Math.random() < 0.3 ? 0.3 : rand(2.4, 5.2));
    }

    return composeFrame({ pose, drawing, gaze: this.gaze, lid: blinkAt(t - this.blinkStart), shake: shakeAt(t - this.shakeStart) });
  }

  /** Critically damped, stepped at 240 Hz so it moves the same at any frame rate. */
  private springGaze(dt: number, tx: number, ty: number, omega: number) {
    const h = 1 / 240;
    for (let left = Math.min(dt, 0.064); left > 1e-9; left -= h) {
      const s = Math.min(h, left);
      this.velocity.x += (omega * omega * (tx - this.gaze.x) - 2 * omega * this.velocity.x) * s;
      this.velocity.y += (omega * omega * (ty - this.gaze.y) - 2 * omega * this.velocity.y) * s;
      this.gaze.x += this.velocity.x * s;
      this.gaze.y += this.velocity.y * s;
    }
  }
}
