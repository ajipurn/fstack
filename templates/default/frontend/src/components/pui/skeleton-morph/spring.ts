import { springStep, Ticker, type SpringConfig } from "../lib/spring";

/** Values chasing their targets on one spring each, stepped on a requestAnimationFrame loop until all rest. */
export class SpringSet {
  x: number[];
  v: number[];
  target: number[];
  private readonly ticker = new Ticker((dt) => this.frame(Math.min(0.064, dt)));
  private readonly config: SpringConfig;
  private readonly write: (x: readonly number[], done: boolean) => void;
  private readonly rest: number;
  constructor(
    initial: number[],
    config: SpringConfig,
    write: (x: readonly number[], done: boolean) => void,
    rest = 0.01,
  ) {
    this.config = config;
    this.write = write;
    this.rest = rest;
    this.x = [...initial];
    this.v = initial.map(() => 0);
    this.target = [...initial];
  }
  /** Retargets, keeping position and velocity, and runs until every value lands. */
  to(target: number[]) {
    this.target = [...target];
    this.ticker.kick();
  }
  stop() {
    this.ticker.stop();
  }
  private frame(dt: number) {
    let moving = false;
    for (let i = 0; i < this.x.length; i++) {
      const [d, v] = springStep(this.x[i] - this.target[i], this.v[i], this.config, dt);
      const rest = Math.abs(d) < this.rest && Math.abs(v) < this.rest * 10;
      this.x[i] = rest ? this.target[i] : this.target[i] + d;
      this.v[i] = rest ? 0 : v;
      moving ||= !rest;
    }
    this.write(this.x, !moving);
    return moving;
  }
}
