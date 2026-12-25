// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider, type RouteObject } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PageError } from "./PageError";
import { router } from "./router";

vi.mock("./Root", () => ({
  Root: () => (
    <>
      <nav>The shell</nav>
      <Outlet />
    </>
  ),
}));
vi.mock("../features/prompts/PromptsPage", () => {
  throw new Error("No such file");
});
vi.mock("../features/usage/UsagePage", () => ({
  UsagePage: () => {
    throw new Error("No such chart");
  },
}));

let host: HTMLDivElement;
let root: Root;
let up: boolean;
const fetched = vi.fn(async () => {
  if (!up) throw new TypeError("Failed to fetch");
  return new Response(null);
});
const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetched);
  up = false;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A page whose files don't load, as a build tells of it: Vite's event, then the rejection. */
const missing: RouteObject = {
  path: "/widgets",
  lazy: async () => {
    const error = new TypeError("Failed to fetch dynamically imported module");
    window.dispatchEvent(Object.assign(new Event("vite:preloadError"), { payload: error }));
    throw error;
  },
};
async function openMissing() {
  const pages = createMemoryRouter([{ ErrorBoundary: PageError, children: [missing, { path: "/", element: <p>Start</p> }] }], {
    initialEntries: ["/widgets"],
  });
  await act(() => root.render(<RouterProvider router={pages} />));
  await wait(100);
  return pages;
}

it("loads the dashboard again once its server answers, when a page's files didn't load", async () => {
  await openMissing();
  expect(host.textContent).toContain("Trying again…");
  await wait(20_000);
  expect(fetched).toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled(); // it would leave the browser's own error page

  up = true;
  await wait(5000);
  expect(reload).toHaveBeenCalledOnce();
});

it("leaves the page alone once the viewer has gone to another", async () => {
  const pages = await openMissing();
  await act(() => pages.navigate("/"));
  up = true;
  await wait(20_000);
  expect(host.textContent).toBe("Start");
  expect(reload).not.toHaveBeenCalled();
});

it.each([
  ["whose code fails to load", "/prompts", ""],
  ["that breaks as it renders", "/usage", "No such chart"],
])("shows a page %s inside the shell, and doesn't load that again by itself", async (_, path, why) => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
  up = true;
  await act(() => root.render(<RouterProvider router={router} />));
  await act(() => router.navigate(path));
  await wait(20_000);
  expect(host.textContent).toContain("The shell");
  expect(host.textContent).toContain(`This page didn’t open${why}`);
  expect(reload).not.toHaveBeenCalled();
  logged.mockRestore();
});
