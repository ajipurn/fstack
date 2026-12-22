"use client";

export * from "../lib/pui-provider";
export * from "../theme/theme";

// Compatibility for consumers of the 0.4 entry. Use Pui* for new code.
export {
  PuiLink as ArcLink, PuiImage as ArcImage, PuiAnchor as ArcAnchor, PuiImg as ArcImg,
  usePuiLink as useArcLink, usePuiImage as useArcImage,
  type PuiLinkComponent as ArcLinkComponent, type PuiImageComponent as ArcImageComponent,
} from "../lib/pui-provider";
