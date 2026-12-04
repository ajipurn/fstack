// Configure → Layout: workspace settings against MySQL (set TEST_DATABASE_URL).
import { expect, test } from "bun:test";
import { createApp } from "../src/app";
import { recent } from "../src/services/audit";
import { settings } from "../src/schema";
import { client, signIn, testConfig, useTestDatabase } from "./fixtures";

const databaseUrl = process.env.TEST_DATABASE_URL;
const it = test.skipIf(!databaseUrl);
const config = testConfig();
const db = useTestDatabase(databaseUrl);

async function dashboard() {
  const app = createApp(db(), config, async () => new Response(null, { status: 599 }));
  return { app, call: client(app, await signIn(app)) };
}

it("settings start at their defaults", async () => {
  const { call } = await dashboard();
  const response = await call("GET", "/api/settings");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ nav_position: "top" });
});

it("the navigation position is saved for the whole workspace", async () => {
  const { call } = await dashboard();
  const saved = await call("PUT", "/api/settings", { nav_position: "side" });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ nav_position: "side" });
  expect(await (await call("GET", "/api/settings")).json()).toEqual({ nav_position: "side" });

  // Saved again (an update, not a second row), and a no-op is not audited.
  expect(await (await call("PUT", "/api/settings", { nav_position: "top" })).json()).toEqual({ nav_position: "top" });
  expect((await call("PUT", "/api/settings", { nav_position: "top" })).status).toBe(200);
  const rows = await db().select({ key: settings.key, updated_by: settings.updated_by }).from(settings);
  expect(rows).toEqual([{ key: "nav_position", updated_by: "dashboard" }]);
  const events = await recent(db(), "setting:nav_position");
  expect(events.map((event) => event.action)).toEqual(["setting.updated", "setting.updated"]);
  expect(events.map((event) => event.detail).sort((a, b) => String(a.to).localeCompare(String(b.to))))
    .toEqual([{ from: "top", to: "side" }, { from: "side", to: "top" }]);
});

it("an empty update changes nothing", async () => {
  const { call } = await dashboard();
  expect(await (await call("PUT", "/api/settings", {})).json()).toEqual({ nav_position: "top" });
  expect(await (await call("PUT", "/api/settings", { nav_position: null })).json()).toEqual({ nav_position: "top" });
});

it("unknown values and fields are refused", async () => {
  const { call } = await dashboard();
  expect((await call("PUT", "/api/settings", { nav_position: "bottom" })).status).toBe(400);
  expect((await call("PUT", "/api/settings", { color: "red" })).status).toBe(400);
});

it("settings need a session", async () => {
  const { app } = await dashboard();
  expect((await app.request("/api/settings")).status).toBe(401);
  expect((await app.request("/api/settings", { method: "PUT", body: "{}" })).status).toBe(401);
});
