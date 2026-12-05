// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, SIGNED_OUT } from "./api";
import { downloadFile, filenameFrom, saveBlob } from "./download";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("filenameFrom", () => {
  it("reads quoted, bare and RFC 5987 names, the encoded one first", () => {
    expect(filenameFrom('attachment; filename="calls 2026-12.csv"', "x")).toBe("calls 2026-12.csv");
    expect(filenameFrom("attachment; filename=report.xlsx", "x")).toBe("report.xlsx");
    expect(filenameFrom('attachment; filename="say \\"hi\\".txt"', "x")).toBe('say "hi".txt');
    expect(filenameFrom("attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf; filename=\"resume.pdf\"", "x")).toBe(
      "résumé.pdf",
    );
    expect(filenameFrom("attachment; filename=\"resume.pdf\"; filename*=utf-8''r%C3%A9sum%C3%A9.pdf", "x")).toBe(
      "résumé.pdf",
    );
  });

  it("falls back when there is no usable name, and never keeps a folder", () => {
    expect(filenameFrom(null, "export.csv")).toBe("export.csv");
    expect(filenameFrom("inline", "export.csv")).toBe("export.csv");
    expect(filenameFrom('attachment; filename=""', "export.csv")).toBe("export.csv");
    expect(filenameFrom("attachment; filename*=UTF-8''%E0%A4%A", "export.csv")).toBe("export.csv");
    expect(filenameFrom('attachment; filename="../../etc/passwd"', "x")).toBe("passwd");
    expect(filenameFrom('attachment; filename="C:\\\\temp\\\\a.txt"', "x")).toBe("a.txt");
    expect(filenameFrom('attachment; filename=".."', "export.csv")).toBe("export.csv");
  });
});

describe("saving", () => {
  it("clicks a temporary download link and lets the URL go afterwards", () => {
    vi.useFakeTimers();
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:file");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const clicked: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });
    saveBlob(new Blob(["a,b"]), "data.csv");
    expect(create).toHaveBeenCalledOnce();
    expect(clicked).toEqual([{ href: "blob:file", download: "data.csv" }]);
    expect(document.querySelector("a[download]")).toBeNull();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith("blob:file");
    vi.useRealTimers();
  });

  it("downloads an API file under the server's name", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:file");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const fetch = vi.fn(async () =>
      new Response("a,b\n1,2\n", {
        headers: { "Content-Type": "text/csv", "Content-Disposition": 'attachment; filename="calls.csv"' },
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(downloadFile("/usage/calls.csv", "export.csv")).resolves.toBe("calls.csv");
    expect(fetch).toHaveBeenCalledWith("/api/usage/calls.csv", expect.objectContaining({ credentials: "same-origin" }));
    expect(click).toHaveBeenCalledOnce();
  });

  it("raises the API's error, signs out on 401, and refuses the SPA's page", async () => {
    const signedOut = vi.fn();
    window.addEventListener(SIGNED_OUT, signedOut);
    const respond = (body: string, init: ResponseInit) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, init)));
    respond(JSON.stringify({ detail: "No calls in this range." }), { status: 404 });
    await expect(downloadFile("/usage/calls.csv", "x")).rejects.toEqual(new ApiError(404, "No calls in this range."));
    respond("", { status: 401 });
    await expect(downloadFile("/usage/calls.csv", "x")).rejects.toBeInstanceOf(ApiError);
    expect(signedOut).toHaveBeenCalledOnce();
    respond("<!doctype html>", { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    await expect(downloadFile("/usage/calls.csv", "x")).rejects.toThrow(/web page/);
    window.removeEventListener(SIGNED_OUT, signedOut);
  });

  it("downloads an HTML file the API sends as an attachment", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:file");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const headers = { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": 'attachment; filename="report.html"' };
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<h1>Report</h1>", { headers })));
    await expect(downloadFile("/reports/1.html", "report.html")).resolves.toBe("report.html");
  });

  it("passes an abort through and says when the API can't be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("Aborted", "AbortError");
      }),
    );
    await expect(downloadFile("/usage/calls.csv", "x")).rejects.toMatchObject({ name: "AbortError" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    await expect(downloadFile("/usage/calls.csv", "x")).rejects.toEqual(new ApiError(0, "Can’t reach the API. Is `uv run tasks.py api` running?"));
  });
});
