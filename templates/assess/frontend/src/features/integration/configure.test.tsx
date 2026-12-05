// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { writeReviewer } from "../narratives/reviewer";
import { InstrumentsPage } from "./InstrumentsPage";
import { LookupPage } from "./LookupPage";
import type { Instrument, LevelWeights, Lookup, Source } from "./types";
import { WeightsPage } from "./WeightsPage";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));

// Generous: these tests share the machine with every other suite.
const WAIT = { timeout: 5000 };
const LEVEL = "Operations Lead";

const instrument = (patch: Partial<Instrument> & Pick<Instrument, "code" | "name">): Instrument => ({
  description: "",
  scope: "key_action",
  kind: "colour",
  required: true,
  level_min: null,
  level_max: null,
  red_to: null,
  green_from: null,
  sort_order: 1,
  updated_by: "example",
  updated_at: "2026-12-01T09:00:00Z",
  participants: 0,
  results: 0,
  ...patch,
});

const INSTRUMENTS: Instrument[] = [
  instrument({ code: "SIM", name: "Simulation", participants: 2, results: 16 }),
  instrument({ code: "INT", name: "Interview", kind: "level", level_min: 1, level_max: 5, red_to: 2, green_from: 4, sort_order: 2 }),
  instrument({ code: "PQ", name: "Questionnaire", scope: "competency", kind: "score", required: false, sort_order: 3 }),
];

const SOURCE: Source = {
  rating_source: "import",
  sources: ["import", "integration"],
  imported_participants: 3,
  published_participants: 0,
  computed: { final: 1, pending: 1 },
};

const WEIGHTS: LevelWeights = {
  level: LEVEL,
  rule: "integration@1",
  colour_value: 0.75,
  neutral_band: 0.2,
  revision: 3,
  updated_by: "example",
  updated_at: "2026-12-01T09:00:00Z",
  instruments: INSTRUMENTS.map(({ code, name, scope, kind, required }) => ({ code, name, scope, kind, required })),
  default: { SIM: 500, INT: 300, PQ: 200 },
  competencies: { PLAN: { SIM: 1000 } },
  key_actions: { "PLAN-2": { INT: 600, PQ: 400 } },
  framework: [
    { code: "PLAN", name: "Planning the Work", key_actions: [{ code: "PLAN-1", name: "Sets priorities" }, { code: "PLAN-2", name: "Plans ahead" }] },
    { code: "SOLVE", name: "Solving Problems", key_actions: [{ code: "SOLVE-1", name: "Finds the cause" }] },
  ],
};

const LOOKUP: Lookup = {
  rows: [
    { key_action_count: 2, red: 2, yellow: 0, green: 0, rating: 1, updated_by: "example", updated_at: "2026-12-01T09:00:00Z" },
    { key_action_count: 2, red: 1, yellow: 1, green: 0, rating: 1 },
    { key_action_count: 2, red: 0, yellow: 0, green: 2, rating: 3 },
  ],
  counts: [2, 3],
  scores: [1, 2, 3],
};
const RATING_LEVELS = [
  { score: 1, label: "Not yet", interpretation: "", band_start: 1, band_end: 1.5 },
  { score: 2, label: "Developing", interpretation: "", band_start: 1.5, band_end: 2.5 },
  { score: 3, label: "Solid", interpretation: "", band_start: 2.5, band_end: 3.5 },
];

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown }[];
let saveLevel: () => Response;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  saveLevel = () => Response.json({ ...WEIGHTS, revision: 4 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      calls.push({ method, url, body });
      const path = url.split("?")[0];
      if (path === "/api/integration/instruments" && method === "PUT") return Response.json(INSTRUMENTS);
      if (path === "/api/integration/instruments") return Response.json(INSTRUMENTS);
      if (path === "/api/integration/source" && method === "PUT") return Response.json({ ...SOURCE, rating_source: "integration" });
      if (path === "/api/integration/source") return Response.json(SOURCE);
      if (path === "/api/integration/levels/Operations%20Lead" && method === "PUT") return saveLevel();
      if (path === "/api/integration/levels/Operations%20Lead") return Response.json(WEIGHTS);
      if (path === "/api/integration/lookup/fill") return Response.json(LOOKUP);
      if (path === "/api/integration/lookup") return Response.json(LOOKUP);
      if (path === "/api/narratives/rating-levels") return Response.json(RATING_LEVELS);
      if (path === "/api/narratives/library") return Response.json({ levels: [{ level: LEVEL, competencies: [] }], rating_levels: RATING_LEVELS });
      return Response.json([]);
    }),
  );
  writeReviewer("Jordan Lee");
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(() => root.unmount());
  host.remove();
  queryClient.clear();
  writeReviewer("");
  vi.unstubAllGlobals();
});

async function show(page: ReactNode, ready: () => void) {
  const router = createMemoryRouter([{ path: "/", element: page }]);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await until(ready);
}

async function until(check: () => void) {
  await act(async () => {
    await vi.waitFor(check, WAIT);
  });
}

