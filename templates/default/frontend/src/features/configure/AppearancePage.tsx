import { IconBorderRadius, IconClock, IconLineHeight, IconTextSize } from "@tabler/icons-react";
import { Button } from "pui/button";
import { Tooltip } from "pui/tooltip";
import { Check, glyph, LayoutSideContentLeft, Palette } from "../../ui/icons";
import { Combobox, type ComboboxOption } from "pui/combobox";
import { SegmentedControl } from "pui/segmented-control";
import { useMemo, type ReactNode } from "react";
import { LOOK_DEFAULTS } from "../../app/look";
import { DEFAULT_TIME_ZONE } from "../../lib/format";
import { useSaveSettings, useSettings } from "../../lib/hooks";
import type { Accent, Density, NavPosition, Radius, Scale } from "../../lib/types";
import { Empty, PageHeader, Panel, PanelSkeleton } from "../../ui";

const Corners = glyph(IconBorderRadius);
const Clock = glyph(IconClock);
const DensityIcon = glyph(IconLineHeight);
const TextSize = glyph(IconTextSize);

const OPTIONS: { value: NavPosition; title: string }[] = [
  { value: "side", title: "Sidebar" },
  { value: "top", title: "Top navigation" },
];

function Setting({ icon, title, hint, children }: { icon: ReactNode; title: string; hint: string; children: ReactNode }) {
  return (
    <div className="appearance-row">
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="mt-0.5 shrink-0 text-muted">
          {icon}
        </span>
        <div>
          <h2 className="font-medium">{title}</h2>
          <p className="mt-1 text-xs text-muted">{hint}</p>
        </div>
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** PUI's RadioGroup accepts text labels only. These visual choices keep native radio navigation. */
function Navigation({ value, onChange }: { value: NavPosition; onChange: (next: NavPosition) => void }) {
  return (
    <div role="radiogroup" aria-label="Navigation" className="grid grid-cols-2 gap-3">
      {OPTIONS.map((option) => (
        <label key={option.value} className="layout-option">
          <input
            type="radio"
            name="nav_position"
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            className="sr-only"
          />
          <span className="layout-preview" data-layout={option.value} aria-hidden="true">
            <span className="lp-nav">
              <i />
              <i />
              <i />
            </span>
            <span className="lp-content">
              <i />
              <i />
              <i />
            </span>
          </span>
          <span className="flex items-center justify-between gap-1 px-1 py-0.5 text-xs font-medium">
            {option.title}
            <span className="layout-radio" aria-hidden="true">
              {value === option.value && <Check className="size-3" />}
            </span>
          </span>
        </label>
      ))}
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
    new Intl.DateTimeFormat(locale, { timeZone, timeZoneName }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ??
    "";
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

  const selected = current?.accent ?? LOOK_DEFAULTS.accent;

  return (
    <div className="appearance">
      <PageHeader title="Appearance" description="Changes save automatically for everyone in this workspace." />
      {current === undefined ? (
        settings.isError ? (
          <Empty
            title="Couldn’t load appearance settings"
            action={
              <Button size="sm" variant="secondary" onClick={() => void settings.refetch()}>
                Retry
              </Button>
            }
          />
        ) : (
          <PanelSkeleton rows={6} />
        )
      ) : (
        <Panel bodyClassName="divide-y divide-line">
          <Setting icon={<LayoutSideContentLeft />} title="Navigation" hint="On small screens, navigation always moves to the top.">
            <Navigation value={current.nav_position ?? "side"} onChange={(nav_position) => save.mutate({ nav_position })} />
          </Setting>
          <Setting icon={<Palette />} title="Accent color" hint="Used for buttons, selections and focus indicators.">
            <div role="radiogroup" aria-label="Accent color" className="flex flex-wrap items-center gap-2">
              {ACCENTS.map((accent) => (
                <label key={accent.value} className="accent-option">
                  <Tooltip content={accent.label}>
                    <input
                      type="radio"
                      name="accent"
                      aria-label={accent.label}
                      value={accent.value}
                      checked={accent.value === selected}
                      onChange={() => save.mutate({ accent: accent.value })}
                      className="absolute inset-0 size-full cursor-pointer opacity-0"
                    />
                  </Tooltip>
                  <span className="accent-swatch" data-accent-swatch={accent.value} aria-hidden="true">
                    {accent.value === selected && <Check className="size-4" />}
                  </span>
                </label>
              ))}
              <span className="ml-1 text-xs text-muted">{ACCENTS.find((accent) => accent.value === selected)?.label}</span>
            </div>
          </Setting>
          <Setting icon={<DensityIcon />} title="Density" hint="Adjust the height of controls and rows.">
            <SegmentedControl
              label="Density"
              size="sm"
              fullWidth
              value={current.density ?? LOOK_DEFAULTS.density}
              onValueChange={(density) => save.mutate({ density })}
              options={DENSITIES}
            />
          </Setting>
          <Setting icon={<Corners />} title="Corners" hint="Set how rounded controls, panels and dialogs look.">
            <SegmentedControl
              label="Corners"
              size="sm"
              fullWidth
              value={current.radius ?? LOOK_DEFAULTS.radius}
              onValueChange={(radius) => save.mutate({ radius })}
              options={RADII}
            />
          </Setting>
          <Setting icon={<TextSize />} title="Scale" hint="Resize text, spacing and controls together.">
            <SegmentedControl
              label="Scale"
              size="sm"
              fullWidth
              value={String(current.scale ?? LOOK_DEFAULTS.scale)}
              onValueChange={(scale) => save.mutate({ scale: Number(scale) as Scale })}
              options={SCALES.map((scale) => ({ value: String(scale), label: `${scale}%` }))}
            />
          </Setting>
          <Setting icon={<Clock />} title="Time zone" hint="Sets local time and when each day starts in Usage and Overview.">
            <Combobox
              size="sm"
              label="Time zone"
              hideLabel
              options={zones}
              value={current.timezone ?? DEFAULT_TIME_ZONE}
              onValueChange={(timezone) => timezone && save.mutate({ timezone })}
              placeholder="Find a zone or a city"
            />
          </Setting>
        </Panel>
      )}
    </div>
  );
}
