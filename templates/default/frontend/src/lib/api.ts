/**
 * Same-origin JSON client. The Vite proxy (dev) / reverse proxy (prod) serves /api.
 * A body is sent as JSON, but a Blob (a File the user picked) goes as it is, as its own
 * type: `upload(path, file)`. The API reads such a raw body itself, so it needs no
 * multipart parser.
 */

export const SIGNED_OUT = "app:signed-out";

let csrf = "";
export function setCsrf(token: string) {
  if (token !== csrf) answers.clear(); // another session's
  csrf = token;
}

/**
 * The last answer of each GET and its ETag, kept a minute past its last use. A page that waits
 * for a run asks for the same long answer every 1.5 s, and while nothing changed the API
 * answers 304 without a body. The browser can't do that by itself: API answers are no-store.
 * Kept as text, so that each caller gets an object of its own.
 */
const answers = new Map<string, { tag: string; text: string; at: number }>();
const KEPT_MS = 60_000; // the slowest poll comes every 15 s

function keep(path: string, tag: string, text: string) {
  const at = Date.now();
  for (const [other, answer] of answers) if (at - answer.at > KEPT_MS) answers.delete(other);
  answers.set(path, { tag, text, at });
}

export type Issue = { field: string; message: string };

export class ApiError extends Error {
  readonly status: number;
  readonly issues: Issue[];
  constructor(status: number, message: string, issues: Issue[] = []) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.issues = issues;
  }
}

function detailOf(payload: unknown, status: number): string {
  if (payload && typeof payload === "object" && "detail" in payload) {
    const detail = (payload as { detail: unknown }).detail;
    if (typeof detail === "string" && detail.trim()) return detail;
  }
  if (status === 0) return "Can’t reach the API. Is `uv run tasks.py api` running?";
  return `Request failed (${status}).`;
}

function failure(path: string, status: number, payload: unknown): ApiError {
  if (status === 401 && !path.startsWith("/auth/")) window.dispatchEvent(new Event(SIGNED_OUT));
  const issues = (payload as { issues?: Issue[] } | null)?.issues ?? [];
  return new ApiError(status, detailOf(payload, status), issues);
}

type Init = { method?: string; body?: unknown; signal?: AbortSignal };

export async function api<T>(path: string, init: Init = {}): Promise<T> {
  return (await request<T>(path, init)).payload;
}

/** One page of a list and how many there are in all (the API's X-Total-Count). */
export type Page<T> = { items: T[]; total: number };

/** `GET /api{path}` of a paged list (`?limit=&offset=`): its rows and X-Total-Count. */
export async function getPage<T>(path: string, signal?: AbortSignal): Promise<Page<T>> {
  const { payload, headers } = await request<T[]>(path, { signal });
  const total = headers.get("X-Total-Count");
  return { items: payload, total: total === null ? payload.length : Number(total) };
}

async function request<T>(path: string, init: Init): Promise<{ payload: T; headers: Headers }> {
  const method = init.method ?? "GET";
  const blob = init.body instanceof Blob ? init.body : null;
  const type = blob ? blob.type || "application/octet-stream" : "application/json";
  const held = method === "GET" ? answers.get(path) : undefined;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      signal: init.signal,
      headers: {
        Accept: "application/json",
        ...(init.body !== undefined ? { "Content-Type": type } : {}),
        ...(method !== "GET" ? { "X-CSRF-Token": csrf } : {}),
        ...(held ? { "If-None-Match": held.tag } : {}),
      },
      body: init.body === undefined ? undefined : (blob ?? JSON.stringify(init.body)),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, detailOf(null, 0));
  }
  if (response.status === 204) return { payload: undefined as T, headers: response.headers };
  const same = response.status === 304 ? held : undefined;
  const text = same ? same.text : await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      // An HTML body with a 200 means the path isn't proxied to the API.
      throw new ApiError(response.status, "The API returned something that isn’t JSON. Check the dev proxy.");
    }
  }
  if (!response.ok && !same) throw failure(path, response.status, payload);
  const tag = response.headers.get("ETag");
  if (method === "GET" && tag) keep(path, tag, text);
  return { payload: payload as T, headers: response.headers };
}

/**
 * `POST /api{path}` whose answer streams one JSON object a line (NDJSON): each object as
 * it arrives. A failure before the stream starts rejects like `api`'s; aborting `signal`
 * closes the stream.
 */
export async function* postLines<T>(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: "POST",
      credentials: "same-origin",
      signal,
      headers: { Accept: "application/x-ndjson", "Content-Type": "application/json", "X-CSRF-Token": csrf },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, detailOf(null, 0));
  }
  if (!response.ok || !response.body) {
    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: the status says enough
    }
    throw failure(path, response.status, payload);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let held = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      held += value;
      const lines = held.split("\n");
      held = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as T;
    }
    if (held.trim()) yield JSON.parse(held) as T;
  } finally {
    reader.releaseLock();
  }
}

/**
 * A file from the API (an export, `GET /api{path}` with the session cookie): its body and
 * headers. Errors arrive as JSON and reject like `api`'s. An HTML page without a
 * `Content-Disposition` is the SPA's index.html (the path isn't proxied), not a file.
 */
export async function getFile(path: string, signal?: AbortSignal): Promise<{ blob: Blob; headers: Headers }> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, { credentials: "same-origin", signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError(0, detailOf(null, 0));
  }
  if (!response.ok) {
    let payload: unknown = null;
    try {
      payload = JSON.parse(await response.text());
    } catch {
      // Not JSON: the status says enough.
    }
    throw failure(path, response.status, payload);
  }
  if (response.headers.get("Content-Type")?.startsWith("text/html") && !response.headers.has("Content-Disposition")) {
    throw new ApiError(response.status, "The API returned a web page instead of a file. Check the dev proxy.");
  }
  return { blob: await response.blob(), headers: response.headers };
}

export const get = <T>(path: string, signal?: AbortSignal) => api<T>(path, { signal });
export const post = <T>(path: string, body?: unknown, signal?: AbortSignal) => api<T>(path, { method: "POST", body: body ?? {}, signal });
export const put = <T>(path: string, body: unknown) => api<T>(path, { method: "PUT", body });
export const del = <T = void>(path: string) => api<T>(path, { method: "DELETE" });
/**
 * POST a file's bytes as the body, typed by the file (`application/octet-stream` if it has
 * none). The API caps it like any body, at 1 MiB (`MAX_BODY_BYTES`, backend/app/main.py),
 * unless the routes module it goes to sets a `MAX_BODY_BYTES` of its own
 * (backend/app/api/modules.py).
 */
export const upload = <T>(path: string, file: Blob, signal?: AbortSignal) => api<T>(path, { method: "POST", body: file, signal });

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}
