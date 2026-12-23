/** What Evals' page tests share: a page on a fake API, and finding things on it. */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { onTestFinished, vi } from "vitest";
import { queryClient } from "../../lib/query";

export type Sent = { method: string; url: string; body: unknown };

let router: ReturnType<typeof createMemoryRouter>;
/** The path of the page that is open. */
export const where = () => router.state.location.pathname;

/** Renders `page` at `url` (its route's `path`) with `api` answering GETs by path, and other
 *  requests through `write`, when it is given. Answers what the page sent. */
export async function renderPage(
  { path, url, page }: { path: string; url: string; page: ReactElement },
  api: Record<string, unknown>,
  write: (sent: Sent) => Response | undefined = () => undefined,
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (at: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const where = at.replace(/^\/api/, "").replace(/\?.*/, "");
    if (method !== "GET") {
      const one = { method, url: where, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body };
      sent.push(one);
      return write(one) ?? new Response(null, { status: 204 });
    }
    if (!(where in api)) return Response.json({ detail: "Not found." }, { status: 404 });
    const found = api[where];
    return Response.json(found, { headers: { "X-Total-Count": String(Array.isArray(found) ? found.length : 1) } });
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  onTestFinished(async () => {
    await act(() => root.unmount());
    queryClient.clear();
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });
  router = createMemoryRouter([{ path, element: page }, { path: "*", element: null }], { initialEntries: [url] });
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await settle();
  return sent;
}

/** Until the page has all it asked the API for, and has drawn it. What it draws may ask for
 *  more, so it has to be idle twice in a row. */
export async function settle() {
  for (let idle = 0; idle < 2; ) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    idle = queryClient.isFetching() || queryClient.isMutating() ? 0 : idle + 1;
  }
}
export const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
export const button = (name: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll<HTMLButtonElement>("button")].find((one) => (one.getAttribute("aria-label") ?? one.textContent?.trim()) === name);

export async function press(name: string, scope: ParentNode = document) {
  const found = button(name, scope);
  if (!found) throw new Error(`No button "${name}" in: ${[...scope.querySelectorAll("button")].map((one) => one.textContent).join(" | ")}`);
  await act(async () => found.click());
  await settle();
}

/** Types `text` in the field labelled `label`. */
export async function fill(label: string, text: string, scope: ParentNode = document) {
  const name = [...scope.querySelectorAll("label")].find((one) => one.textContent === label);
  const field = name && document.getElementById(name.htmlFor);
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) throw new Error(`No field "${label}"`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
