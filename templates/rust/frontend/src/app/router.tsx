import { createBrowserRouter, Navigate } from "react-router";
import { Root } from "./Root";

// Each feature is its own chunk; the shell and kit load first.
export const router = createBrowserRouter([
  {
    element: <Root />,
    hydrateFallbackElement: null,
    children: [
      { index: true, element: <Navigate to="/agent" replace /> },
      { path: "agent", lazy: async () => ({ Component: (await import("../features/agent/AgentPage")).AgentPage }) },
      { path: "agent/runs/:id", lazy: async () => ({ Component: (await import("../features/agent/RunPage")).RunPage }) },
      { path: "usage", lazy: async () => ({ Component: (await import("../features/usage/UsagePage")).UsagePage }) },
      {
        path: "configure",
        lazy: async () => ({ Component: (await import("../features/configure/ConfigureLayout")).ConfigureLayout }),
        children: [
          { index: true, element: <Navigate to="layout" replace /> },
          { path: "layout", lazy: async () => ({ Component: (await import("../features/configure/LayoutPage")).LayoutPage }) },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
