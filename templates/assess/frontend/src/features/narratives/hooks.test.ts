// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, SIGNED_OUT } from "../../lib/api";
import { saveBlob } from "../../lib/download";
import { keys as coreKeys, queryClient } from "../../lib/query";
import { postFile, query, uploadWorkbook } from "./hooks";

vi.mock("../../lib/sound", () => ({ cues: {}, play: () => {} }));
vi.mock(import("../../lib/download"), async (original) => ({ ...(await original()), saveBlob: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(saveBlob).mockReset();
  queryClient.clear();
});

describe("query", () => {
  it("keeps only the values that are set, encoded", () => {
    expect(query({})).toBe("");
    expect(query({ level: "", dry_run: false, reviewer: undefined })).toBe("");
    expect(query({ filename: "Ratings Q4.xlsx", reviewer: "Jordan Lee", dry_run: true })).toBe("?filename=Ratings+Q4.xlsx&reviewer=Jordan+Lee&dry_run=true");
  });
});

describe("postFile", () => {
  it("posts the body with the session's CSRF token and saves the file under the server's name", async () => {
    queryClient.setQueryData(coreKeys.session, { via: "dashboard", csrf_token: "token-1" });
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(new Blob(["xlsx"]), { headers: { "Content-Disposition": 'attachment; filename="narratives-Operations-Lead-approved.xlsx"' } }),
    );
    vi.stubGlobal("fetch", fetch);
    const name = await postFile("/narratives/export", { level: "Operations Lead", version: "approved", format: "xlsx" }, "narratives.xlsx");
    expect(name).toBe("narratives-Operations-Lead-approved.xlsx");
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/narratives/export");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "X-CSRF-Token": "token-1", "Content-Type": "application/json" });
    expect(JSON.parse(init.body as string)).toEqual({ level: "Operations Lead", version: "approved", format: "xlsx" });
    expect(vi.mocked(saveBlob)).toHaveBeenCalledWith(expect.any(Blob), "narratives-Operations-Lead-approved.xlsx");
  });

  it("rejects with the API's reason, and saves nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "No library has the level Other." }, { status: 422 })));
    const error = await postFile("/narratives/export", {}, "x.xlsx").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 422, message: "No library has the level Other." });
    expect(vi.mocked(saveBlob)).not.toHaveBeenCalled();
  });
});

describe("uploadWorkbook", () => {
  it("sends the file as the body, its name and the reviewer in headers, never in the query", async () => {
    queryClient.setQueryData(coreKeys.session, { via: "dashboard", csrf_token: "token-1" });
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ matched: 1 }));
    vi.stubGlobal("fetch", fetch);
    const file = new File(["xlsx"], "Q4 ratings — final.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    expect(await uploadWorkbook("/narratives/ratings", file, "Jordan Lee")).toEqual({ matched: 1 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("/api/narratives/ratings");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(file);
    expect(init.headers).toEqual({
      "X-CSRF-Token": "token-1",
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "X-Filename": "Q4%20ratings%20%E2%80%94%20final.xlsx",
      "X-Reviewer": "Jordan%20Lee",
    });
  });

  it("rejects with the API's reason and its issues; a 401 signs the dashboard out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "Ratings row 4, PLAN: 9 isn't a rating level (1, 2, 3).", issues: [] }, { status: 422 })));
    const file = new File(["x"], "r.xlsx");
    await expect(uploadWorkbook("/narratives/ratings", file, "Jordan Lee")).rejects.toMatchObject({ status: 422, message: "Ratings row 4, PLAN: 9 isn't a rating level (1, 2, 3)." });
    const signedOut = vi.fn();
    window.addEventListener(SIGNED_OUT, signedOut);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "Please sign in." }, { status: 401 })));
    await expect(uploadWorkbook("/narratives/ratings", file, "Jordan Lee")).rejects.toBeInstanceOf(ApiError);
    window.removeEventListener(SIGNED_OUT, signedOut);
    expect(signedOut).toHaveBeenCalledTimes(1);
  });
});
