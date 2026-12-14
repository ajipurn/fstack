import {
  IconActivity,
  IconAlertTriangle,
  IconArrowBackUp,
  IconArrowLeft,
  IconChartBar,
  IconCheck,
  IconChevronDown,
  IconCopy,
  IconDeviceFloppy,
  IconDots,
  IconDownload,
  IconEdit,
  IconExternalLink,
  IconFileText,
  IconHeadphones,
  IconHome,
  IconLayoutSidebar,
  IconMessages,
  IconMicrophone,
  IconPalette,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlugConnected,
  IconPlus,
  IconRefresh,
  IconRotate,
  IconRotateClockwise,
  IconSettings,
  IconSparkles,
  IconSpeakerphone,
  IconTagDollar,
  IconTool,
  IconTrash,
  IconUpload,
  IconUser,
  IconUsers,
  IconVolume,
  IconVolume3,
  IconX,
  type IconProps,
  type TablerIcon,
} from "@tabler/icons-react";

/** A Tabler icon drawn as pui draws its own: the theme's icon stroke, 16px unless CSS or a
 *  `size` says otherwise. Wrap an icon this file doesn't list the same way. */
export function glyph(Icon: TablerIcon) {
  return (props: IconProps) => <Icon size={16} strokeWidth="var(--pui-icon-stroke, 2)" {...props} />;
}

export const ArrowDownToLine = glyph(IconDownload);
export const ArrowLeft = glyph(IconArrowLeft);
export const ArrowRotateLeft = glyph(IconRotate);
export const ArrowRotateRight = glyph(IconRotateClockwise);
export const ArrowsRotateRight = glyph(IconRefresh);
export const ArrowUpFromLine = glyph(IconUpload);
export const ArrowUpRightFromSquare = glyph(IconExternalLink);
export const ArrowUturnCcwLeft = glyph(IconArrowBackUp);
export const ChartColumn = glyph(IconChartBar);
export const Check = glyph(IconCheck);
export const ChevronDown = glyph(IconChevronDown);
export const Comments = glyph(IconMessages);
export const Copy = glyph(IconCopy);
export const Ellipsis = glyph(IconDots);
export const FileText = glyph(IconFileText);
export const FloppyDisk = glyph(IconDeviceFloppy);
export const Gear = glyph(IconSettings);
export const Headphones = glyph(IconHeadphones);
export const House = glyph(IconHome);
export const LayoutSideContentLeft = glyph(IconLayoutSidebar);
export const Microphone = glyph(IconMicrophone);
export const Palette = glyph(IconPalette);
export const Pause = glyph(IconPlayerPause);
export const PencilToSquare = glyph(IconEdit);
export const Person = glyph(IconUser);
export const PersonSpeaker = glyph(IconSpeakerphone);
export const Persons = glyph(IconUsers);
export const Play = glyph(IconPlayerPlay);
export const PlugConnection = glyph(IconPlugConnected);
export const Plus = glyph(IconPlus);
export const Pulse = glyph(IconActivity);
export const Sparkles = glyph(IconSparkles);
export const Square = glyph(IconPlayerStop);
export const TagDollar = glyph(IconTagDollar);
export const TrashBin = glyph(IconTrash);
export const TriangleExclamation = glyph(IconAlertTriangle);
export const Volume = glyph(IconVolume);
export const VolumeXmark = glyph(IconVolume3);
export const Wrench = glyph(IconTool);
export const Xmark = glyph(IconX);
