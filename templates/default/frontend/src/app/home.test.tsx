// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { queryClient } from "../lib/query";
import type { Permission } from "../lib/types";
import { signIn } from "../test/session";
import { overviewPath, projectTabs } from "./home";
import type { Module } from "./modules";
import type { Tab } from "./NavTabs";
import { router } from "./router";

// The dashboard of a project whose one module opens it on a page of its own and hides the
// Playground. The project's real modules are left out: what they choose doesn't matter here.
vi.mock("./modules", async (load) => {
  const widgets: Module = {
    routes: [{ path: "widgets", Component: () => <p>Widgets page</p> }],
    tabs: [{ to: "/widgets", label: "Widgets", group: "Workspace" }],
    access: { "/widgets": ["widgets.view"] },
    home: "/widgets",
    hide: ["playground"],
  };
  return {
    ...(await load<typeof import("./modules")>()),
    MODULES: [widgets],
    MODULE_ROUTES: widgets.routes,
    MODULE_TABS: widgets.tabs,
    MODULE_CONFIGURE: [],
    MODULE_ACCESS: widgets.access,
    MODULE_HOME: widgets.home,
    MODULE_HIDDEN: widgets.hide,
  };
});
vi.mock("../features/overview/OverviewPage", () => ({ OverviewPage: () => <p>Overview page</p> }));
vi.mock("../features/playground/PlaygroundPage", () => ({ PlaygroundPage: () => <p>Playground page</p> }));

const tab = (to: string): Tab => ({ to, label: to, group: to === "/configure" ? "Settings" : "Workspace" });
const TABS = ["/", "/playground", "/widgets", "/prompts", "/usage", "/configure"].map(tab);
const paths = (...choice: Parameters<typeof overviewPath>) => projectTabs(TABS, ...choice).map((item) => item.to);

describe("the navigation", () => {
  it("is the core's, Overview at the start, when no module says otherwise", () => {
    expect(projectTabs(TABS, {})).toEqual(TABS);
    expect(overviewPath({})).toBe("/");
  });

  it("has the home's tab first, a core page's too, and Overview on a path of its own", () => {
    expect(paths({ home: "/widgets" })).toEqual(["/widgets", "/overview", "/playground", "/prompts", "/usage", "/configure"]);
    expect(paths({ home: "/usage" })).toEqual(["/usage", "/overview", "/playground", "/widgets", "/prompts", "/configure"]);
    expect(overviewPath({ home: "/widgets" })).toBe("/overview");
  });

  it("leaves out the core pages that are hidden, with a home or without", () => {
    expect(paths({ hide: ["overview", "prompts"] })).toEqual(["/playground", "/widgets", "/usage", "/configure"]);
    expect(paths({ home: "/widgets", hide: ["overview", "playground", "usage"] })).toEqual(["/widgets", "/prompts", "/configure"]);
    expect(overviewPath({ hide: ["overview"] })).toBeUndefined();
    expect(overviewPath({ home: "/widgets", hide: ["overview"] })).toBeUndefined();
  });
});

describe("the dashboard of a project that opens on /widgets and hides the Playground", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const api: Record<string, unknown> = { "/api/settings": { nav_position: "top" }, "/api/health": { status: "ok" } };
    vi.stubGlobal("fetch", async (url: string) => Response.json(api[url] ?? []));
  });

  /** What a key that holds `held` sees at `path`, once its page says `text`. */
  async function open(path: string, held: Permission[], text: string) {
    signIn(held);
    await router.navigate(path);
    const root = createRoot(document.body.appendChild(document.createElement("div")));
    onTestFinished(async () => {
      await act(() => root.unmount());
      queryClient.clear();
      document.body.innerHTML = "";
      vi.unstubAllGlobals();
    });
    await act(async () =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      ),
    );
    await act(() => vi.waitFor(() => expect(document.querySelector("main")?.textContent).toContain(text), { timeout: 4000 }));
    return {
      at: router.state.location.pathname,
      tabs: [...document.querySelectorAll('nav[aria-label="Main"] a')].map((a) => a.getAttribute("href")),
    };
  }

  it("goes from the start to its home", async () => {
    const { at, tabs } = await open("/", ["widgets.view", "usage.view", "playground.use", "prompts.view"], "Widgets page");
    expect(at).toBe("/widgets");
    expect(tabs).toEqual(["/widgets", "/overview", "/prompts", "/usage", "/configure"]);
  });

  it("starts a role that can't open the home on the first page it can", async () => {
    const { at, tabs } = await open("/", ["usage.view"], "Overview page");
    expect(at).toBe("/overview");
    expect(tabs).toEqual(["/overview", "/usage", "/configure"]);
  });

  it("keeps Overview, at its own path, from a role that can't see usage", async () => {
    expect((await open("/overview", ["widgets.view"], "Your role can’t open this page")).at).toBe("/overview");
  });

  it("still opens a hidden page at its path, for the links to it", async () => {
    expect((await open("/playground", ["playground.use"], "Playground page")).at).toBe("/playground");
  });
});
