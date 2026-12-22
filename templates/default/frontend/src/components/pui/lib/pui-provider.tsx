"use client";

import { createContext, useContext, type ComponentPropsWithRef, type ComponentType, type ReactNode } from "react";
import { PuiTheme, type PuiThemeOptions } from "../theme/theme";

export type PuiLinkProps = ComponentPropsWithRef<"a"> & { href: string };
export type PuiImageProps = Omit<ComponentPropsWithRef<"img">, "src" | "alt" | "width" | "height" | "srcSet"> & {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  priority?: boolean;
  fill?: boolean;
};
export type PuiLinkComponent = ComponentType<PuiLinkProps>;
export type PuiImageComponent = ComponentType<PuiImageProps>;

export function PuiAnchor(props: PuiLinkProps) {
  return <a {...props} />;
}

export function PuiImg({ priority, fill, style, loading = "lazy", decoding = "async", ...image }: PuiImageProps) {
  return (
    <img
      decoding={decoding}
      loading={priority ? "eager" : loading}
      fetchPriority={priority ? "high" : undefined}
      {...image}
      style={fill ? { position: "absolute", inset: 0, height: "100%", width: "100%", ...style } : style}
    />
  );
}

const Links = createContext<PuiLinkComponent>(PuiAnchor);
const Images = createContext<PuiImageComponent>(PuiImg);
export function usePuiLink() { return useContext(Links); }
export function usePuiImage() { return useContext(Images); }

export function PuiLink(props: PuiLinkProps) {
  const Link = usePuiLink();
  return <Link {...props} />;
}
export function PuiImage(props: PuiImageProps) {
  const Image = usePuiImage();
  return <Image {...props} />;
}

export interface PuiProviderProps {
  children: ReactNode;
  image?: PuiImageComponent;
  link?: PuiLinkComponent;
  theme?: PuiThemeOptions;
}

/** Adapter-only providers leave the DOM untouched. */
export function PuiProvider({ children, link, image, theme }: PuiProviderProps) {
  let content = theme ? <PuiTheme {...theme}>{children}</PuiTheme> : children;
  if (image) content = <Images value={image}>{content}</Images>;
  if (link) content = <Links value={link}>{content}</Links>;
  return <>{content}</>;
}
