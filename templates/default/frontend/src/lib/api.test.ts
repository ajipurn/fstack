import { afterEach, describe, expect, it, vi } from "vitest";
import { getPage, post, setCsrf, upload } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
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
