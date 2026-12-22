import { Ellipsis, TrashBin } from "../../ui/icons";
import { IconButton } from "@/components/pui/button/button";
import { type DateRange, DateRangePicker } from "@/components/pui/date-range-picker/date-range-picker";
import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { DropdownMenu } from "@/components/pui/dropdown-menu/dropdown-menu";
import { SegmentedControl } from "@/components/pui/segmented-control/segmented-control";
import { Select } from "@/components/pui/select/select";
import { useState } from "react";
import { useCan } from "../../app/session";
import { useCalls, useClearUsage, usePrompts, useProviders, useUsage } from "../../lib/hooks";
import { notify } from "../../lib/notify";
import type { Capability } from "../../lib/types";
import { PageHeader, Panel, SectionHeader, TablePager, usePager } from "../../ui";
import { Breakdown } from "./Breakdown";
import { CallsTable } from "./CallsTable";
import { Figures } from "./Figures";
import { CAPABILITIES, dayCount, lastDays, MAX_DAYS, PRESETS, toDayRange, zoneToday } from "./usage";

// A Select needs a value for "no filter".
const ALL = "__all";

export function UsagePage() {
  // Whole days in the workspace's time zone; the figures, the breakdown and the requests follow it.
  const [range, setRange] = useState(() => lastDays(30));
  const [clearing, setClearing] = useState(false);
  const clear = useClearUsage();
  const canClear = useCan("usage.manage");
  // The whole page narrows to one provider; "" = all of them.
  const [provider, setProvider] = useState("");
  // …and to what the requests did (text, transcription, speech); "" = everything.
  const [capability, setCapability] = useState<Capability | "">("");
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState<"" | "ok" | "error">("");
  const days = toDayRange(range);
  const usage = useUsage(days, provider, capability);
  const pager = usePager("calls", [prompt, provider, status, capability, days.start, days.end].join("|"));
  const calls = useCalls({ prompt, provider, status, capability, since: days.start, until: days.end, limit: pager.pageSize, offset: pager.offset });
  const prompts = usePrompts();
  const providers = useProviders();
  const pickRange = (next: DateRange) => {
    if (dayCount(next) > MAX_DAYS) notify.error(`Pick ${MAX_DAYS} days or fewer.`);
    else setRange(next);
  };

  return (
    <>
      <PageHeader
        title="Usage"
        description="Every model request with what it was billed for, its cost and latency. Prices come from models.dev and are frozen on each call."
        actions={
          canClear && (
            <DropdownMenu
              trigger={
                <IconButton size="sm" variant="ghost" aria-label="More actions">
                  <Ellipsis />
                </IconButton>
              }
              items={[{ label: "Clear usage…", icon: <TrashBin />, destructive: true, onSelect: () => setClearing(true) }]}
            />
          )
        }
      />
      <div className="mb-4 flex flex-wrap items-center gap-2" role="toolbar" aria-label="Filters">
        <DateRangePicker size="sm" label="Range" value={range} onChange={pickRange} presets={PRESETS} maxDate={zoneToday()} />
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
      </div>
      <ConfirmDialog
        size="sm"
        open={clearing}
        onOpenChange={setClearing}
        title="Clear all usage?"
        description="Deletes every recorded call — tokens, cost and saved payloads — for all time and every provider, not just this view. Prompts, providers and prices stay. This can't be undone."
        confirmLabel="Clear usage"
        tone="danger"
        onConfirm={() => clear.mutateAsync()}
      />

      <Figures data={usage.data} capability={capability} days={dayCount(range)} />

      <div className="mt-6">
        <Breakdown data={usage.data} capability={capability} />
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
