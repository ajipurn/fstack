import { createBrowserRouter, Navigate, redirect, type RouteObject } from "react-router";
import { OVERVIEW } from "./home";
import { MODULE_CONFIGURE, MODULE_ROUTES } from "./modules";
import { PageError } from "./PageError";
import { Root } from "./Root";

const overview = async () => ({ Component: (await import("../features/overview/OverviewPage")).OverviewPage });

/** The pages, under a route that shows in place of one that failed, inside the shell. A page
 *  can't bring its own: the router doesn't draw it while the page's code is missing. */
const pages = (children: RouteObject[]): RouteObject[] => [{ ErrorBoundary: PageError, children }];

// Each feature is its own chunk; the shell and kit load first. Modules' pages (./modules.ts)
// lead each list, away from where yours go: routes on different paths match by how specific
// they are, not by their position. Two on one path would match by position, the first
// shadowing the other, so every path is used once (router.test.ts).
export const router = createBrowserRouter([
  {
    element: <Root />,
    // Nothing while the first page's chunk loads: the shell paints with it. A component, as
    // React Router takes `hydrateFallbackElement: null` for none and warns.
    HydrateFallback: () => null,
    children: pages([
      ...MODULE_ROUTES,
      // Overview is the start, unless a module opens the dashboard elsewhere (./home.ts): the
      // shell then sends "/" on.
      { index: true, ...(OVERVIEW === "/" ? { lazy: overview } : { element: null }) },
      ...(OVERVIEW === "/overview" ? [{ path: "overview", lazy: overview }] : []),
      { path: "playground", lazy: async () => ({ Component: (await import("../features/playground/PlaygroundPage")).PlaygroundPage }) },
      // The Run page became the Playground: old links (and ?prompt=) land there.
      { path: "run", loader: ({ request }) => redirect(`/playground${new URL(request.url).search}`) },
      { path: "prompts", lazy: async () => ({ Component: (await import("../features/prompts/PromptsPage")).PromptsPage }) },
      { path: "prompts/:key", lazy: async () => ({ Component: (await import("../features/prompts/PromptDetailPage")).PromptDetailPage }) },
      { path: "usage", lazy: async () => ({ Component: (await import("../features/usage/UsagePage")).UsagePage }) },
      {
        path: "configure",
        lazy: async () => ({ Component: (await import("../features/configure/ConfigureLayout")).ConfigureLayout }),
        children: [
          ...MODULE_CONFIGURE.map(({ to, lazy }) => ({ path: to, lazy })),
          { index: true, lazy: async () => ({ Component: (await import("../features/configure/ConfigureLayout")).ConfigureIndex }) },
          { path: "providers", lazy: async () => ({ Component: (await import("../features/configure/ProvidersPage")).ProvidersPage }) },
          { path: "models", lazy: async () => ({ Component: (await import("../features/configure/ModelsPage")).ModelsPage }) },
          { path: "appearance", lazy: async () => ({ Component: (await import("../features/configure/AppearancePage")).AppearancePage }) },
          // The page was Layout before it held the theme too.
          { path: "layout", element: <Navigate to="../appearance" replace /> },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ]),
  },
]);
