// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { MODULE_CONFIGURE, MODULE_TABS, MODULES } from "../../app/modules";
import integration from "./module";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));

it("plugs three Configure pages into the shell, and no tab of its own", () => {
  expect(MODULES).toContain(integration);
  expect(MODULE_CONFIGURE.map((page) => [page.to, page.label])).toEqual(
    expect.arrayContaining([
      ["instruments", "Instruments"],
      ["weights", "Weights"],
      ["rating-lookup", "Rating lookup"],
    ]),
  );
  expect(integration).not.toHaveProperty("tabs");
  expect(integration).not.toHaveProperty("routes");
  expect(MODULE_TABS.map((tab) => tab.to)).not.toContain("/instruments");
});

it("loads each page lazily, as a component", async () => {
  const lazies = (integration.configure ?? []).map((entry) => entry.lazy);
  expect(lazies).toHaveLength(3);
  for (const lazy of lazies) {
    const loaded = await (lazy as () => Promise<{ Component?: unknown }>)();
    expect(typeof loaded.Component).toBe("function");
  }
});
