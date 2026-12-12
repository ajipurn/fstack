import { expect, it } from "vitest";
import { LOOK_DEFAULTS, lookAttributes } from "./look";

it("turns the look into <html> attributes, scale as a percent", () => {
  expect(lookAttributes({ accent: "jade", density: "comfortable", radius: "full", scale: 105 })).toEqual({
    accent: "jade",
    density: "comfortable",
    radius: "full",
    scale: "105",
  });
});

it("gives what the settings leave out its default", () => {
  expect(lookAttributes(undefined)).toEqual({ accent: "project", density: "compact", radius: "medium", scale: "95" });
  expect(lookAttributes({ accent: "rose" })).toEqual({ ...lookAttributes(LOOK_DEFAULTS), accent: "rose" });
});
