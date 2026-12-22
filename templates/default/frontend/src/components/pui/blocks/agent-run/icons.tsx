import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconCircle,
  IconCircleCheck,
  IconCircleMinus,
  IconCornerUpLeft,
  IconFileCode,
  IconFileDiff,
  IconFilePencil,
  IconFileText,
  IconHandStop,
  IconListCheck,
  IconLoader2,
  IconPlayerPlay,
  IconRotate,
  IconSearch,
  IconSparkle,
  IconTerminal,
  IconX,
  type TablerIcon,
} from "@tabler/icons-react";
import type { ReactNode } from "react";
import { BRAND } from "./icon-paths";
import type { StepMark } from "./types";

/** The line icons the run draws, by name. */
const LINE = {
  rotate: IconRotate,
  circleCheck: IconCircleCheck,
  listChecks: IconListCheck,
  chevronDown: IconChevronDown,
  sparkle: IconSparkle,
  fileText: IconFileText,
  search: IconSearch,
  fileDiff: IconFileDiff,
  cornerUpLeft: IconCornerUpLeft,
  filePen: IconFilePencil,
  fileCode: IconFileCode,
  loader: IconLoader2,
  hand: IconHandStop,
  circleMinus: IconCircleMinus,
  circleAlert: IconAlertCircle,
  check: IconCheck,
  circle: IconCircle,
  x: IconX,
  terminal: IconTerminal,
  play: IconPlayerPlay,
} satisfies Record<string, TablerIcon>;

export type IconName = keyof typeof LINE;

export function Icon({ name, size = 16, stroke, className }: { name: IconName; size?: number; stroke?: number; className?: string }) {
  const Glyph = LINE[name];
  return <Glyph size={size} strokeWidth={stroke ?? "var(--pui-icon-stroke, 2)"} className={className} aria-hidden="true" />;
}

const BRAND_LABEL = { claude: "Claude", github: "GitHub", typescript: "TypeScript", npm: "npm" } as const;

export function Brand({ name, className }: { name: keyof typeof BRAND; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" role="img" aria-label={BRAND_LABEL[name]} className={className} data-brand={name} aria-hidden="true">
      {BRAND[name]}
    </svg>
  );
}

const MARK_ICON: Record<Exclude<StepMark, "npm" | "typescript" | "github">, keyof typeof LINE> = {
  think: "sparkle",
  read: "fileText",
  search: "search",
  edit: "filePen",
  terminal: "terminal",
  review: "fileDiff",
};

/** A step's icon: the Tabler icon for its mark, or the brand mark. */
export function MarkIcon({ mark, brandClass }: { mark: StepMark; brandClass: string }): ReactNode {
  if (mark === "npm" || mark === "typescript" || mark === "github") return <Brand name={mark} className={brandClass} />;
  return <Icon name={MARK_ICON[mark]} />;
}

/** The finished-step check; its stroke draws once when it mounts. */
export function DrawnCheck({ className }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path className={className} d="M4.5 12.5l5 5L19.5 7" pathLength={1} strokeDashoffset={0} strokeDasharray="1 1" />
    </svg>
  );
}
