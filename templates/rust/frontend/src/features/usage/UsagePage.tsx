import { useState } from "react";
import { count, ms, percent, shortDay, tokens, usd } from "../../lib/format";
import { useCalls, useUsage } from "../../lib/hooks";
import type { UsageSummary } from "../../lib/types";
import { BarChart, Chip, Meter, PageHeader, Panel, SectionHeader, Segmented, Stat } from "../../ui";
import { CallsTable } from "./CallsTable";

type Metric = "cost" | "calls" | "tokens";

const RANGES = [
  { value: "7", label: "7d" },
  { value: "30", label: "30d" },
  { value: "90", label: "90d" },
] as const;

export function UsagePage() {
  const [days, setDays] = useState<"7" | "30" | "90">("30");
  const [metric, setMetric] = useState<Metric>("cost");
  const [status, setStatus] = useState<"" | "ok" | "error">("");
  const usage = useUsage(Number(days));
  const calls = useCalls({ status });
  const t = usage.data;

  return (
    <>
      <PageHeader
        title="Usage"
        description="Every model request with tokens, cost and latency. Calls are priced when they're made, with the rates in Configure → Models & pricing."
        actions={<Segmented aria-label="Range" value={days} onChange={setDays} options={[...RANGES]} />}
      />

      <div className="stagger grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Spend"
          loading={!t}
          value={usd(t?.cost_usd ?? 0)}
          hint={t?.unpriced ? <Chip tone="warn">{t.unpriced} unpriced</Chip> : `${days} days`}
        />
        <Stat
          label="Requests"
          loading={!t}
          value={count(t?.calls ?? 0)}
          hint={t ? `${percent(t.calls ? t.errors / t.calls : 0)} errors` : undefined}
        />
        <Stat
          label="Tokens"
          loading={!t}
          value={tokens((t?.input_tokens ?? 0) + (t?.output_tokens ?? 0))}
          hint={t ? `${tokens(t.input_tokens)} in · ${tokens(t.output_tokens)} out` : undefined}
        />
        <Stat label="Latency" loading={!t} value={ms(t?.avg_latency_ms ?? 0)} hint="Average per request" />
      </div>

      <Panel
        className="mt-3"
        title="Daily"
        actions={
          <Segmented
            size="sm"
            aria-label="Metric"
            value={metric}
            onChange={setMetric}
            options={[
              { value: "cost", label: "Cost" },
              { value: "calls", label: "Requests" },
              { value: "tokens", label: "Tokens" },
            ]}
          />
        }
        bodyClassName="px-4 pb-4 pt-3"
      >
        <DailyChart data={t} metric={metric} />
      </Panel>

      <ByModel rows={t?.by_model ?? []} />

      <section className="mt-6">
        <SectionHeader
          title="Requests"
          meta="Rows from a run open it"
          actions={
            <Segmented
              size="sm"
              aria-label="Status"
              value={status || "all"}
              onChange={(v) => setStatus(v === "all" ? "" : (v as "ok" | "error"))}
              options={[
                { value: "all", label: "All" },
                { value: "ok", label: "OK" },
                { value: "error", label: "Errors" },
              ]}
            />
          }
        />
        <Panel>
          <CallsTable calls={calls.data} loading={calls.isPending} />
        </Panel>
      </section>
    </>
  );
}

function DailyChart({ data, metric }: { data: UsageSummary | undefined; metric: Metric }) {
  const rows = data?.days ?? [];
  const pick = (r: UsageSummary["days"][number]) => (metric === "cost" ? (r.cost_usd ?? 0) : metric === "calls" ? r.calls : r.tokens);
  const fmt = metric === "cost" ? (v: number) => usd(v) : metric === "calls" ? count : tokens;
  return (
    <BarChart
      height={180}
      format={fmt}
      data={rows.map((r) => ({
        key: r.day,
        label: shortDay(r.day),
        value: pick(r),
        hint: `${usd(r.cost_usd ?? 0)} · ${count(r.calls)} req · ${tokens(r.tokens)} tok`,
      }))}
    />
  );
}

function ByModel({ rows }: { rows: UsageSummary["by_model"] }) {
  const max = Math.max(...rows.map((r) => r.cost_usd ?? 0), 0);
  return (
    <Panel className="mt-3" title="By model">
      {rows.length === 0 ? (
        <div className="px-4 py-10 text-center text-sm text-muted">Nothing in this range.</div>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((row) => (
            <li
              key={`${row.provider}/${row.model}`}
              className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-2.5"
            >
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{row.model}</div>
                <div className="truncate text-xs text-muted">{row.provider}</div>
              </div>
              <div className="text-right text-sm tabular-nums">
                {row.cost_usd === null ? <Chip tone="warn">unpriced</Chip> : usd(row.cost_usd)}
              </div>
              <Meter value={row.cost_usd ?? 0} max={max} />
              <div className="text-right text-xs tabular-nums text-muted">
                {count(row.calls)} req{row.errors ? ` · ${count(row.errors)} failed` : ""} · {ms(row.avg_latency_ms)}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
