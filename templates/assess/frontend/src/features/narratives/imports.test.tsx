// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { AddParticipantDialog, RatingsImportDialog } from "./imports";
import type { RatingsReport } from "./types";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock("../../ui/Morph", () => ({ Morph: ({ children }: { children: string | number }) => String(children) }));

const WAIT = { timeout: 5000 };
const REPORT: RatingsReport = {
  sheet: "Ratings",
  header_row: 2,
  columns: { competencies: ["PLAN", "TEAM"], notes: ["PLAN note"], key_actions: ["PLAN-1"], scores: [] },
  rows: 4,
  empty_rows: 1,
  matched: 2,
  unmatched: [
    { row: 5, email: "nobody@example.com", ref: null },
    { row: 6, email: null, ref: "X-9" },
  ],
  unmatched_count: 2,
  ratings: 4,
  marks: 2,
  notes: 1,
  import: { id: "i1", source_file: "Évaluation Q4.xlsx", imported_by: "Jordan Lee", imported_at: "2026-12-01T09:30:00Z" },
  participants: [
    { row: 3, participant_id: "p1", ref: "P-001", matched_by: "email", ratings: 2, marks: 1 },
    { row: 4, participant_id: "p2", ref: "P-002", matched_by: "ref", ratings: 2, marks: 1 },
  ],
};

let host: HTMLDivElement;
let root: Root;
let calls: { method: string; url: string; body: unknown; headers: Record<string, string> }[];

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
      calls.push({ method, url, body, headers: (init.headers ?? {}) as Record<string, string> });
      if (url === "/api/narratives/ratings" && method === "POST") return Response.json(REPORT);
      if (url === "/api/narratives/participants" && method === "POST") return Response.json({ ref: "P-007" }, { status: 201 });
      return Response.json([]);
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
});

const render = (node: ReactNode) => act(async () => root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>));
const buttonNamed = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);

describe("RatingsImportDialog", () => {
  it("sends the workbook with its name and the reviewer in headers, then reports the rows that matched nobody", async () => {
    await render(<RatingsImportDialog open onOpenChange={() => {}} reviewer="Jordan Lee" />);
    const dialog = document.querySelector('[role="dialog"]')!;
    const input = dialog.querySelector<HTMLInputElement>('input[type="file"]')!;
    const file = new File(["xlsx"], "Évaluation Q4.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => buttonNamed("Import", dialog)!.click());
    await act(async () => {
      await vi.waitFor(() => expect(dialog.textContent).toContain("Matched 2 participants"), WAIT);
    });

    const [sent] = calls.filter((call) => call.method === "POST");
    expect(sent.url).toBe("/api/narratives/ratings"); // nothing in the query: the access log keeps it
    expect(sent.headers).toMatchObject({ "X-Filename": "%C3%89valuation%20Q4.xlsx", "X-Reviewer": "Jordan%20Lee" });
    expect(sent.body).toBe(file);
    expect(dialog.textContent).toContain("2 rows match no participant");
    const table = dialog.querySelector('[aria-label="Rows that match no participant"]')!;
    const rows = [...table.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td, th")].map((cell) => cell.textContent));
    expect(rows).toEqual([
      ["5", "nobody@example.com", "—"],
      ["6", "—", "X-9"],
    ]);
    expect(dialog.textContent).toContain("Matched by refP-002");
  });
});

describe("AddParticipantDialog", () => {
  it("follows the board's level until one is picked", async () => {
    const levels = ["Level A", "Level B"];
    await render(<AddParticipantDialog open={false} onOpenChange={() => {}} reviewer="Jordan Lee" levels={levels} level="Level A" />);
    await render(<AddParticipantDialog open onOpenChange={() => {}} reviewer="Jordan Lee" levels={levels} level="Level B" />);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector(".select")?.textContent).toContain("Level B");
  });
});
