import { useCallback, useEffect, useRef, useState } from "react";
import type { GenerationFrame, GenerationModel, GenerationPricing } from "./types";

export interface GenerationSampleRun {
  model: GenerationModel;
  pricing: GenerationPricing;
  /** Cached tokens included. */
  inputTokens: number;
  cachedTokens?: number;
  reasoningTokens?: number;
  outputTokens: number;
  ttftMs: number;
  /** The steady output rate once the stream has ramped up. */
  tokensPerSecond: number;
  /** The first attempt fails once it reaches this many output tokens; the retry succeeds. */
  failAtTokens?: number;
  error?: string;
  /** How the run looks settled, for a first frame shown before anything plays. */
  settled?: { durationMs: number; speedSamples: number[] };
}

export const generationSampleRuns: GenerationSampleRun[] = [
  {
    model: { name: "Claude Sonnet 5.5", provider: "anthropic", id: "claude-sonnet-5-5" },
    pricing: { input: 3, cachedInput: 0.3, output: 15 },
    inputTokens: 6214,
    cachedTokens: 5632,
    outputTokens: 284,
    ttftMs: 420,
    tokensPerSecond: 100.9,
    settled: {
      durationMs: 3640,
      speedSamples: [67.45, 74.95, 77.61, 80.61, 85.66, 87.98, 92.75, 90.16, 87.57, 86.61, 85.66, 90.98, 91.73, 91.52, 89.61, 84.98, 87.43, 88.66, 91.8, 93],
    },
  },
  {
    model: { name: "GPT-6.1 Sol", provider: "openai", id: "gpt-6.1-sol" },
    pricing: { input: 2.5, cachedInput: 0.25, output: 12 },
    inputTokens: 3948,
    cachedTokens: 2560,
    reasoningTokens: 224,
    outputTokens: 318,
    ttftMs: 690,
    tokensPerSecond: 115,
  },
  {
    model: { name: "Gemini 3.8 Flash", provider: "google", id: "gemini-3.8-flash" },
    pricing: { input: 0.3, cachedInput: 0.03, output: 2.5 },
    inputTokens: 8416,
    cachedTokens: 6144,
    outputTokens: 642,
    ttftMs: 260,
    tokensPerSecond: 252.9,
  },
  {
    model: { name: "Mistral Large 4", provider: "mistral", id: "mistral-large-4" },
    pricing: { input: 2, cachedInput: 0.2, output: 6 },
    inputTokens: 4120,
    cachedTokens: 0,
    outputTokens: 356,
    ttftMs: 380,
    tokensPerSecond: 128.3,
    failAtTokens: 131,
    error: "Mistral returned 529 overloaded after 131 tokens.",
  },
];

/** Virtual time advances in 40ms ticks while active. */
const TICK_MS = 40;
const INTRO_HOLD_MS = 1700;
/** After a run settles: the breakdown is cued open, cued closed, then the next run goes out. */
const CUE_OPEN_MS = 1000;
const CUE_CLOSE_MS = 3930;
const NEXT_MS = 4400;
const RETRY_MS = 2400;
const MIN_CHUNK = 4;
/** Output starts at 55% of the steady rate and ramps up over about a quarter of a second. */
const RAMP_FLOOR = 0.55;
const RAMP_MS = 280;

type Phase = "intro" | "waiting" | "streaming" | "done" | "error";

interface Sim {
  index: number;
  phase: Phase;
  /** Virtual ms since the request went out. */
  t: number;
  /** Virtual ms since the run settled. */
  settled: number;
  tokens: number;
  /** Generated tokens not yet sent as a chunk. */
  pending: number;
  durationMs?: number;
  startedAt: number;
  wobble: number;
  failed: Set<number>;
}

function frameOf(s: Sim, runs: GenerationSampleRun[]): GenerationFrame {
  const run = runs[s.index];
  const intro = s.phase === "intro";
  const firstToken = s.phase !== "waiting";
  const introDuration = run.settled?.durationMs ?? Math.round(run.ttftMs + (run.outputTokens / run.tokensPerSecond) * 1000);
  return {
    model: run.model,
    pricing: run.pricing,
    status: s.phase === "intro" ? "done" : s.phase,
    startedAt: s.startedAt,
    usage: {
      inputTokens: run.inputTokens,
      cachedTokens: run.cachedTokens,
      outputTokens: intro ? run.outputTokens : s.tokens,
      reasoningTokens: firstToken ? run.reasoningTokens : undefined,
      ttftMs: firstToken ? run.ttftMs : undefined,
      durationMs: intro ? introDuration : s.phase === "done" ? s.durationMs : undefined,
    },
    error: s.phase === "error" ? run.error : undefined,
    speedSamples: intro ? run.settled?.speedSamples : undefined,
  };
}

