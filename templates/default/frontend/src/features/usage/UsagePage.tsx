import { TrashBin } from "@gravity-ui/icons";
import { Button } from "pui/button";
import { type DateRange, DateRangePicker } from "pui/date-range-picker";
import { ConfirmDialog } from "pui/dialog";
import { SegmentedControl } from "pui/segmented-control";
import { Select } from "pui/select";
import { Sunburst } from "pui/sunburst";
import { useMemo, useState } from "react";
import { clock, count, ms, percent, shortDay, tokens, usd } from "../../lib/format";
import { useCalls, useClearUsage, usePrompts, useProviders, useUsage } from "../../lib/hooks";
import { notify } from "../../lib/notify";
import type { Capability, UsageSummary } from "../../lib/types";
import { BarChart, Chip, Meter, PageHeader, Panel, SectionHeader, Skeleton, Stat, TablePager, usePager } from "../../ui";
import { CallsTable } from "./CallsTable";
import { dayCount, lastDays, MAX_DAYS, PRESETS, spendTree, toDayRange, utcToday } from "./usage";

type Metric = "cost" | "calls" | "tokens";
// A Select needs a value for "no filter".
const ALL = "__all";
const CAPABILITIES: { value: Capability; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "transcribe", label: "Transcription" },
  { value: "speech", label: "Speech" },
];

export function UsagePage() {
  const [range, setRange] = useState(() => lastDays(30));
  const [metric, setMetric] = useState<Metric>("cost");
  const [clearing, setClearing] = useState(false);
  const clear = useClearUsage();
  // The whole page (totals, charts, requests) narrows to one provider; "" = all of them.
  const [provider, setProvider] = useState("");
  // …and to what the requests did (text, transcription, speech); "" = everything.
  const [capability, setCapability] = useState<Capability | "">("");
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState<"" | "ok" | "error">("");
  const usage = useUsage(toDayRange(range), provider, capability);
  const pager = usePager("calls", [prompt, provider, status, capability].join("|"));
  const calls = useCalls({ prompt, provider, status, capability, limit: pager.pageSize, offset: pager.offset });
  const prompts = usePrompts();
  const providers = useProviders();
  const data = usage.data;
  const t = data?.totals;
  const days = dayCount(range);
  const pickRange = (next: DateRange) => {
    if (dayCount(next) > MAX_DAYS) notify.error(`Pick ${MAX_DAYS} days or fewer.`);
    else setRange(next);
  };

  return (
    <>
      <PageHeader
        title="Usage"
        description="Every model request with what it was billed for, cost and latency. Prices come from models.dev and are frozen on each call."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => setClearing(true)}>
              <TrashBin /> Clear usage
            </Button>
            <div className="w-40">
              <Select
                size="sm"
                label="What the requests did"
                hideLabel
                value={capability || ALL}
                onValueChange={(v) => setCapability(CAPABILITIES.find((c) => c.value === v)?.value ?? "")}
                options={[{ value: ALL, label: "Everything" }, ...CAPABILITIES]}
              />
            </div>
            <div className="w-44">
              <Select
                size="sm"
                label="Provider"
                hideLabel
                value={provider || ALL}
                onValueChange={(v) => setProvider(v === ALL ? "" : v)}
                options={[{ value: ALL, label: "All providers" }, ...(providers.data ?? []).map((p) => ({ value: p.id, label: p.name }))]}
              />
            </div>
            <DateRangePicker size="sm" label="Range" value={range} onChange={pickRange} presets={PRESETS} maxDate={utcToday()} />
          </div>
        }
      />
      <ConfirmDialog
        open={clearing}
        onOpenChange={setClearing}
        title="Clear all usage?"
        description="Deletes every recorded call — tokens, cost and saved payloads — for all time and every provider, not just this view. Prompts, providers and prices stay. This can't be undone."
        confirmLabel="Clear usage"
        tone="danger"
        onConfirm={() => clear.mutateAsync()}
      />

      <div className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Spend"
          loading={!t}
          value={usd(t?.cost_usd ?? 0)}
          hint={t?.unpriced_calls ? <Chip tone="warn">{t.unpriced_calls} unpriced</Chip> : days === 1 ? "1 day" : `${days} days`}
        />
        <Stat label="Requests" loading={!t} value={count(t?.calls ?? 0)} hint={t ? `${percent(t.error_rate)} errors` : undefined} />
        {capability === "transcribe" ? (
          <Stat label="Audio heard" loading={!t} value={clock(t?.audio_seconds ?? 0)} hint={t ? `${tokens(t.input_tokens)} tokens in` : undefined} />
        ) : capability === "speech" ? (
          <Stat label="Characters spoken" loading={!t} value={count(t?.characters ?? 0)} hint={t ? `${tokens(t.output_tokens)} tokens out` : undefined} />
        ) : (
          <Stat
            label="Tokens"
            loading={!t}
            value={tokens((t?.input_tokens ?? 0) + (t?.output_tokens ?? 0))}
            hint={t ? `${tokens(t.input_tokens)} in · ${tokens(t.output_tokens)} out` : undefined}
          />
        )}
        <Stat label="Latency p95" loading={!t} value={ms(t?.p95_latency_ms ?? 0)} hint={t ? `p50 ${ms(t.p50_latency_ms)}` : undefined} />
      </div>

      <Panel
        className="mt-3"
        title="Daily"
        actions={
          <SegmentedControl
            size="sm"
            label="Metric"
            value={metric}
            onValueChange={(v) => setMetric(v === "calls" || v === "tokens" ? v : "cost")}
            options={[
              { value: "cost", label: "Cost" },
              { value: "calls", label: "Requests" },
              { value: "tokens", label: "Tokens" },
            ]}
          />
        }
        bodyClassName="px-4 pb-4 pt-3"
      >
        <DailyChart data={data} metric={metric} />
      </Panel>

      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
        <Panel className="lg:row-span-2" title="Spend by provider" bodyClassName="p-4">
          {data ? <SpendChart data={data} /> : <Skeleton className="h-64" />}
        </Panel>
        <Breakdown
          title="By model"
          rows={(data?.by_model ?? []).map((r) => ({ key: `${r.provider_name}/${r.model}`, label: r.model, sub: r.provider_name, ...r }))}
        />
        <Breakdown title="By prompt" rows={(data?.by_prompt ?? []).map((r) => ({ key: r.prompt_key, label: r.prompt_key, ...r }))} />
      </div>

      <section className="mt-6">
        <SectionHeader
          title="Requests"
          actions={
            <>
              <div className="w-44">
                <Select
                  size="sm"
                  label="Prompt"
                  hideLabel
                  value={prompt || ALL}
                  onValueChange={(v) => setPrompt(v === ALL ? "" : v)}
                  options={[{ value: ALL, label: "All prompts" }, ...(prompts.data ?? []).map((p) => ({ value: p.key, label: p.name }))]}
                />
              </div>
              <SegmentedControl
                size="sm"
                label="Status"
                value={status || "all"}
                onValueChange={(v) => setStatus(v === "ok" || v === "error" ? v : "")}
                options={[
                  { value: "all", label: "All" },
                  { value: "ok", label: "OK" },
                  { value: "error", label: "Errors" },
                ]}
              />
            </>
          }
        />
        <Panel footer={<TablePager label="Requests pages" pager={pager} total={calls.data?.total} />}>
          <CallsTable calls={calls.data?.items} loading={calls.isPending} />
        </Panel>
      </section>
    </>
  );
}

