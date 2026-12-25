import { afterEach, describe, expect, it, vi } from "vitest";
import { get, getPage, post, setCsrf, upload } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setCsrf("");
});

function recording() {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("request bodies", () => {
  it("sends a file as it is, typed by the file, with the CSRF token", async () => {
    const fetch = recording();
    setCsrf("token-1");
    const file = new Blob(["a,b\n1,2\n"], { type: "text/csv" });
    expect(await upload("/imports", file)).toEqual({ ok: true });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/imports");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(file);
    expect(init.headers).toMatchObject({ "Content-Type": "text/csv", "X-CSRF-Token": "token-1" });
  });

  it("types a file without a type as bytes, and everything else as JSON", async () => {
    const fetch = recording();
    await upload("/imports", new Blob([new Uint8Array([1, 2])]));
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ "Content-Type": "application/octet-stream" });
    await post("/things", { name: "x" });
    expect(fetch.mock.calls[1][1].body).toBe('{"name":"x"}');
    expect(fetch.mock.calls[1][1].headers).toMatchObject({ "Content-Type": "application/json" });
  });
});

describe("paged lists", () => {
  it("reads the rows and X-Total-Count", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ id: "a" }, { id: "b" }], { headers: { "X-Total-Count": "57" } })));
    expect(await getPage("/usage/calls?limit=2&offset=4")).toEqual({ items: [{ id: "a" }, { id: "b" }], total: 57 });
  });

  it("counts the rows when the API sends no total", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ id: "a" }])));
    expect(await getPage("/somewhere")).toEqual({ items: [{ id: "a" }], total: 1 });
  });
});

describe("an answer that didn't change", () => {
  /** An API whose answer to every GET is `api.answer`: a 304 to a request that has its tag. */
  function tagging(answer: unknown, tagged = true) {
    const api = { answer, total: 0, asked: [] as (string | undefined)[] };
    const fetch = async (_url: string, init: RequestInit) => {
      const held = (init.headers as Record<string, string>)["If-None-Match"];
      const tag = `W/"${JSON.stringify(api.answer).length}"`;
      api.asked.push(held);
      const headers = { "X-Total-Count": String(api.total), ...(tagged ? { ETag: tag } : {}) };
      return held === tag ? new Response(null, { status: 304, headers }) : Response.json(api.answer, { headers });
    };
    vi.stubGlobal("fetch", fetch);
    setCsrf(crypto.randomUUID()); // a session of its own
    return api;
  }

  it("is read once, until it changes", async () => {
    const api = tagging({ steps: 1 });
    expect(await get("/runs/1")).toEqual({ steps: 1 });
    expect(await get("/runs/1")).toEqual({ steps: 1 });
    api.answer = { steps: 1234 };
    expect(await get("/runs/1")).toEqual({ steps: 1234 });
    expect(await get("/runs/1")).toEqual({ steps: 1234 });
    expect(api.asked).toEqual([undefined, 'W/"11"', 'W/"11"', 'W/"14"']);
  });

  it("is each caller's own to change", async () => {
    tagging([1, 2]);
    (await get<number[]>("/runs")).push(3);
    expect(await get("/runs")).toEqual([1, 2]);
  });

  it("still brings a list's new total", async () => {
    const api = tagging([{ id: "a" }]);
    api.total = 1;
    await getPage("/runs?limit=1");
    api.total = 2;
    expect(await getPage("/runs?limit=1")).toEqual({ items: [{ id: "a" }], total: 2 });
    expect(api.asked[1]).toBeDefined();
  });

  it("is asked for whole by another session, on another path and after a minute", async () => {
    vi.useFakeTimers();
    const api = tagging({ steps: 1 });
    await get("/runs/1");
    await get("/runs/2");
    setCsrf("somebody else's");
    await get("/runs/1");
    vi.advanceTimersByTime(61_000);
    await get("/health");
    await get("/runs/1");
    expect(api.asked).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it("is asked for as ever when the API or a proxy sends no tag", async () => {
    const api = tagging({ steps: 1 }, false);
    await get("/runs/1");
    expect(await get("/runs/1")).toEqual({ steps: 1 });
    expect(api.asked).toEqual([undefined, undefined]);
  });
});
