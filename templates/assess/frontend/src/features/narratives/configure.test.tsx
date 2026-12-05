// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notify } from "../../lib/notify";
import { queryClient } from "../../lib/query";
import { LibraryPage } from "./LibraryPage";
import { RatingLevelsPage } from "./RatingLevelsPage";
import { writeReviewer } from "./reviewer";
import type { Library, LibraryReport, RatingLevel } from "./types";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));

// Generous: these tests share the machine with every other suite.
const WAIT = { timeout: 5000 };

const LEVELS: RatingLevel[] = [
  { score: 1, label: "Not yet", interpretation: "Rarely shows it.", band_start: 1, band_end: 1.5, updated_by: "example", updated_at: "2026-12-01T09:00:00Z" },
  { score: 2, label: "Developing", interpretation: "Shows it sometimes.", band_start: 1.5, band_end: 2.5, updated_by: "example", updated_at: "2026-12-01T09:00:00Z" },
];

const items = (prefix: string) => [1, 2].map((item_no) => ({ item_no, text: `${prefix} ${item_no}.` }));
const LIBRARY: Library = {
  levels: [
    {
      level: "Operations Lead",
      source_file: "library.xlsx",
      imported_by: "Jordan Lee",
      imported_at: "2026-12-01T09:00:00Z",
      counts: { competencies: 1, key_actions: 2, items: 6 },
      without_activity: ["SOLVE-2"],
      competencies: [
        {
          code: "SOLVE",
          name: "Solving Problems",
          definition: "Finds the causes of problems.",
          digest: "x",
          lists: { strengths: items("Strength"), development: items("Development"), advice: items("Advice") },
          key_actions: [
            { code: "SOLVE-1", name: "Finds the cause", activity: "finding the cause" },
            { code: "SOLVE-2", name: "Checks the fix", activity: null },
          ],
        },
      ],
    },
  ],
  rating_levels: LEVELS,
};

const REPORT = (dryRun: boolean): LibraryReport => ({
  dry_run: dryRun,
  source_file: "framework.xlsx",
  source_sha256: "abcdef0123456789",
  levels: [
    {
      level: "Operations Lead",
      new: false,
      competencies: [{ code: "SOLVE", name: "Solving Problems", status: "changed", items_changed: true, items: { strengths: 2, development: 2, advice: 3 }, digest: "y" }],
      key_actions: { count: 2, added: [], changed: ["SOLVE-1"], without_activity: ["SOLVE-2"] },
      removed: { competencies: [], key_actions: [] },
    },
  ],
  rating_levels: null,
});

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown; headers: Record<string, string> }[];
let saveLevels: () => Response;
let settings: () => Response;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  saveLevels = () => Response.json({ count: 2, changed: true, levels: LEVELS });
  settings = () => Response.json({ language: "en", languages: [{ code: "en", name: "English" }, { code: "id", name: "Indonesian" }] });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      calls.push({ method, url, body, headers: (init.headers ?? {}) as Record<string, string> });
      const path = url.split("?")[0];
      if (path === "/api/narratives/rating-levels" && method === "PUT") return saveLevels();
      if (path === "/api/narratives/rating-levels") return Response.json(LEVELS);
      if (path === "/api/narratives/library" && method === "POST") return Response.json(REPORT(url.includes("dry_run=true")));
      if (path === "/api/narratives/library") return Response.json(LIBRARY);
      if (path === "/api/narratives/settings") return settings();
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

function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("RatingLevelsPage", () => {
  it("edits the levels, says what is wrong, and saves them with the reviewer", async () => {
    await show(<RatingLevelsPage />, () => expect(host.querySelectorAll("tbody tr")).toHaveLength(2));
    const label = host.querySelector<HTMLInputElement>('input[aria-label="Label, row 1"]')!;
    expect(label.value).toBe("Not yet");
    await act(async () => type(label, "Emerging"));
    await act(async () => type(host.querySelector<HTMLInputElement>('input[aria-label="Band to, row 1"]')!, "2"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Row 2: its band overlaps the band of row 1.");
    await act(async () => type(host.querySelector<HTMLInputElement>('input[aria-label="Band to, row 1"]')!, "1.5"));
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await act(async () => buttonNamed("Save changes")!.click());
    await until(() => expect(calls.find((call) => call.method === "PUT")).toBeTruthy());
    expect(calls.find((call) => call.method === "PUT")!.body).toEqual({
      reviewer: "Jordan Lee",
      levels: [
        { score: 1, label: "Emerging", interpretation: "Rarely shows it.", band_start: 1, band_end: 1.5 },
        { score: 2, label: "Developing", interpretation: "Shows it sometimes.", band_start: 1.5, band_end: 2.5 },
      ],
    });
  });

  it("says once why the levels weren't saved: on the save bar, without a toast too", async () => {
    const toast = vi.spyOn(notify, "error");
    saveLevels = () => Response.json({ detail: "Score 2 is in use by ratings: keep it." }, { status: 422 });
    await show(<RatingLevelsPage />, () => expect(host.querySelectorAll("tbody tr")).toHaveLength(2));
    await act(async () => type(host.querySelector<HTMLInputElement>('input[aria-label="Label, row 1"]')!, "Emerging"));
    await act(async () => buttonNamed("Save changes")!.click());
    await until(() => expect(document.body.textContent).toContain("Score 2 is in use by ratings: keep it."));
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("LibraryPage", () => {
  it("shows each competency's lists and key actions, flagging the ones without an activity phrase", async () => {
    await show(<LibraryPage />, () => expect(host.textContent).toContain("Solving Problems"));
    const text = host.textContent ?? "";
    expect(text).toContain("Strength 1.");
    expect(text).toContain("Advice 2.");
    expect(text).toContain("finding the cause");
    expect(text).toContain("none: uses the name");
    expect(text).toContain("SOLVE-2 have none");
  });

  it("checks a workbook first, then imports it", async () => {
    await show(<LibraryPage />, () => expect(host.textContent).toContain("Solving Problems"));
    await act(async () => buttonNamed("Import workbook", host)!.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["xlsx"], "framework.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await until(() => expect(dialog.textContent).toContain("Checked: nothing is written until you import it."));
    const posts = () => calls.filter((call) => call.method === "POST");
    expect(posts().map((call) => call.url)).toEqual(["/api/narratives/library?dry_run=true"]);
    expect(posts()[0].headers).toMatchObject({ "X-Filename": "framework.xlsx", "X-Reviewer": "Jordan%20Lee" });
    expect(dialog.textContent).toContain("items changed");

    await act(async () => buttonNamed("Import", dialog)!.click());
    await until(() => expect(dialog.textContent).toContain("Imported framework.xlsx."));
    expect(posts()[1].url).toBe("/api/narratives/library");
    expect(posts()[1].headers).toMatchObject({ "X-Filename": "framework.xlsx", "X-Reviewer": "Jordan%20Lee" });
  });

  it("says when the output language can't be read", async () => {
    settings = () => Response.json({ detail: "Not allowed." }, { status: 403 });
    await show(<LibraryPage />, () => expect(host.textContent).toContain("Solving Problems"));
    await until(() => expect(host.textContent).toContain("Can't read the output language"));
    expect(host.textContent).toContain("Not allowed.");
  });
});
