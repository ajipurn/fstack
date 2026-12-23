// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useRequeueJob } from "./hooks";
import { queryClient } from "./query";

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
});

it("reads the run a job carries on again, once the job was run again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 202, headers: { "Content-Type": "application/json" } }));
  function RunAgain() {
    const requeue = useRequeueJob();
    return (
      <button type="button" onClick={() => requeue.mutate("j1")}>
        Run again
      </button>
    );
  }
  const run = ["a feature", "its run"];
  queryClient.setQueryData(run, { status: "failed" });
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RunAgain />
      </QueryClientProvider>,
    ),
  );
  await act(async () => host.querySelector("button")!.click());
  await vi.waitFor(() => expect(queryClient.getQueryState(run)!.isInvalidated).toBe(true));
  await act(async () => root.unmount());
});
