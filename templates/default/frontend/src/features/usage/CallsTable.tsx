import { Gear, Person, Sparkles, TriangleExclamation } from "../../ui/icons";
import { Drawer, DrawerContent, useDrawerItem } from "@/components/pui/drawer/drawer";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { useMemo, useState } from "react";
import { ago, clock, count, dateTime, ms, perMillion, tokens, usageOf, usd } from "../../lib/format";
import { formatJson, locateInputs } from "../../lib/highlight";
import { useCall, usePrompt } from "../../lib/hooks";
import type { LlmCall, LlmCallDetail, UnitRates } from "../../lib/types";
import { Chip, CodeBlock, CopyButton, DetailSkeleton, Dot, Empty, useColumnWidths } from "../../ui";

const COLUMNS: DataTableColumn<LlmCall>[] = [
  {
    key: "prompt",
    header: "Prompt",
    pinned: true,
    cell: (call) => (
      <div className="flex items-center gap-2">
        <Dot tone={call.status === "ok" ? "ok" : "danger"} />
        <span className="font-medium">{call.prompt_key}</span>
        {call.prompt_version !== null && <span className="text-xs text-muted">v{call.prompt_version}</span>}
        {call.source !== "api" && <Chip>{call.source}</Chip>}
      </div>
    ),
  },
  {
    key: "model",
    header: "Model",
    className: "max-w-[16rem] truncate",
    cell: (call) => <span className="mono text-xs text-ink-2">{call.model}</span>,
  },
  { key: "provider", header: "Provider", cell: (call) => <span className="text-ink-2">{call.provider_name}</span> },
  {
    key: "usage",
    header: "Usage",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (call) => <span className="text-ink-2">{usageOf(call)}</span>,
  },
  {
    key: "cost",
    header: "Cost",
    numeric: true,
    cell: (call) => (call.cost_usd === null ? <Chip tone="warn">unpriced</Chip> : usd(call.cost_usd, { precise: true })),
  },
  { key: "latency", header: "Latency", numeric: true, cell: (call) => <span className="text-ink-2">{ms(call.latency_ms)}</span> },
  {
    key: "when",
    header: "When",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (call) => <span className="text-muted">{ago(call.created_at)}</span>,
  },
];
const COMPACT = COLUMNS.filter((column) => column.key !== "provider");

export function CallsTable({ calls, loading, compact }: { calls: LlmCall[] | undefined; loading?: boolean; compact?: boolean }) {
  // The Overview's short list and the Usage log keep their own widths.
  const widths = useColumnWidths(compact ? "calls-latest" : "calls");
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <DataTable
        {...widths}
        aria-label="Model calls"
        columns={compact ? COMPACT : COLUMNS}
        rows={calls}
        loading={loading}
        rowLabel={(call) => `${call.prompt_key} · ${call.model}`}
        onRowAction={(call) => setOpen(call.id)}
        empty={<Empty title="No calls yet">Run a prompt — every request lands here with tokens, cost and latency.</Empty>}
        // The Panel around it draws the frame; pui's CSS is unlayered, so the override is !important.
      />
      <CallDrawer id={open} onClose={() => setOpen(null)} />
    </>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 truncate text-right">{children}</span>
    </div>
  );
}

function CallDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  // The last call opened stays on screen while the drawer slides out.
  const { data: call } = useCall(useDrawerItem(id) ?? null);
  // The prompt version's template tells which parts of the user message were inputs.
  const { data: prompt } = usePrompt(call?.request && call.prompt_version !== null ? call.prompt_key : "");
  const inputs = useMemo(() => {
    const template = prompt?.versions.find((v) => v.version === call?.prompt_version)?.user_template;
    return template && call?.request && isPrompt(call.request) ? locateInputs(template, call.request.user) : [];
  }, [prompt, call]);
  const response = useMemo(() => formatJson(call?.response), [call?.response]);
  return (
    <Drawer open={!!id} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent
        title={call ? `${call.prompt_key} · ${call.model}` : "Call"}
        description={call ? dateTime(call.created_at) : undefined}
        actions={call && <CopyButton size="sm" tooltip="Copy call as JSON" text={() => callJson(call)} />}
        width="40rem"
      >
        {!call ? (
          <DetailSkeleton />
        ) : (
          <div className="space-y-6">
            <section>
              <h3 className="mb-1 text-xs font-medium text-muted">Request</h3>
              <div className="divide-y divide-line">
                <Row label="Status">
                  <Chip tone={call.status === "ok" ? "ok" : "danger"}>{call.status}</Chip>
                </Row>
                <Row label="Provider">{call.provider_name || call.provider_kind}</Row>
                <Row label="Prompt">
                  {call.prompt_key}
                  {call.prompt_version !== null && ` v${call.prompt_version}`}{" "}
                  <span className="mono text-xs text-muted">{call.prompt_digest?.slice(0, 10)}</span>
                </Row>
                {call.capability !== "text" && <Row label="Did">{CAPABILITY[call.capability]}</Row>}
                <Row label="Latency">{ms(call.latency_ms)}</Row>
                <Row label="Source">{call.source}</Row>
              </div>
            </section>
            <section>
              <h3 className="mb-1 text-xs font-medium text-muted">Usage & cost</h3>
              <div className="divide-y divide-line">
                {(call.input_tokens > 0 || call.output_tokens > 0 || call.capability === "text") && (
                  <>
                    <Row label="Input">{tokens(call.input_tokens)}</Row>
                    <Row label="· cache read">{tokens(call.cache_read_tokens)}</Row>
                    <Row label="· cache write">{tokens(call.cache_write_tokens)}</Row>
                    {DETAIL.map(([key, label]) =>
                      call.usage_detail[key] ? (
                        <Row key={key} label={label}>
                          {tokens(call.usage_detail[key])}
                        </Row>
                      ) : null,
                    )}
                    <Row label="Output">{tokens(call.output_tokens)}</Row>
                  </>
                )}
                {call.audio_seconds > 0 && <Row label="Audio heard">{clock(call.audio_seconds)}</Row>}
                {call.characters > 0 && <Row label="Characters spoken">{count(call.characters)}</Row>}
                <Row label="Cost">{call.cost_usd === null ? "unpriced" : usd(call.cost_usd, { precise: true })}</Row>
                {call.pricing && (
                  <Row label="Rates">
                    <span className="mono text-xs">{rateLine(call.pricing.input, call.pricing.output, call.pricing.units)} · {call.pricing.catalog_id}</span>
                  </Row>
                )}
              </div>
            </section>
            <section className="space-y-3">
              <h3 className="text-xs font-medium text-muted">Messages</h3>
              {call.error && <CodeBlock title="Error" icon={<TriangleExclamation />} tone="danger" text={call.error} />}
              {call.request ? (
                <>
                  {isPrompt(call.request) ? (
                    <>
                      <CodeBlock title="System" icon={<Gear />} text={call.request.system} />
                      <CodeBlock title="User" icon={<Person />} tone="info" text={call.request.user} marks={inputs} />
                    </>
                  ) : (
                    <CodeBlock title="Request" icon={<Person />} tone="info" text={JSON.stringify(call.request, null, 2)} />
                  )}
                  {call.response !== null && (
                    <CodeBlock
                      title="Response"
                      icon={<Sparkles />}
                      tone="ok"
                      text={response ?? call.response}
                      badge={response && <Chip outline>JSON · formatted</Chip>}
                    />
                  )}
                </>
              ) : (
                <p className="text-xs text-muted">
                  Payloads aren’t stored. Set <code>APP_LOG_LLM_PAYLOADS=true</code> to keep prompts and outputs.
                </p>
              )}
            </section>
          </div>
        )}
      </DrawerContent>
    </Drawer>
  );
}

const CAPABILITY = { transcribe: "Transcription", speech: "Speech" } as const;

const DETAIL = [
  ["input_audio_tokens", "· audio in"],
  ["input_image_tokens", "· images in"],
  ["output_audio_tokens", "· audio out"],
] as const;

function isPrompt(request: NonNullable<LlmCallDetail["request"]>): request is { system: string; user: string } {
  return typeof request.system === "string" && typeof request.user === "string";
}

function rateLine(input: number | null, output: number | null, units: UnitRates = {}): string {
  const parts = input !== null || output !== null ? [`in ${perMillion(input)} · out ${perMillion(output)} /1M`] : [];
  if (units.audio_minute !== undefined) parts.push(`${perMillion(units.audio_minute)}/min`);
  if (units.characters !== undefined) parts.push(`${perMillion(units.characters)}/1M chars`);
  return parts.join(" · ") || "—";
}

/** The call as one JSON document, for pasting into an issue or another tool. */
function callJson(call: LlmCallDetail): string {
  return JSON.stringify(
    {
      prompt: { key: call.prompt_key, version: call.prompt_version, digest: call.prompt_digest },
      provider: call.provider_name || call.provider_kind,
      model: call.model,
      status: call.status,
      error: call.error,
      created_at: call.created_at,
      latency_ms: call.latency_ms,
      usage: {
        input_tokens: call.input_tokens,
        output_tokens: call.output_tokens,
        cache_read_tokens: call.cache_read_tokens,
        cache_write_tokens: call.cache_write_tokens,
        ...call.usage_detail,
        audio_seconds: call.audio_seconds,
        characters: call.characters,
        cost_usd: call.cost_usd,
      },
      capability: call.capability,
      ...(call.request && isPrompt(call.request)
        ? { system: call.request.system, user: call.request.user }
        : { request: call.request ?? null }),
      response: call.response,
    },
    null,
    2,
  );
}
