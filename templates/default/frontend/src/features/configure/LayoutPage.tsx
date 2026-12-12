import { Check } from "@gravity-ui/icons";
import { useSaveSettings, useSettings } from "../../lib/hooks";
import type { NavPosition } from "../../lib/types";
import { PageHeader, SectionHeader, Skeleton } from "../../ui";

type Option = { value: NavPosition; title: string; description: string };

const OPTIONS: Option[] = [
  {
    value: "side",
    title: "Sidebar",
    description: "A rail for Workspace and Configure beside a panel of their pages, with your agents and prompts.",
  },
  {
    value: "top",
    title: "Top navigation",
    description: "Tabs in a header across the top. The page gets the full width.",
  },
];

/** A miniature of each layout, drawn with the theme's own tokens. */
function Preview({ value }: { value: NavPosition }) {
  if (value === "top") {
    return (
      <div className="layout-preview" data-layout="top" aria-hidden="true">
        <div className="lp-bar">
          <span className="lp-mark" />
          <span className="lp-line w-10" />
          <span className="ml-auto lp-dot" />
        </div>
        <div className="lp-tabs">
          <span className="lp-tab" data-active="" />
          <span className="lp-tab" />
          <span className="lp-tab" />
          <span className="lp-tab" />
        </div>
        <div className="lp-body">
          <span className="lp-line w-16" />
          <div className="lp-cards">
            <span />
            <span />
            <span />
          </div>
          <span className="lp-block" />
        </div>
      </div>
    );
  }
  return (
    <div className="layout-preview" data-layout="side" aria-hidden="true">
      <div className="lp-icons">
        <span className="lp-mark" />
        <span className="lp-icon" data-active="" />
        <span className="lp-icon" />
        <span className="lp-icon mt-auto" />
      </div>
      <div className="lp-rail">
        <span className="lp-line w-10" />
        <span className="lp-item" data-active="" />
        <span className="lp-item" />
        <span className="lp-item" />
        <span className="lp-line mt-1 w-6" />
        <span className="lp-item" />
        <span className="lp-item" />
      </div>
      <div className="lp-sheet">
        <span className="lp-line w-16" />
        <div className="lp-cards">
          <span />
          <span />
          <span />
        </div>
        <span className="lp-block" />
      </div>
    </div>
  );
}

export function LayoutPage() {
  const settings = useSettings();
  const save = useSaveSettings();
  const current = settings.data?.nav_position;

  return (
    <>
      <PageHeader title="Layout" description="How the dashboard is arranged. It applies to everyone who signs in to this workspace." />
      <SectionHeader title="Navigation" meta="Below 768px the sidebar folds into the header" />
      {current === undefined ? (
        <div className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2">
          <Skeleton className="h-64 rounded-[15px]" />
          <Skeleton className="h-64 rounded-[15px]" />
        </div>
      ) : (
        <div role="radiogroup" aria-label="Navigation" className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2">
          {OPTIONS.map((option) => (
            <LayoutOption
              key={option.value}
              option={option}
              checked={option.value === current}
              onSelect={() => save.mutate({ nav_position: option.value })}
            />
          ))}
        </div>
      )}
    </>
  );
}

/** A layout's card around a native radio (pui's RadioGroup draws text rows only). Arrow keys
 *  move and choose; layout.css draws the card from the data attributes set here. */
function LayoutOption({ option, checked, onSelect }: { option: Option; checked: boolean; onSelect: () => void }) {
  return (
    <label className="layout-option" data-selected={checked ? "" : undefined}>
      <input
        type="radio"
        name="nav_position"
        value={option.value}
        checked={checked}
        onChange={onSelect}
        className="sr-only"
      />
      <div className="layout-option-body">
        <Preview value={option.value} />
      </div>
      <div className="layout-option-foot">
        <span className="layout-radio" aria-hidden="true">
          {checked && <Check width={10} height={10} />}
        </span>
        <span className="min-w-0 text-left">
          <span className="block text-sm font-medium text-ink">{option.title}</span>
          <span className="mt-0.5 block text-xs text-muted">{option.description}</span>
        </span>
      </div>
    </label>
  );
}
