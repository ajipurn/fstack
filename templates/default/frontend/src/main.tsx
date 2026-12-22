import { QueryClientProvider } from "@tanstack/react-query";
import { NotchToaster } from "notch-toast";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { router } from "./app/router";
import { sessionQuery } from "./app/session";
import { queryClient } from "./lib/query";
import { initSound } from "./lib/sound";
import "./styles/index.css";
import { BodyScrollbars } from "./ui";

initSound();
void queryClient.prefetchQuery(sessionQuery);

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <BodyScrollbars />
    <RouterProvider router={router} />
    <NotchToaster position="top-center" mode="attached" animation="fluid" />
  </QueryClientProvider>,
);
