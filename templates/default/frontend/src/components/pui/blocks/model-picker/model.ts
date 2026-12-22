import type { ComponentType, CSSProperties } from "react";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** Every effort level, lightest first; snapping and labels follow this order. */
export const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** `short` is the pill's word in `layout="inline"`. */
export const EFFORT_INFO: Record<Effort, { label: string; short: string; blurb: string }> = {
  low: { label: "Low", short: "Low", blurb: "Quickest answers" },
  medium: { label: "Medium", short: "Med", blurb: "Balanced speed and depth" },
  high: { label: "High", short: "High", blurb: "Thinks longer" },
  xhigh: { label: "Extra high", short: "XHigh", blurb: "Thinks much longer" },
  max: { label: "Max", short: "Max", blurb: "Deepest thinking, slowest" },
};

/** What a mark component receives: the picker sizes it with the class and tints it with `style.color`. */
export interface MarkProps {
  className?: string;
  style?: CSSProperties;
}

/** A provider or model logo, drawn in `currentColor` unless it carries its own colours. */
export type PickerMark = ComponentType<MarkProps>;

export interface PickerProvider {
  id: string;
  /** The group label under More models. */
  name: string;
  mark: PickerMark;
  /** Tints the mark of every model of this provider that has no mark of its own. */
  color?: string;
}

export interface PickerModel {
  /** The API id the picker reports. */
  id: string;
  name: string;
  /** The pill's name in `layout="inline"`, such as "Opus 5.5". Defaults to `name`. */
  shortName?: string;
  /** A provider id from `providers`. */
  provider: string;
  /** The short menu line under the name. */
  blurb?: string;
  /** The longer sentence in the summary. */
  description?: string;
  /** Context window, in tokens. Without it the summary says "Unknown". */
  context?: number;
  /** USD per 1M tokens. A missing price shows as "Unpriced", never as $0.00. */
  price?: { input?: number; output?: number };
  /** A short badge beside the name under More models, such as "Fast". */
  tag?: string;
  /** The effort levels the model accepts and the one it starts on. Without it the model has no Effort row. */
  effort?: { levels: Effort[]; default: Effort };
  /** The model's own mark; without it the model wears its provider's. */
  mark?: PickerMark;
  /** The colour of the model's own mark. */
  color?: string;
}
