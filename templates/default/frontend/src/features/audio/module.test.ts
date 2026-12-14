// @vitest-environment happy-dom
import { matchRoutes } from "react-router";
import { expect, it } from "vitest";
import { canOpen } from "../../app/access";
import { router } from "../../app/router";

it("opens Audio, with its tab and recording in the query", () => {
  const match = matchRoutes(router.routes, "/audio?tab=speech&recording=r1")?.at(-1);
  expect(match?.route.path).toBe("audio");
  expect(match?.pathname).toBe("/audio");
});

it("opens Audio for a role that may view recordings, and for no other", () => {
  expect(canOpen("/audio", ["audio.view"])).toBe(true);
  expect(canOpen("/audio", ["audio.edit"])).toBe(false);
  expect(canOpen("/audio", ["prompts.view"])).toBe(false);
});