const buttonNamed = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);
const sent = (method: string, path: string) => calls.filter((call) => call.method === method && call.url === path);

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function press(input: HTMLElement, key: string) {
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}
/** Picks an option of a ui `Select` through react-aria's hidden native select. */
function pick(select: HTMLSelectElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("InstrumentsPage", () => {
  const rowOf = (code: string) => [...host.querySelectorAll("tbody tr")].find((tr) => tr.textContent?.includes(code))!;

  it("reorders the instruments, toggles one, keeps one with results, and saves the list with the reviewer", async () => {
    await show(<InstrumentsPage />, () => expect(host.querySelectorAll("tbody tr")).toHaveLength(3));
    expect(rowOf("INT").textContent).toContain("Levels 1–5 · red ≤ 2 · green ≥ 4");
    expect(rowOf("SIM").textContent).toContain("2 participants");
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Remove SIM (it has results)"]')!.disabled).toBe(true);

    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Move PQ up"]')!.click());
    expect([...host.querySelectorAll("tbody tr")].map((tr) => tr.querySelector(".mono")?.textContent)).toEqual(["SIM", "PQ", "INT"]);
    await act(async () => rowOf("PQ").querySelector<HTMLInputElement>('input[role="switch"]')!.click());
    await act(async () => buttonNamed("Save changes")!.click());
    await until(() => expect(sent("PUT", "/api/integration/instruments")).toHaveLength(1));
    const body = sent("PUT", "/api/integration/instruments")[0].body as { instruments: { code: string; required: boolean }[]; reviewer: string };
    expect(body.reviewer).toBe("Jordan Lee");
    expect(body.instruments.map((item) => [item.code, item.required])).toEqual([
      ["SIM", true],
      ["PQ", true],
      ["INT", true],
    ]);
    expect(body.instruments[2]).toEqual({
      code: "INT",
      name: "Interview",
      description: "",
      scope: "key_action",
      kind: "level",
      required: true,
      level_min: 1,
      level_max: 5,
      red_to: 2,
      green_from: 4,
    });
  });

  it("adds a level instrument through its dialog, once its bands make sense", async () => {
    await show(<InstrumentsPage />, () => expect(host.querySelectorAll("tbody tr")).toHaveLength(3));
    await act(async () => buttonNamed("Add an instrument", host)!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const field = (label: string) => [...dialog.querySelectorAll<HTMLInputElement>("input")].find((input) => input.labels?.[0]?.textContent === label)!;
    await act(async () => type(field("Code"), "ge"));
    expect(field("Code").value).toBe("GE");
    await act(async () => type(field("Name"), "Group exercise"));
    await act(async () => pick(dialog.querySelectorAll("select")[1] as HTMLSelectElement, "level"));
    await until(() => expect(field("Red up to")).toBeTruthy());
    await act(async () => type(field("Red up to"), "4"));
    await act(async () => type(field("Green from"), "3"));
    await act(async () => buttonNamed("Add", dialog)!.click());
    expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("The levels run lowest ≤ red up to < green from ≤ highest.");
    await act(async () => type(field("Red up to"), "2"));
    await act(async () => type(field("Green from"), "4"));
    await act(async () => buttonNamed("Add", dialog)!.click());
    await until(() => expect(host.querySelectorAll("tbody tr")).toHaveLength(4));
    expect(rowOf("GE").textContent).toContain("Group exercise");
    expect(document.querySelector(".save-bar")?.hasAttribute("data-show")).toBe(true);
  });

  it("asks before switching where ratings come from, saying what changes", async () => {
    await show(<InstrumentsPage />, () => expect(buttonNamed("Integration of instrument results", host)).toBeTruthy());
    await act(async () => buttonNamed("Integration of instrument results", host)!.click());
    const confirm = document.querySelector('[role="alertdialog"]')!;
    expect(confirm.textContent).toContain("The imported ratings and marks of 3 participants are deleted.");
    expect(confirm.textContent).toContain("2 participants with instrument results get what integration computed (1 final · 1 pending)");
    await act(async () => buttonNamed("Switch", confirm)!.click());
    await until(() => expect(sent("PUT", "/api/integration/source")).toHaveLength(1));
    expect(sent("PUT", "/api/integration/source")[0].body).toEqual({ rating_source: "integration", reviewer: "Jordan Lee" });
  });
});

describe("WeightsPage", () => {
  const group = (label: string) => host.querySelector<HTMLElement>(`[role="group"][aria-label="${label}"]`)!;
  const percentField = (within: HTMLElement, name: string) => within.querySelector<HTMLInputElement>(`input[aria-label="${name} weight, percent"]`)!;
  const segment = (label: string, option: string) => buttonNamed(option, host.querySelector(`[aria-label="${label}"]`)!)!;

  it("keeps each set at 100%, inherits greyed, and saves the whole level with its revision", async () => {
    await show(<WeightsPage />, () => expect(group("Default set")).toBeTruthy());
    const rest = () => group("Default set").querySelector('output[aria-label="Questionnaire (PQ): the rest"]')!.textContent;
    expect(rest()).toBe("20%");
    const sim = percentField(group("Default set"), "Simulation (SIM)");
    await act(async () => type(sim, "45.55"));
    await act(async () => press(sim, "Enter"));
    expect(sim.value).toBe("45.6");
    expect(rest()).toBe("24.4%");
    await act(async () => type(sim, "90"));
    await act(async () => press(sim, "Enter"));
    expect(sim.value).toBe("70");
    expect(rest()).toBe("0%");

    // PLAN-1 inherits PLAN's custom set, SOLVE-1 the default one: read-only.
    expect(host.querySelector('[role="img"][aria-label="PLAN-1: PLAN\'s set: SIM 100%, INT 0%, PQ 0%"]')).toBeTruthy();
    expect(host.querySelector('[role="img"][aria-label="SOLVE-1: the default set: SIM 70%, INT 30%, PQ 0%"]')).toBeTruthy();

    // A custom set starts from what it inherited, and is kept while turned off.
    await act(async () => segment("Solving Problems: weights", "Custom").click());
    const solve = percentField(group("SOLVE's set"), "Interview (INT)");
    expect(solve.value).toBe("30");
    await act(async () => type(solve, "10"));
    await act(async () => press(solve, "Enter"));
    await act(async () => segment("Solving Problems: weights", "Default").click());
    expect(group("SOLVE's set")).toBeNull();
    await act(async () => segment("Solving Problems: weights", "Custom").click());
    expect(percentField(group("SOLVE's set"), "Interview (INT)").value).toBe("10");
    await act(async () => segment("PLAN-2: weights", "Competency").click());

    await act(async () => buttonNamed("Save changes")!.click());
    await until(() => expect(sent("PUT", "/api/integration/levels/Operations%20Lead")).toHaveLength(1));
    expect(sent("PUT", "/api/integration/levels/Operations%20Lead")[0].body).toEqual({
      revision: 3,
      colour_value: 0.75,
      neutral_band: 0.2,
      default: { SIM: 700, INT: 300 },
      competencies: { PLAN: { SIM: 1000 }, SOLVE: { SIM: 700, INT: 100, PQ: 200 } },
      key_actions: {},
      reviewer: "Jordan Lee",
    });
  });

  it("says when someone saved the level first, and reloads it on request", async () => {
    saveLevel = () => Response.json({ detail: "Someone saved level Operations Lead's weights since you loaded them (by Sam): reload to see their change." }, { status: 409 });
    await show(<WeightsPage />, () => expect(group("Default set")).toBeTruthy());
    const colour = host.querySelector<HTMLInputElement>('input[type="number"]')!;
    await act(async () => type(colour, "0.8"));
    await act(async () => buttonNamed("Save changes")!.click());
    await until(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("Someone saved level Operations Lead's weights"));
    const reads = () => calls.filter((call) => call.method === "GET" && call.url === "/api/integration/levels/Operations%20Lead").length;
    const before = reads();
    await act(async () => buttonNamed("Reload, dropping my changes", host)!.click());
    await until(() => expect(reads()).toBe(before + 1));
    expect(host.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe("0.75");
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("LookupPage", () => {
  it("has a tab per key action count, shows the empty combinations, and saves a rating", async () => {
    await show(<LookupPage />, () => expect(host.querySelectorAll("tbody tr")).toHaveLength(6));
    const tabs = [...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
    expect(tabs).toEqual(["2 key actions · 3 empty", "3 key actions · 10 empty"]);
    expect(host.querySelectorAll("tbody tr[data-empty]")).toHaveLength(3);
    const row = host.querySelector("tbody tr[data-empty]")!;
    expect(row.querySelector("button")!.textContent).toBe("No rating");
    expect(row.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe("1 red, 0 yellow, 1 green");
    expect(host.querySelector("tbody tr button")!.textContent).toBe("Not yet (1)");

    await act(async () => pick(row.querySelector("select")!, "2"));
    expect(host.querySelectorAll("tbody tr[data-empty]")).toHaveLength(2);
    await act(async () => buttonNamed("Save changes")!.click());
    await until(() => expect(sent("PUT", "/api/integration/lookup")).toHaveLength(1));
    const body = sent("PUT", "/api/integration/lookup")[0].body as { rows: unknown[]; reviewer: string };
    expect(body.reviewer).toBe("Jordan Lee");
    expect(body.rows).toEqual([
      { key_action_count: 2, red: 2, yellow: 0, green: 0, rating: 1 },
      { key_action_count: 2, red: 1, yellow: 1, green: 0, rating: 1 },
      { key_action_count: 2, red: 1, yellow: 0, green: 1, rating: 2 },
      { key_action_count: 2, red: 0, yellow: 0, green: 2, rating: 3 },
    ]);
  });

  it("fills the empty combinations from the rule", async () => {
    await show(<LookupPage />, () => expect(host.querySelectorAll("tbody tr")).toHaveLength(6));
    await act(async () => buttonNamed("Fill empty from rule", host)!.click());
    await until(() => expect(sent("POST", "/api/integration/lookup/fill")).toHaveLength(1));
    expect(sent("POST", "/api/integration/lookup/fill")[0].body).toEqual({ counts: [2, 3], overwrite: false, reviewer: "Jordan Lee" });
  });
});
