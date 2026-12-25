// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root as ReactRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../lib/query";
import { Root } from "./Root";

vi.mock("./AppShell", () => ({ AppShell: () => <p>The shell</p> }));

const badGateway = () => new Response("<h1>502 Bad Gateway</h1>", { status: 502, headers: { "Content-Type": "text/html" } });

let host: HTMLDivElement;
let root: ReactRoot;
let answer: () => Response;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async () => answer());
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function open() {
  await act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <Root />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await wait(100);
}

// A 502 used to show the sign-in page, for good: only a page load asked again.
it.each([
  ["opens the shell for who is signed in", () => Response.json({ csrf_token: "t", permissions: [] }), "The shell"],
  ["asks for the key when nobody is", () => Response.json({ detail: "Sign in." }, { status: 401 }), "Access key"],
])("waits while the API doesn't answer, then %s", async (_, back, shown) => {
  answer = badGateway;
  await open();
  await wait(30_000);
  expect(host.textContent).toContain("Waiting for the API");
  expect(host.textContent).not.toContain("Access key");

  answer = back;
  await wait(2000);
  expect(host.textContent).toContain(shown);
  expect(host.textContent).not.toContain("Waiting for the API");
});
