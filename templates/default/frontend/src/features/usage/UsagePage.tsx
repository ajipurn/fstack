import { Ellipsis, TrashBin } from "@gravity-ui/icons";
import { IconButton } from "pui/button";
import { ConfirmDialog } from "pui/dialog";
import { DropdownMenu } from "pui/dropdown-menu";
import { MetricExplorer } from "pui/metric-explorer";
import { SegmentedControl } from "pui/segmented-control";
import { Select } from "pui/select";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { count, ms } from "../../lib/format";
import { useCalls, useClearUsage, usePrompts, useProviders, useUsage } from "../../lib/hooks";
import type { Capability } from "../../lib/types";
import { ChartSkeleton, Chip, PageHeader, Panel, SectionHeader, TablePager, usePager } from "../../ui";
import { Breakdown } from "./Breakdown";
import { CallsTable } from "./CallsTable";
import { daysOf, endDateOf, RANGES, requestMetrics, SERIES_DAYS, unitOf } from "./metrics";
import { CAPABILITIES, lastDays, toDayRange } from "./usage";

// A Select needs a value for "no filter".
const ALL = "__all";

export function UsagePage() {
  // The window (7, 30 or 90 days up to today), picked in the header or in the explorer's
  // chart; the figures, the breakdown and the log all follow it.
  const [range, setRange] = useState("30d");
  const [clearing, setClearing] = useState(false);
  const clear = useClearUsage();
  // The whole page (figures, breakdown, requests) narrows to one provider; "" = all of them.
  const [provider, setProvider] = useState("");
  // …and to what the requests did (text, transcription, speech); "" = everything.
  const [capability, setCapability] = useState<Capability | "">("");
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState<"" | "ok" | "error">("");
  const days = daysOf(range);
  const span = toDayRange(lastDays(days));
  // The explorer compares each window with the one before, so its series go twice as far back.
  const series = useUsage(toDayRange(lastDays(SERIES_DAYS)), provider, capability);
  const usage = useUsage(span, provider, capability);
  const pager = usePager("calls", [prompt, provider, status, capability, span.start].join("|"));
  const calls = useCalls({ prompt, provider, status, capability, since: span.start, limit: pager.pageSize, offset: pager.offset });
  const prompts = usePrompts();
  const providers = useProviders();
  const unit = unitOf(capability);
  const byDay = series.data?.by_day;
  const metrics = useMemo(() => (byDay?.length ? requestMetrics(byDay, ["spend", "requests", unit, "errors", "latency"]) : undefined), [byDay, unit]);
  const t = usage.data?.totals;

  return (
    <>
      <PageHeader
        title="Usage"
        description="Every model request with what it was billed for, cost and latency. Prices come from models.dev and are frozen on each call."
        actions={
          <div className="flex flex-wrap items-center gap-2">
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
            <SegmentedControl
              size="sm"
              label="Range"
              value={range}
              onValueChange={setRange}
              options={RANGES.map(({ id, label }) => ({ value: id, label }))}
            />
            <DropdownMenu
              trigger={
                <IconButton size="sm" variant="ghost" aria-label="More actions">
                  <Ellipsis />
                </IconButton>
              }
              items={[{ label: "Clear usage…", icon: <TrashBin />, destructive: true, onSelect: () => setClearing(true) }]}
            />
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

      {!!t?.unpriced_calls && (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
          <Chip tone="warn">{count(t.unpriced_calls)} unpriced</Chip>
          Spend leaves out requests on models without a price.
          <Link to="/configure/models" className="text-ink underline decoration-line-3 underline-offset-2">
            Add prices
          </Link>
        </p>
      )}
      {metrics && byDay ? (
        <MetricExplorer
          title="Requests"
          subtitle={t ? `By UTC day · latency p50 ${ms(t.p50_latency_ms)}, p95 ${ms(t.p95_latency_ms)} over ${days} days` : "By UTC day"}
          metrics={metrics}
          endDate={endDateOf(byDay)}
          ranges={RANGES}
          range={range}
          onRangeChange={setRange}
        />
      ) : (
        <ChartSkeleton head height="12rem" />
      )}

      <div className="mt-3">
        <Breakdown data={usage.data} unit={unit} />
      </div>

      <section className="mt-6">
        <SectionHeader
          title="Request log"
          meta={`Last ${days} days`}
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
