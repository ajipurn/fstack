// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { keys, queryClient } from "../../lib/query";
import { EVERY_PERMISSION, signIn } from "../../test/session";
import { EvalPage } from "./EvalPage";
import { button, dialog, fill, press, renderPage, settle, where, type Sent } from "./testApi";
import type { Eval, EvalCase } from "./types";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const ITEM: Eval = {
  id: "e1",
  prompt_key: "rewrite",
  name: "Tone",
  description: "",
  checks: [
    { kind: "contains", value: "Rp" },
    { kind: "judge", value: "It is polite." },
  ],
  revision: 3,
  prompt: {
    name: "Rewrite",
    active_version_id: "v1",
    versions: [
      { id: "v2", version: 2, status: "draft", note: "", variables: ["text"] },
      { id: "v1", version: 1, status: "published", note: "", variables: ["text"] },
    ],
  },
};
const CASES: EvalCase[] = [
  { id: "c1", position: 1, name: "Refund", variables: { text: "Hello" }, expected: "" },
  { id: "c2", position: 2, name: "", variables: { text: "Bye" }, expected: "" },
];
const PROVIDER = { id: "p1", name: "OpenAI", kind: "openai", base_url: "https://api.openai.com/v1", models: ["mini"], enabled: true };

const open = (api: Record<string, unknown> = {}, write?: (sent: Sent) => Response | undefined) =>
  renderPage(
    { path: "/evals/:evalId", url: "/evals/e1", page: <EvalPage /> },
    { "/evals/e1": ITEM, "/evals/e1/cases": CASES, "/evals/e1/runs": [], "/evals/e1/cases/c1": CASES[0], "/providers": [PROVIDER], "/providers/p1/models": [], ...api },
    write,
  );

it("runs the active version against the draft, and says first what that costs in calls", async () => {
  signIn();
  const sent = await open({}, () => Response.json({ id: "r1", set_id: "e1" }, { status: 201 }));
  await press("Run eval");
  expect(dialog()!.textContent).toContain("2 cases × 2 candidates, each answer judged: about 8 model calls.");
  await press("Remove candidate 2", dialog()!);
  expect(dialog()!.textContent).toContain("2 cases × 1 candidate, each answer judged: about 4 model calls.");
  await press("Add candidate", dialog()!);
  await press("Start run", dialog()!);
  const active = { prompt_version_id: "v1", provider_id: "p1", model: "mini", reasoning_effort: null };
  expect(sent).toEqual([{ method: "POST", url: "/evals/e1/runs", body: { candidates: [active, active], judge: { provider_id: "p1", model: "mini" } } }]);
  expect(where()).toBe("/evals/e1/runs/r1");
});

it("shows why a run can't start, in the dialog", async () => {
  signIn();
  await open({}, () => Response.json({ detail: "Two candidates are the same version on the same model." }, { status: 422 }));
  await press("Run eval");
  await press("Start run", dialog()!);
  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toBe("Two candidates are the same version on the same model.");
});

it.each([
  ["a case", { "/evals/e1/cases": [] }],
  ["a check", { "/evals/e1": { ...ITEM, checks: [] } }],
  ["a provider", { "/providers": [{ ...PROVIDER, enabled: false }] }],
])("keeps Run off without %s", async (_, api) => {
  signIn();
  await open(api);
  expect(button("Run eval")!.disabled).toBe(true);
});

it("keeps Run off for a role that can't see providers, without asking for them", async () => {
  signIn(EVERY_PERMISSION.filter((permission) => permission !== "providers.view"));
  await open();
  expect(button("Run eval")!.disabled).toBe(true);
  expect(queryClient.getQueryState(keys.providers)).toBeUndefined();
});

it("edits the checks, and asks for what one lacks before it saves", async () => {
  signIn();
  const sent = await open({}, ({ body }) => Response.json({ ...ITEM, ...(body as object) }));
  await press("Edit eval");
  await fill("What it looks for of check 2", " ", dialog()!);
  await press("Save eval", dialog()!);
  expect(sent).toEqual([]);
  expect(dialog()!.textContent).toContain("Fill this in, or remove the check.");
  await press("Remove check 1", dialog()!);
  await fill("What it looks for of check 1", "It is brief.", dialog()!);
  await press("Save eval", dialog()!);
  const body = { name: "Tone", description: "", revision: 3, checks: [{ kind: "judge", value: "It is brief." }] };
  expect(sent).toEqual([{ method: "PUT", url: "/evals/e1", body }]);
  expect(dialog()).toBeNull();
});

it("adds a case with every variable of the prompt, and its texts as typed", async () => {
  signIn();
  const sent = await open();
  await press("Add case");
  await fill("text", " Hi ", dialog()!);
  await press("Add case", dialog()!);
  expect(sent).toEqual([{ method: "POST", url: "/evals/e1/cases", body: { name: "", variables: { text: " Hi " }, expected: "" } }]);
});

it("imports a file, and shows what is off in it", async () => {
  signIn();
  const sent = await open({}, () => Response.json({ detail: "The file has no cases: its first row names the columns." }, { status: 422 }));
  await press("Import CSV");
  const input = dialog()!.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File(["text\n"], "cases.csv");
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await settle();
  expect(sent).toMatchObject([{ method: "POST", url: "/uploads/evals/e1/cases" }]);
  expect(dialog()!.querySelector('[role="alert"]')?.textContent).toContain("The file has no cases");
});

it("lets a role that only views read a case, and change nothing", async () => {
  signIn(EVERY_PERMISSION.filter((permission) => permission !== "evals.edit" && permission !== "evals.run"));
  await open();
  for (const name of ["Run eval", "Edit eval", "Delete eval", "Add case", "Import CSV"]) expect(button(name)).toBeUndefined();
  const row = [...document.querySelectorAll<HTMLElement>('[role="row"], tr')].find((one) => one.textContent?.includes("Refund"))!;
  await act(async () => row.querySelector<HTMLElement>("td, [role=rowheader], [role=gridcell]")!.click());
  await settle();
  expect(dialog()!.querySelector("textarea")!.readOnly).toBe(true);
  expect(button("Save case", dialog()!)).toBeUndefined();
});
