import { useLayoutEffect } from "react";
import { setTimeZone } from "../lib/format";
import { useSettings } from "../lib/hooks";
import type { WorkspaceSettings } from "../lib/types";

/** The workspace's appearance: pui's theme options (Configure → Appearance). */
export type Look = Pick<WorkspaceSettings, "accent" | "density" | "radius" | "scale">;

export const LOOK_DEFAULTS: Look = { accent: "project", density: "compact", radius: "medium", scale: 95 };

/** The look as <html> data attributes, which styles/tokens.css turns into pui's and the app's
 *  tokens. A setting left out (settings remembered before it existed) takes its default. */
export function lookAttributes(settings: Partial<Look> | undefined): Record<keyof Look, string> {
  const look = { ...LOOK_DEFAULTS, ...settings };
  return { accent: look.accent, density: look.density, radius: look.radius, scale: String(look.scale) };
}

/** Keeps <html> on the workspace's look. index.html sets the same attributes from the
 *  remembered settings before the first paint; this follows the server's copy and every
 *  change (in the same commit, so a saved change cross-fades with the rest). */
export function useLook() {
  const settings = useSettings().data;
  // While the shell renders, before its pages do: their dates and days are in this zone.
  setTimeZone(settings?.timezone);
  useLayoutEffect(() => {
    Object.assign(document.documentElement.dataset, lookAttributes(settings));
  }, [settings]);
}
