import { IconBorderRadius, IconClock, IconLineHeight, IconTextSize } from "@tabler/icons-react";
import { Button } from "@/components/pui/button/button";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { Check, glyph, LayoutSideContentLeft, Palette } from "../../ui/icons";
import { Combobox, type ComboboxOption } from "@/components/pui/combobox/combobox";
import { ElasticSlider } from "@/components/pui/elastic-slider/elastic-slider";
import { RulerSlider } from "@/components/pui/ruler-slider/ruler-slider";
import { SegmentedControl } from "@/components/pui/segmented-control/segmented-control";
import { useMemo, useState, type ReactNode } from "react";
import { LOOK_DEFAULTS } from "../../app/look";
import { useCan } from "../../app/session";
import { DEFAULT_TIME_ZONE } from "../../lib/format";
import { useSaveSettings, useSettings } from "../../lib/hooks";
import type { Accent, Density, NavPosition, Radius, Scale } from "../../lib/types";
import { Empty, PageHeader, Panel, PanelSkeleton } from "../../ui";

const Corners = glyph(IconBorderRadius);
const Clock = glyph(IconClock);
const DensityIcon = glyph(IconLineHeight);
const TextSize = glyph(IconTextSize);

const NAVIGATIONS = [
  { value: "top", label: "Top navigation" },
  { value: "side", label: "Sidebar" },
] as const satisfies readonly { value: NavPosition; label: string }[];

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

/** Corners on an elastic track, one detent per rounding. It saves once the thumb is let go
 *  (or a key moves it), not on every pixel of a drag. */
function CornersSlider({ value, onCommit }: { value: Radius; onCommit: (radius: Radius) => void }) {
  const [at, setAt] = useState(() => Math.max(0, RADII.findIndex((r) => r.value === value)));
  return (
    <ElasticSlider
      label="Corners"
      hideLabel
      min={0}
      max={RADII.length - 1}
      step={1}
      value={at}
      onValueChange={setAt}
      onValueCommit={(i) => onCommit(RADII[i].value)}
      marks={RADII.map((r, i) => ({ value: i, label: r.label }))}
      format={(i) => RADII[i]?.label ?? ""}
    />
  );
}

/** The scale on a ruler, a tick per step it takes. It saves once the tape comes to rest, so
 *  the page doesn't resize under a drag. */
function ScaleSlider({ value, onCommit }: { value: Scale; onCommit: (scale: Scale) => void }) {
  const [at, setAt] = useState<number>(value);
  return (
    <RulerSlider
      className="appearance-ruler"
      label="Scale"
      hideLabel
      showValue={false}
      min={SCALES[0]}
      max={SCALES[SCALES.length - 1]}
      step={5}
      majorEvery={1}
      spacing={48}
      value={at}
      onValueChange={setAt}
      onValueCommit={(next) => onCommit(next as Scale)}
      format={(v) => `${v}%`}
    />
  );
}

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
  // Every role sees the settings; changing them needs settings.edit.
  const canEdit = useCan("settings.edit");
  const current = settings.data;
  const zones = useMemo(() => zoneOptions(), []);

  const selected = current?.accent ?? LOOK_DEFAULTS.accent;

  return (
    <div className="appearance">
      <PageHeader
        title="Appearance"
        description={canEdit ? "Changes save automatically for everyone in this workspace." : "How the workspace looks for everyone. Your role can’t change it."}
      />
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
        <Panel>
          <fieldset disabled={!canEdit} className="contents">
            <Setting icon={<LayoutSideContentLeft />} title="Navigation" hint="On small screens, navigation always moves to the top.">
              <SegmentedControl
                label="Navigation"
                size="sm"
                fullWidth
                value={current.nav_position ?? "top"}
                onValueChange={(nav_position) => save.mutate({ nav_position })}
                options={NAVIGATIONS}
              />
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
              <CornersSlider
                key={current.radius ?? LOOK_DEFAULTS.radius}
                value={current.radius ?? LOOK_DEFAULTS.radius}
                onCommit={(radius) => save.mutate({ radius })}
              />
            </Setting>
            <Setting icon={<TextSize />} title="Scale" hint="Resize text, spacing and controls together.">
              <ScaleSlider
                key={current.scale ?? LOOK_DEFAULTS.scale}
                value={current.scale ?? LOOK_DEFAULTS.scale}
                onCommit={(scale) => save.mutate({ scale })}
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
          </fieldset>
        </Panel>
      )}
    </div>
  );
}
