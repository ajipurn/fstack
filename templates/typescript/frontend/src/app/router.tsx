import { createBrowserRouter, Navigate } from "react-router";
import { Skeleton } from "../ui";
import { Root } from "./Root";

// Each feature is its own chunk; the shell and kit load first.
export const router = createBrowserRouter([
  {
    element: <Root />,
    hydrateFallbackElement: <main className="page"><Skeleton className="h-64" /></main>,
    children: [
      { index: true, lazy: async () => ({ Component: (await import("../features/overview/OverviewPage")).OverviewPage }) },
      { path: "run", lazy: async () => ({ Component: (await import("../features/run/RunPage")).RunPage }) },
      { path: "usage", lazy: async () => ({ Component: (await import("../features/usage/UsagePage")).UsagePage }) },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);
