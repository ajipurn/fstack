"use client";

import { createContext, useContext, useMemo, type ComponentPropsWithRef, type CSSProperties } from "react";
import "../lib/pui-foundation.css";

export type PuiTokens = { [key: `--pui-${string}`]: string | number | undefined };
export interface PuiThemeOptions {
  appearance?: "system" | "light" | "dark";
  accent?: "iris" | "blue" | "jade" | "amber" | "rose" | "graphite";
  /** Multiplier, clamped to the range 0.8–1.2. */
  scale?: number;
  density?: "compact" | "default" | "comfortable";
  radius?: "none" | "small" | "medium" | "large" | "full";
  motion?: "system" | "reduced";
  tokens?: PuiTokens;
}
export type PuiThemeProps = PuiThemeOptions & ComponentPropsWithRef<"div">;

const Scope = createContext<PuiThemeOptions | null>(null);
const defaults: PuiThemeOptions = Object.freeze({});

export function usePuiTheme() {
  return useContext(Scope) ?? defaults;
}

// Portals leave the DOM subtree. Carry only theme settings, never wrapper layout,
// event handlers or IDs. Without a scope, keep inheriting the host's root tokens.
function attributes(options: PuiThemeOptions) {
  const { appearance, accent, scale, density, radius, motion, tokens } = options;
  return {
    "data-pui-theme": "",
    "data-pui-appearance": appearance,
    "data-pui-accent": accent,
    "data-pui-density": density,
    "data-pui-radius": radius,
    "data-pui-motion": motion,
    style: { "--pui-scale": scale, ...tokens } as CSSProperties,
  };
}

export function usePuiPortalProps(): Partial<ReturnType<typeof attributes>> {
  const scope = useContext(Scope);
  return scope ? attributes(scope) : {};
}

export function PuiTheme({ appearance, accent, scale, density, radius, motion, tokens, style, ...div }: PuiThemeProps) {
  const parent = usePuiTheme();
  const options = useMemo<PuiThemeOptions>(() => ({
    appearance: appearance ?? parent.appearance,
    accent: accent ?? parent.accent,
    density: density ?? parent.density,
    radius: radius ?? parent.radius,
    motion: motion ?? parent.motion,
    scale: scale != null && Number.isFinite(scale) ? Math.max(0.8, Math.min(1.2, scale)) : parent.scale,
    tokens: tokens ? { ...parent.tokens, ...tokens } : parent.tokens,
  }), [parent, appearance, accent, density, radius, motion, scale, tokens]);
  const attrs = attributes(options);
  return (
    <Scope value={options}>
      <div {...div} {...attrs} style={{ ...attrs.style, ...style }} />
    </Scope>
  );
}
