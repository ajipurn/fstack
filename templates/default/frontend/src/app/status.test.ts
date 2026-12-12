import { expect, it } from "vitest";
import { appStatus } from "./status";

const worker = { online: true, workers: 1, queued: 2, running: 0 };

it("is green with the environment while a worker runs", () => {
  const status = appStatus({ isError: false, data: { status: "ok", environment: "development", worker } });
  expect(status).toMatchObject({ tone: "ok", pulse: true, label: "Development", value: "worker online" });
  expect(status.lines).toEqual(["API: Development", "Worker: 1 online · 2 queued · 0 running"]);
});

it("is amber while jobs would wait for a worker", () => {
  const status = appStatus({ isError: false, data: { status: "ok", environment: "production", worker: { ...worker, online: false } } });
  expect(status).toMatchObject({ tone: "warn", pulse: false, label: "Production", value: "worker offline" });
  const busy = appStatus({ isError: false, data: { status: "ok", environment: "development", worker: { ...worker, running: 3 } } });
  expect(busy.value).toBe("3 running");
});

it("is red when the API can't be reached, and grey until it answers", () => {
  expect(appStatus({ isError: true })).toMatchObject({ tone: "danger", value: "unreachable" });
  expect(appStatus({ isError: false }).label).toBe("Connecting…");
  expect(appStatus({ isError: false, data: { status: "ok", environment: "staging", worker } }).label).toBe("staging");
});
