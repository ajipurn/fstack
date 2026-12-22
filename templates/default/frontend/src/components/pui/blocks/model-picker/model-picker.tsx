"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { buttonClass } from "../../button/button";
import { DropdownMenu, type DropdownEntry } from "../../dropdown-menu/dropdown-menu";
import { Spring, Ticker } from "../../lib/spring";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import type { ControlSize } from "../../lib/field";
import control from "../../lib/control.module.css";
import { BoxIcon, CheckIcon, ChevronDown, GaugeIcon, LayersIcon, PlusIcon } from "./icons";
import { SNAPPY } from "./motion";
import { EFFORTS, EFFORT_INFO, type Effort, type PickerModel, type PickerProvider } from "./model";
import { Swap } from "./swap";
import "../../lib/pui-foundation.css";
import styles from "./model-picker.module.css";

export type { Effort, MarkProps, PickerMark, PickerModel, PickerProvider } from "./model";

export interface ModelPickerProps {
  /** Every model the picker offers. At least one. */
  models: PickerModel[];
  /** The providers the models belong to; More models groups by them, in this order. */
  providers: PickerProvider[];
  /** Ids of the models listed first, in order. Defaults to the first four models. */
  featured?: string[];
  /** The selected model id (controlled). */
  value?: string;
  /** The model selected at first. Defaults to the first featured model. */
  defaultValue?: string;
  onValueChange?: (id: string, model: PickerModel) => void;
  /** The effort level (controlled). A level the model does not accept shows as the nearest one it does. */
  effort?: Effort;
  /** The effort at first. Defaults to the selected model's default effort. */
  defaultEffort?: Effort;
  onEffortChange?: (effort: Effort) => void;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Shows the selected model's description, context, prices and effort under the trigger. */
  showSummary?: boolean;
  /** The line under the summary's facts. */
  note?: ReactNode;
  /** A search field at the top of the menu that finds any model by name, id or provider. */
  searchable?: boolean;
  /** With `searchable`, a typed id the list doesn't have can be picked as a model of its own. */
  allowCustom?: boolean;
  /**
   * "showcase" centres the picker on a stage of its own; "field" fits it into a form, full width and without the stage;
   * "inline" is the pill alone, as wide as its text, for a row of controls such as a card's header: a quiet secondary
   * button with the model's `shortName` and a short effort word, no summary, and the menu at its end.
   */
  layout?: "showcase" | "field" | "inline";
  /** The pill's height, corners and text on the control ramp. Defaults to "md", and to "sm" with `layout="inline"`. */
  size?: ControlSize;
  /** Names the pill as "<label>: <model>" when no `<label htmlFor>` or `aria-labelledby` names it. */
  label?: string;
  /** The pill's text while `value` is "". */
  placeholder?: string;
  /** The pill's id, for a `<label htmlFor>`, which then names the pill. */
  id?: string;
  /** Names the pill by a label elsewhere on the page, as a form field's label does. */
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  disabled?: boolean;
  className?: string;
}

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");
const effortWord = (e: Effort) => EFFORT_INFO[e].label.toLowerCase();
const trim = (n: number) => String(Math.round(n * 10) / 10);
const formatTokens = (n: number) => (n >= 1_000_000 ? `${trim(n / 1_000_000)}M tokens` : `${trim(n / 1000)}K tokens`);
const formatPrice = (n?: number) => (n === undefined ? "Unpriced" : `$${n.toFixed(2)}`);
/** A model id the list doesn't have, picked from the search field. */
const customModel = (id: string): PickerModel => ({ id, name: id, provider: "", blurb: "Custom model" });

/** A level the model does not accept moves to the nearest one it does (the lighter one on a tie). */
function snapEffort(effort: Effort, levels: Effort[]): Effort {
  if (levels.includes(effort)) return effort;
  const at = EFFORTS.indexOf(effort);
  return levels.reduce((best, l) => (Math.abs(EFFORTS.indexOf(l) - at) < Math.abs(EFFORTS.indexOf(best) - at) ? l : best), levels[0]);
}