function DailyChart({ data, metric }: { data: UsageSummary | undefined; metric: Metric }) {
  const rows = data?.by_day ?? [];
  const pick = (r: UsageSummary["by_day"][number]) => (metric === "cost" ? r.cost_usd : metric === "calls" ? r.calls : r.tokens);
  const fmt = metric === "cost" ? (v: number) => usd(v) : metric === "calls" ? count : tokens;
  return (
    <BarChart
      height={180}
      format={fmt}
      data={rows.map((r) => ({
        key: r.day,
        label: shortDay(r.day),
        value: pick(r),
        hint: `${usd(r.cost_usd)} · ${count(r.calls)} req · ${tokens(r.tokens)} tok`,
      }))}
    />
  );
}

function SpendChart({ data }: { data: UsageSummary }) {
  const tree = useMemo(() => spendTree(data.by_model), [data.by_model]);
  return (
    <Sunburst
      data={tree}
      label="Spend by provider and model"
      formatValue={(v) => usd(v)}
      size={260}
      emptyLabel={data.by_model.length ? "No priced spend" : "Nothing in this range"}
    />
  );
}

function Breakdown({
  title,
  rows,
}: {
  title: string;
  rows: { key: string; label: string; sub?: string; calls: number; cost_usd: number; tokens: number; avg_latency_ms: number }[];
}) {
  const max = Math.max(...rows.map((r) => r.cost_usd), 0);
  return (
    <Panel title={title}>
      {rows.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-muted">Nothing in this range.</div>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((row) => (
            <li key={row.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-2.5">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{row.label}</div>
                {row.sub && <div className="truncate text-xs text-muted">{row.sub}</div>}
              </div>
              <div className="text-right text-sm tabular-nums">{usd(row.cost_usd)}</div>
              <Meter value={row.cost_usd} max={max} />
              <div className="text-right text-xs tabular-nums text-muted">
                {count(row.calls)} req · {tokens(row.tokens)} tok · {ms(row.avg_latency_ms)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
