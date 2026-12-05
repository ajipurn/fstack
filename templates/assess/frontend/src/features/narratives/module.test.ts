// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { MODULE_CONFIGURE, MODULE_ROUTES, MODULE_TABS, MODULES } from "../../app/modules";
import narratives from "./module";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));

it("plugs the participants board, the narrative page and two Configure pages into the shell", () => {
  expect(MODULES).toContain(narratives);
  expect(MODULE_ROUTES.map((route) => route.path)).toEqual(expect.arrayContaining(["participants", "participants/:id"]));
  expect(MODULE_TABS).toContainEqual(expect.objectContaining({ to: "/participants", label: "Participants", group: "Workspace" }));
  expect(MODULE_CONFIGURE.map((page) => [page.to, page.label])).toEqual(
    expect.arrayContaining([
      ["narrative-library", "Narrative library"],
      ["rating-levels", "Rating levels"],
    ]),
  );
});

it("loads each page lazily, as a component", async () => {
  const lazies = [...(narratives.routes ?? []), ...(narratives.configure ?? [])].map((entry) => entry.lazy);
  expect(lazies).toHaveLength(4);
  for (const lazy of lazies) {
    const loaded = await (lazy as () => Promise<{ Component?: unknown }>)();
    expect(typeof loaded.Component).toBe("function");
  }
});