export function ModelPicker({
  models,
  providers,
  featured: featuredProp,
  value: valueProp,
  defaultValue,
  onValueChange,
  effort: effortProp,
  defaultEffort,
  onEffortChange,
  open,
  defaultOpen = false,
  onOpenChange,
  showSummary = true,
  note = "Prices per million tokens",
  searchable = false,
  allowCustom = false,
  layout = "showcase",
  size,
  label: fieldLabel = "Model",
  placeholder = "Choose a model",
  id,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
  disabled,
  className,
}: ModelPickerProps) {
  const reduced = useReducedMotion();

  const byId = useMemo(() => new Map(models.map((m) => [m.id, m])), [models]);
  const providerOf = useMemo(() => new Map(providers.map((p) => [p.id, p])), [providers]);
  const featured = useMemo(() => {
    const ids = featuredProp ?? models.slice(0, 4).map((m) => m.id);
    return ids.map((i) => byId.get(i)).filter((m): m is PickerModel => !!m);
  }, [featuredProp, models, byId]);
  const groups = useMemo(() => {
    const shown = new Set(featured.map((m) => m.id));
    return providers
      .map((p) => ({ provider: p, models: models.filter((m) => m.provider === p.id && !shown.has(m.id)) }))
      .filter((g) => g.models.length);
  }, [providers, models, featured]);

  const [valueState, setValueState] = useState(() => defaultValue ?? featured[0]?.id ?? models[0].id);
  const selected = valueProp ?? valueState;
  // An empty value is no model yet: the pill asks for one and the summary waits.
  const model = selected === "" ? undefined : byId.get(selected) ?? (allowCustom ? customModel(selected) : models[0]);
  const custom = !!model && !byId.has(model.id);
  const hasEffort = models.some((m) => m.effort);
  const [query, setQuery] = useState("");
  const [effortState, setEffortState] = useState<Effort>(() => defaultEffort ?? model?.effort?.default ?? "medium");
  const effortValue = effortProp ?? effortState;
  const effort = model?.effort ? snapEffort(effortValue, model.effort.levels) : undefined;
  const [live, setLive] = useState("");
  const [confirm, setConfirm] = useState<{ n: number; text: string } | null>(null);

  const textBox = useRef<HTMLSpanElement>(null);
  const measure = useRef<HTMLSpanElement>(null);

  const announce = (message: string, text: string) => {
    setLive(message);
    setConfirm((c) => ({ n: (c?.n ?? 0) + 1, text }));
  };
  // The confirmation stays 2.6 s after the last change.
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(null), 2600);
    return () => clearTimeout(t);
  }, [confirm]);

  // The menu calls these once it has closed and the pill has focus again, and only for a new choice.
  const pickModel = (id: string) => {
    const next = byId.get(id) ?? (allowCustom && id ? customModel(id) : undefined);
    if (!next || next.id === model?.id) return;
    if (valueProp === undefined) setValueState(next.id);
    onValueChange?.(next.id, next);
    let level: Effort | undefined;
    if (next.effort) {
      level = snapEffort(effortValue, next.effort.levels);
      if (level !== effortValue) {
        if (effortProp === undefined) setEffortState(level);
        onEffortChange?.(level);
      }
    }
    announce(`Now using ${next.name}${level ? `, ${effortWord(level)} effort` : ""}`, model ? `Switched from ${model.name}` : `Picked ${next.name}`);
  };

  const pickEffort = (level: Effort) => {
    if (level === effort || !model) return;
    if (effortProp === undefined) setEffortState(level);
    onEffortChange?.(level);
    announce(`${model.name}, ${effortWord(level)} effort`, `Effort set to ${effortWord(level)}`);
  };

  // The pill's text area springs to the width of the new name; an invisible copy measures it.
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  useLayoutEffect(() => {
    const box = textBox.current!;
    const copy = measure.current!;
    const width = new Spring(0, { ...SNAPPY, eps: 0.05 });
    let placed = false;
    const write = () => void (box.style.width = `${width.x}px`);
    const ticker = new Ticker((dt) => {
      width.step(dt);
      write();
      return !width.resting;
    });
    const ro = new ResizeObserver(() => {
      const w = Math.ceil(copy.getBoundingClientRect().width);
      if (!placed || reducedRef.current) {
        placed = true;
        ticker.stop();
        width.snap(w);
        write();
      } else if (w !== width.target) {
        width.target = w;
        ticker.kick();
      }
    });
    ro.observe(copy);
    return () => {
      ro.disconnect();
      ticker.stop();
    };
  }, []);

  // A model without its own mark wears its provider's, in the provider's colour; one without either, a plain box.
  const markOf = (m: PickerModel, className: string) => {
    const p = providerOf.get(m.provider);
    const Mark = m.mark ?? p?.mark;
    const color = m.color ?? (m.mark ? undefined : p?.color);
    return Mark ? <Mark className={className} style={color ? { color } : undefined} /> : <BoxIcon className={className} />;
  };

  const moreValue = !model || custom || featured.some((m) => m.id === model.id) ? undefined : model.name;
  // A custom model stays listed, checked, after the featured ones.
  const items: DropdownEntry[] = [
    {
      type: "radio",
      value: model?.id ?? "",
      onValueChange: pickModel,
      options: [...featured, ...(model && custom ? [model] : [])]
        .map((m) => ({ value: m.id, label: m.name, description: m.blurb, icon: markOf(m, styles.menuMark) })),
    },
  ];
  if (model?.effort && effort) {
    const { levels, default: fallback } = model.effort;
    items.push({
      type: "submenu",
      label: "Effort",
      icon: <GaugeIcon className={styles.menuIcon} />,
      accessory: EFFORT_INFO[effort].label,
      items: [
        {
          type: "radio",
          value: effort,
          onValueChange: (level) => pickEffort(level as Effort),
          options: levels.map((level) => ({
            value: level,
            label: EFFORT_INFO[level].label,
            description: EFFORT_INFO[level].blurb,
            accessory: level === fallback ? "Default" : undefined,
          })),
        },
      ],
    });
  }
  if (groups.length) {
    items.push({
      type: "submenu",
      label: "More models",
      icon: <LayersIcon className={styles.menuIcon} />,
      accessory: moreValue && <span className={styles.menuValue}>{moreValue}</span>,
      items: groups.map((g) => ({
        type: "radio",
        label: g.provider.name,
        value: model?.id ?? "",
        onValueChange: pickModel,
        options: g.models.map((m) => ({ value: m.id, label: m.name, icon: markOf(m, styles.compactMark), accessory: m.tag })),
      })),
    });
  }
  // A line between the featured models and the rows after them.
  if (featured.length && items[1]) items[1].separatorBefore = true;

  // While the field has text, the menu lists every match instead, then the typed id when the list doesn't have it.
  const typed = query.trim();
  const needle = typed.toLowerCase();
  const matches = needle ? models.filter((m) =>
    [m.name, m.id, providerOf.get(m.provider)?.name ?? ""].some((text) => text.toLowerCase().includes(needle))) : [];
  const results: DropdownEntry[] = [];
  if (matches.length) {
    results.push({
      type: "radio",
      value: model?.id ?? "",
      onValueChange: pickModel,
      options: matches.map((m) => ({
        value: m.id, label: m.name, description: providerOf.get(m.provider)?.name, icon: markOf(m, styles.compactMark), accessory: m.tag,
      })),
    });
  }
  if (allowCustom && typed && !byId.has(typed)) {
    results.push({ label: `Use "${typed}"`, description: "A model id the list doesn't have", icon: <PlusIcon className={styles.menuIcon} />,
      onSelect: () => pickModel(typed), separatorBefore: true });
  }
  if (!results.length) results.push({ type: "label", label: "No models match" });

  const inline = layout === "inline";
  const ramp = size ?? (inline ? "sm" : "md");
  const key = `${model?.id ?? ""}|${effort ?? ""}`;
  const pillText = model ? (
    <>
      <span className={styles.triggerName}>{inline ? model.shortName ?? model.name : model.name}</span>
      {effort && <>{" "}<span className={styles.triggerEffort}>{EFFORT_INFO[effort][inline ? "short" : "label"]}</span></>}
    </>
  ) : <span className={cx(styles.triggerName, styles.placeholder)}>{placeholder}</span>;
  const facts: [string, string][] = model ? [
    ["Context", model.context === undefined ? "Unknown" : formatTokens(model.context)],
    ["Input", formatPrice(model.price?.input)],
    ["Output", formatPrice(model.price?.output)],
  ] : [];
  // Effort only means something next to models that have it.
  if (model && hasEffort) facts.push(["Effort", effort ? EFFORT_INFO[effort].label : "Fixed"]);

  return (
    <div className={cx(styles.root, className)} data-layout={layout}>
      <div className={styles.stage}>
        <DropdownMenu
          items={needle ? results : items}
          search={searchable ? { label: "Search models", placeholder: allowCustom ? "Search or type a model id" : "Search models",
            value: query, onValueChange: setQuery } : undefined}
          side="bottom"
          align={layout === "field" ? "start" : inline ? "end" : "center"}
          disabled={disabled}
          open={open}
          defaultOpen={defaultOpen}
          onOpenChange={(next) => {
            if (!next) setQuery("");
            onOpenChange?.(next);
          }}
          trigger={
            // The pill's name is its own text with hidden words around it, "Model: Claude Opus 5.5 High effort", so it
            // always contains what a speech user reads, even beside a mark that draws letters. The menu popup says the rest.
            <button type="button" id={id} aria-labelledby={labelledBy} aria-describedby={describedBy}
              data-size={ramp}
              className={inline ? buttonClass({ size: ramp, variant: "secondary", className: styles.inline }) : cx(control[ramp], styles.trigger)}
              disabled={disabled}>
              <span className={styles.srOnly}>{`${fieldLabel}: `}</span>
              <span className={styles.triggerMark} aria-hidden="true">
                <Swap id={model?.id ?? ""} className={styles.triggerMarkLayer} from="scale(0.9)" reduced={reduced}>
                  {model ? markOf(model, styles.mark) : <BoxIcon className={styles.mark} />}
                </Swap>
              </span>
              <span ref={textBox} className={styles.triggerText}>
                <span ref={measure} data-key={key} className={cx(styles.triggerInner, styles.measure)} aria-hidden="true">
                  {pillText}
                </span>
                <Swap id={key} className={styles.triggerInner} from="translateY(3px)" reduced={reduced}>
                  {pillText}
                </Swap>
              </span>
              {effort && <span className={styles.srOnly}> effort</span>}
              <ChevronDown className={styles.chevron} />
            </button>
          }
        />

        {showSummary && !inline && model && (
          <section className={styles.summary} aria-label="Selected model">
            {/* The slot keeps its height across models only when some model has a description. */}
            {models.some((m) => m.description) && (
              <div className={styles.descriptionSlot}>
                <Swap id={model.id} as="p" className={styles.description} from="translateY(4px)" reduced={reduced}>
                  {model.description}
                </Swap>
              </div>
            )}
            <dl className={styles.facts} data-count={facts.length}>
              {facts.map(([name, value]) => (
                <div key={name} className={styles.fact}>
                  <dt>{name}</dt>
                  <dd>
                    <span className={styles.swap}>
                      <Swap id={value} from="translateY(3px)" reduced={reduced}>
                        {value}
                      </Swap>
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            {note && <p className={styles.note}>{note}</p>}
            {/* A form shows the choice in the pill; the status line still announces it. */}
            {layout === "showcase" && (
              <div className={styles.changeSlot}>
                <Swap id={confirm ? `c${confirm.n}` : "none"} as="p" className={styles.change} from="translateY(4px)" reduced={reduced}>
                  {confirm && (
                    <>
                      <CheckIcon />
                      {confirm.text}
                    </>
                  )}
                </Swap>
              </div>
            )}
          </section>
        )}
      </div>
      <p className={styles.srOnly} role="status" aria-live="polite">
        {live}
      </p>
    </div>
  );
}
