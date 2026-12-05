// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import { saveBlob } from "../../lib/download";
import { keys as coreKeys, queryClient } from "../../lib/query";
import { postFile, query } from "./hooks";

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
