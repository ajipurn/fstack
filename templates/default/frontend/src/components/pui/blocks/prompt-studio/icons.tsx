import {
  IconAlertCircle,
  IconArrowBarUp,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconFile,
  IconGitCompare,
  IconPencil,
  IconPlayerPlay,
  IconPlus,
  IconSquare,
  IconTrash,
  type IconProps,
  type TablerIcon,
} from "@tabler/icons-react";

/* Tabler icons at Tabler's own 24px and stroke 2, hidden from assistive tech. Each slot sizes them in CSS or props. */

const icon = (Glyph: TablerIcon) => (p: IconProps) => <Glyph aria-hidden="true" {...p} />;

export const ChevronDown = icon(IconChevronDown);
export const Play = icon(IconPlayerPlay);
export const Square = icon(IconSquare);
export const Check = icon(IconCheck);
export const CircleAlert = icon(IconAlertCircle);
export const CompareArrows = icon(IconGitCompare);
export const ArrowUpFromLine = icon(IconArrowBarUp);
export const Plus = icon(IconPlus);
export const FileOpen = icon(IconFile);
export const Trash = icon(IconTrash);
export const Pencil = icon(IconPencil);

export const Copy = (p: IconProps) => <IconCopy size="var(--pui-icon-md)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden="true" {...p} />;
