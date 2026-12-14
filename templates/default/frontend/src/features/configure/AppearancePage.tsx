import { Check } from "../../ui/icons";
import { Combobox, type ComboboxOption } from "pui/combobox";
import { SegmentedControl } from "pui/segmented-control";
import { useMemo } from "react";
import { LOOK_DEFAULTS } from "../../app/look";
import { DEFAULT_TIME_ZONE } from "../../lib/format";
import { useSaveSettings, useSettings } from "../../lib/hooks";
import type { Accent, Density, NavPosition, Radius, Scale } from "../../lib/types";
import { Field, PageHeader, PanelSkeleton, SectionHeader, Skeleton } from "../../ui";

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

const ACCENTS: { value: Accent; label: string }[] = [
  { value: "project", label: "Project" },
  { value: "iris", label: "Iris" },
  { value: "blue", label: "Blue" },
  { value: "jade", label: "Jade" },
  { value: "amber", label: "Amber" },
  { value: "rose", label: "Rose" },
];
const DENSITIES: { value: Density; label: string }[] = [
  { value: "compact", label: "Compact" },
  { value: "default", label: "Default" },
  { value: "comfortable", label: "Comfortable" },
];
const RADII: { value: Radius; label: string }[] = [
  { value: "none", label: "None" },
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
  { value: "full", label: "Full" },
];
const SCALES: Scale[] = [90, 95, 100, 105, 110];

/** Every IANA zone the browser knows, with its offset now ("GMT+7"), findable by city and by
 *  its Indonesian abbreviation too. */
function zoneOptions(): ComboboxOption[] {
  const zones = Intl.supportedValuesOf("timeZone");
  const named = (locale: string, timeZoneName: "shortOffset" | "short", timeZone: string) =>
    new Intl.DateTimeFormat(locale, { timeZone, timeZoneName }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
  return (zones.includes("UTC") ? zones : ["UTC", ...zones]).map((zone) => {
    const offset = named("en-US", "shortOffset", zone);
    return { value: zone, label: `${zone.replaceAll("_", " ")} (${offset})`, keywords: [zone, offset, named("id-ID", "short", zone)] };
  });
}

/** How the dashboard looks, for everyone in the workspace: its navigation, and pui's theme
 *  options (src/app/look.ts applies them). Each choice saves at once. */
export function AppearancePage() {
  const settings = useSettings();
  const save = useSaveSettings();
  const current = settings.data;
  const zones = useMemo(() => zoneOptions(), []);

  return (
    <>
      <PageHeader title="Appearance" description="How the dashboard looks. It applies to everyone who signs in to this workspace." />
      <SectionHeader title="Navigation" meta="Below 768px the sidebar folds into the header" />
      {current === undefined ? (
        <div className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2">
          <Skeleton height="calc(var(--spacing) * 64)" radius="var(--panel-r)" />
          <Skeleton height="calc(var(--spacing) * 64)" radius="var(--panel-r)" />
        </div>
      ) : (
        <div role="radiogroup" aria-label="Navigation" className="grid max-w-3xl grid-cols-1 gap-4 sm:grid-cols-2">
          {OPTIONS.map((option) => (
            <LayoutOption
              key={option.value}
              option={option}
              checked={option.value === current.nav_position}
              onSelect={() => save.mutate({ nav_position: option.value })}
            />
          ))}
        </div>
      )}
      <div className="mt-8">
        <SectionHeader title="Theme" meta="pui's options, on every page, menu and dialog" />
      </div>
      {current === undefined ? (
        <div className="max-w-3xl">
          <PanelSkeleton rows={4} />
        </div>
      ) : (
        <div className="grid max-w-3xl grid-cols-1 items-start gap-x-3 gap-y-5">
          <Field label="Accent" hint="Buttons, the current page, checks and focus rings. Project is the accent the project was made with.">
            <div role="radiogroup" aria-label="Accent" className="accent-options">
              {ACCENTS.map((accent) => (
                <label key={accent.value} className="accent-option" data-selected={accent.value === (current.accent ?? LOOK_DEFAULTS.accent) ? "" : undefined}>
                  <input
                    type="radio"
                    name="accent"
                    value={accent.value}
                    checked={accent.value === (current.accent ?? LOOK_DEFAULTS.accent)}
                    onChange={() => save.mutate({ accent: accent.value })}
                    className="sr-only"
                  />
                  <span className="accent-swatch" data-accent-swatch={accent.value} aria-hidden="true" />
                  {accent.label}
                </label>
              ))}
            </div>
          </Field>
          <Field label="Density" hint="How tall every control and row is.">
            <SegmentedControl
              size="sm"
              value={current.density ?? LOOK_DEFAULTS.density}
              onValueChange={(density) => save.mutate({ density })}
              options={DENSITIES}
            />
          </Field>
          <Field label="Corners" hint="How round controls, menus, panels and dialogs are.">
            <SegmentedControl
              size="sm"
              value={current.radius ?? LOOK_DEFAULTS.radius}
              onValueChange={(radius) => save.mutate({ radius })}
              options={RADII}
            />
          </Field>
          <Field label="Scale" hint="The size of text, spacing and controls.">
            <SegmentedControl
              size="sm"
              value={String(current.scale ?? LOOK_DEFAULTS.scale)}
              onValueChange={(scale) => save.mutate({ scale: Number(scale) as Scale })}
              options={SCALES.map((scale) => ({ value: String(scale), label: `${scale}%` }))}
            />
          </Field>
        </div>
      )}
      <div className="mt-8">
        <SectionHeader title="Time" meta="Times are stored in UTC; this is how they show" />
      </div>
      {current === undefined ? (
        <div className="max-w-sm">
          <Skeleton height="calc(var(--spacing) * 9)" />
        </div>
      ) : (
        <div className="max-w-sm">
          <Combobox
            size="sm"
            label="Time zone"
            description="Dates and times show in this zone, and Usage and Overview count each day from its midnight."
            options={zones}
            value={current.timezone ?? DEFAULT_TIME_ZONE}
            onValueChange={(timezone) => timezone && save.mutate({ timezone })}
            placeholder="Find a zone or a city"
          />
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
