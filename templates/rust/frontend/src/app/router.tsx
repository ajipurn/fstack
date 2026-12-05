import { createBrowserRouter, Navigate } from "react-router";
import { Root } from "./Root";

// Each feature is its own chunk; the shell and kit load first.
export const router = createBrowserRouter([
  {
    element: <Root />,
    // Nothing while the first page's chunk loads: the shell paints with it. A component, as
    // React Router takes `hydrateFallbackElement: null` for none and warns.
    HydrateFallback: () => null,
    children: [
      { index: true, element: <Navigate to="/agent" replace /> },
      { path: "agent", lazy: async () => ({ Component: (await import("../features/agent/AgentPage")).AgentPage }) },
      { path: "agent/runs/:id", lazy: async () => ({ Component: (await import("../features/agent/RunPage")).RunPage }) },
      { path: "usage", lazy: async () => ({ Component: (await import("../features/usage/UsagePage")).UsagePage }) },
      {
        path: "configure",
        lazy: async () => ({ Component: (await import("../features/configure/ConfigureLayout")).ConfigureLayout }),
        children: [
          { index: true, element: <Navigate to="providers" replace /> },
          { path: "providers", lazy: async () => ({ Component: (await import("../features/configure/ProvidersPage")).ProvidersPage }) },
          { path: "models", lazy: async () => ({ Component: (await import("../features/configure/ModelsPage")).ModelsPage }) },
          { path: "prompts", lazy: async () => ({ Component: (await import("../features/prompts/PromptsPage")).PromptsPage }) },
          { path: "prompts/:key", lazy: async () => ({ Component: (await import("../features/prompts/PromptDetailPage")).PromptDetailPage }) },
          { path: "layout", lazy: async () => ({ Component: (await import("../features/configure/LayoutPage")).LayoutPage }) },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
