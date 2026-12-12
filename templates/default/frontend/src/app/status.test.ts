import { expect, it } from "vitest";
import { appStatus } from "./status";

const worker = { online: true, workers: 1, queued: 2, running: 0 };

it("is green while a worker runs, with the API and the worker in its tooltip", () => {
  const status = appStatus({ isError: false, data: { status: "ok", environment: "development", worker } });
  expect(status).toEqual({ tone: "ok", lines: ["API: online", "Worker: 1 online · 2 queued · 0 running"] });
});

it("is amber while jobs would wait for a worker", () => {
  const status = appStatus({ isError: false, data: { status: "ok", worker: { ...worker, online: false } } });
  expect(status.tone).toBe("warn");
  expect(status.lines[0]).toBe("API: online");
  expect(status.lines[1]).toMatch(/^Worker: offline/);
});

it("is red when the API can't be reached, and grey until it answers", () => {
  expect(appStatus({ isError: true })).toMatchObject({ tone: "danger", lines: ["API: unreachable", expect.any(String)] });
  expect(appStatus({ isError: false })).toMatchObject({ tone: "neutral", lines: ["API: connecting…", expect.any(String)] });
});
