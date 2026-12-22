import { Ticker } from "../lib/spring";

export type Phase = "playing" | "paused" | "finished" | "live";

export interface ClockState {
  t: number;
  phase: Phase;
}

interface Hooks {
  /** Every frame: write the time to the DOM. */
  frame: (t: number) => void;
  /** About twenty times a second, and at once on every phase change: hand the time to React. */
  sync: (state: ClockState) => void;
  /** Once each time a replay reaches the end. */
  ended: () => void;
}

const SYNC_MS = 50;

/**
 * The replay clock. It only ticks while the timeline is in view and the run is playing or live, writes the time
 * to the DOM every frame and hands it to React at most twenty times a second.
 */
export class Replay {
  t: number;
  phase: Phase;
  speed = 1;
  duration: number;
  startedAt = 0;
  private visible = false;
  private lastSync = -Infinity;
  private readonly ticker = new Ticker((dt) => this.step(dt));

  private readonly hooks: Hooks;
  constructor(
    hooks: Hooks,
    initial: ClockState,
    duration: number,
  ) {
    this.hooks = hooks;
    this.t = initial.t;
    this.phase = initial.phase;
    this.duration = duration;
  }

  get state(): ClockState {
    return { t: this.t, phase: this.phase };
  }

  private step(dt: number) {
    if (this.phase === "live") {
      this.t = Math.max(0, (Date.now() - this.startedAt) / 1000);
    } else if (this.phase === "playing") {
      this.t = Math.min(this.duration, this.t + dt * this.speed);
      if (this.t >= this.duration) {
        this.phase = "finished";
        this.hooks.frame(this.t);
        this.publish(true);
        this.hooks.ended();
        return false;
      }
    } else {
      return false;
    }
    this.hooks.frame(this.t);
    this.publish(false);
    return true;
  }

  private publish(force: boolean) {
    const now = performance.now();
    if (!force && now - this.lastSync < SYNC_MS) return;
    this.lastSync = now;
    this.hooks.sync(this.state);
  }

  private run() {
    if ((this.phase === "playing" || this.phase === "live") && this.visible) this.ticker.kick();
    else this.ticker.stop();
  }

  private set(t: number, phase: Phase) {
    this.t = t;
    this.phase = phase;
    this.hooks.frame(t);
    this.publish(true);
    this.run();
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    this.run();
  }

  play() {
    this.set(this.phase === "finished" ? 0 : this.t, "playing");
  }

  pause() {
    this.set(this.t, "paused");
  }

  restart() {
    this.set(0, "playing");
  }

  finish() {
    this.set(this.duration, "finished");
  }

  follow(startedAt: number) {
    this.startedAt = startedAt;
    this.set(Math.max(0, (Date.now() - startedAt) / 1000), "live");
  }

  /** Scrubbing keeps a playing replay playing; reaching the end finishes it, leaving the end pauses it. */
  seek(t: number) {
    const next = Math.min(this.duration, Math.max(0, t));
    if (next >= this.duration) {
      const was = this.phase;
      this.set(next, "finished");
      if (was !== "finished") this.hooks.ended();
      return;
    }
    this.set(next, this.phase === "finished" ? "paused" : this.phase);
  }

  dispose() {
    this.ticker.stop();
  }
}