const cued = (s: Sim) => s.phase === "done" && s.settled >= CUE_OPEN_MS && s.settled < CUE_CLOSE_MS;

interface SimulationOptions {
  runs?: GenerationSampleRun[];
  active?: boolean;
  hold?: boolean;
  loop?: boolean;
}

/**
 * The simulated stream behind the preview. Nothing is sent anywhere: output ramps up, wavers a few percent and
 * arrives in chunks of four or more tokens. Returns the current frame, whether the breakdown is cued open, and
 * `retry` and `next` to drive it.
 */
export function useGenerationSimulation({ runs = generationSampleRuns, active = true, hold = false, loop = true }: SimulationOptions = {}) {
  const sim = useRef<Sim | null>(null);
  if (!sim.current) sim.current = { index: 0, phase: "intro", t: 0, settled: 0, tokens: 0, pending: 0, startedAt: Date.now(), wobble: 0, failed: new Set() };
  const latest = useRef({ runs, hold, loop });
  latest.current = { runs, hold, loop };
  const [frame, setFrame] = useState(() => frameOf(sim.current!, runs));
  const [cueOpen, setCueOpen] = useState(false);

  const publish = useCallback(() => {
    setFrame(frameOf(sim.current!, latest.current.runs));
    setCueOpen(cued(sim.current!));
  }, []);

  const start = useCallback(
    (index: number) => {
      Object.assign(sim.current!, { index, phase: "waiting", t: 0, settled: 0, tokens: 0, pending: 0, durationMs: undefined, startedAt: Date.now(), wobble: Math.random() * Math.PI * 2 });
      publish();
    },
    [publish],
  );

  const next = useCallback(() => {
    const s = sim.current!;
    const count = latest.current.runs.length;
    if (!latest.current.loop && s.index === count - 1 && s.phase !== "intro") return;
    const index = (s.index + 1) % count;
    // Every fresh play of a failing run fails once again.
    s.failed.delete(index);
    start(index);
  }, [start]);

  const retry = useCallback(() => {
    if (sim.current!.phase === "error") start(sim.current!.index);
  }, [start]);

  useEffect(() => {
    if (!active) return;
    const s = sim.current!;
    s.startedAt = Date.now() - s.t;
    let last = performance.now();
    const id = setInterval(() => {
      const now = performance.now();
      const dt = Math.min(now - last, 2 * TICK_MS);
      last = now;
      const { runs, hold, loop } = latest.current;
      const run = runs[s.index];
      const wasCued = cued(s);
      switch (s.phase) {
        case "intro":
          s.settled = hold ? 0 : s.settled + dt;
          if (s.settled >= INTRO_HOLD_MS) next();
          return;
        case "done":
        case "error": {
          s.settled = hold ? 0 : s.settled + dt;
          if (s.phase === "error" && s.settled >= RETRY_MS) retry();
          else if (s.phase === "done" && s.settled >= NEXT_MS && (loop || s.index < runs.length - 1)) next();
          else if (cued(s) !== wasCued) setCueOpen(cued(s));
          return;
        }
        case "waiting": {
          s.t += dt;
          if (Math.abs(Date.now() - s.startedAt - s.t) > 50) s.startedAt = Date.now() - s.t;
          if (s.t >= run.ttftMs) {
            s.phase = "streaming";
            publish();
          }
          return;
        }
        case "streaming": {
          s.t += dt;
          const gen = s.t - run.ttftMs;
          const ramp = RAMP_FLOOR + (1 - RAMP_FLOOR) * (1 - Math.exp(-gen / RAMP_MS));
          const waver = 1 + 0.04 * Math.sin((gen / 900) * Math.PI * 2 + s.wobble) + 0.025 * Math.sin((gen / 530) * Math.PI * 2 + 2 * s.wobble) + 0.02 * (Math.random() * 2 - 1);
          s.pending += (run.tokensPerSecond * ramp * waver * dt) / 1000;
          const failing = run.failAtTokens != null && !s.failed.has(s.index);
          const limit = failing ? run.failAtTokens! : run.outputTokens;
          if (s.pending < MIN_CHUNK && s.tokens + s.pending < limit) return;
          const chunk = Math.min(Math.floor(s.pending), limit - s.tokens);
          s.tokens += chunk;
          s.pending -= chunk;
          if (s.tokens >= limit) {
            s.settled = 0;
            if (failing) {
              s.failed.add(s.index);
              s.phase = "error";
            } else {
              s.phase = "done";
              s.durationMs = Math.round(s.t);
            }
          }
          publish();
          return;
        }
      }
    }, TICK_MS);
    return () => clearInterval(id);
  }, [active, next, retry, publish]);

  return { frame, cueOpen, retry, next };
}
