import { ArrowsRotateRight, Pencil } from "@gravity-ui/icons";
import { useDeferredValue, useState } from "react";
import { ago, perMillion, tokens } from "../../lib/format";
import { useModels, useSetPrice, useSyncPrices } from "../../lib/hooks";
import type { CatalogModel } from "../../lib/types";
import { Button, Chip, cn, Dialog, Empty, Field, Input, PageHeader, Panel, SearchField, SectionHeader, Select, Skeleton } from "../../ui";

export function ModelsPage() {
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState("");
  const deferred = useDeferredValue(query);
  const models = useModels(catalog, deferred);
  const sync = useSyncPrices();
  const summary = models.data?.summary;
  const [pricing, setPricing] = useState<Partial<CatalogModel> | null>(null);

  return (
    <>
      <PageHeader
        title="Models & pricing"
        description={
          <>
            USD per 1M tokens from <a className="text-ink underline decoration-line-3 underline-offset-2" href="https://models.dev" target="_blank" rel="noreferrer">models.dev</a>.
            Each call stores the rate it was billed at, so refreshing never rewrites history.
          </>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Button onPress={() => setPricing({ catalog_id: catalog })}>
              <Pencil /> Set a price
            </Button>
            <Button pending={sync.isPending} onPress={() => sync.mutate()}>
              <ArrowsRotateRight /> Sync from models.dev
            </Button>
          </div>
        }
      />
      <SectionHeader
        title="Catalog"
        meta={summary ? `${summary.models.toLocaleString()} models · ${summary.catalogs} catalogs · updated ${ago(summary.updated_at)}` : undefined}
        actions={
          <>
            <div className="w-44">
              <Select
                size="sm"
                aria-label="Catalog"
                value={catalog || "__all"}
                onChange={(v) => setCatalog(v === "__all" ? "" : v)}
                options={[
                  { value: "__all", label: "All catalogs" },
                  ...(models.data?.catalogs ?? []).map((c) => ({ value: c.catalog_id, label: c.catalog_id, description: `${c.models} models` })),
                ]}
              />
            </div>
            <SearchField size="sm" className="w-56" placeholder="Search models" value={query} onChange={setQuery} />
          </>
        }
      />
      <Panel>
        {models.isPending ? (
          <Skeleton className="m-4 h-48" />
        ) : !summary?.models ? (
          <Empty
            icon={<ArrowsRotateRight />}
            title="No prices yet"
            action={
              <Button variant="primary" pending={sync.isPending} onPress={() => sync.mutate()}>
                Sync now
              </Button>
            }
          >
            Pull the public price list once, or set a model's price by hand; calls on unknown models are recorded as
            “unpriced”.
          </Empty>
        ) : (
          <div className={cn("table-wrap transition-opacity", models.isPlaceholderData && "opacity-60")}>
            <table className="table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Catalog</th>
                  <th className="num">Input</th>
                  <th className="num">Output</th>
                  <th className="num">Cache read</th>
                  <th className="num">Context</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {models.data?.models.map((m) => (
                  <tr key={`${m.catalog_id}/${m.model_id}`}>
                    <td className="max-w-[22rem]">
                      <div className="truncate font-medium">{m.name}</div>
                      <div className="mono truncate text-xs text-muted">{m.model_id}</div>
                    </td>
                    <td>
                      <div className="flex items-center gap-1.5">
                        <span className="text-ink-2">{m.catalog_id}</span>
                        {m.source === "manual" && <Chip tone="accent">manual</Chip>}
                        {m.reasoning && <Chip>reasoning</Chip>}
                      </div>
                    </td>
                    <td className="num">{perMillion(m.input)}</td>
                    <td className="num">{perMillion(m.output)}</td>
                    <td className="num text-ink-2">{perMillion(m.cache_read)}</td>
                    <td className="num text-ink-2">{m.context_limit ? tokens(m.context_limit) : "—"}</td>
                    <td className="w-0">
                      <Button size="xs" variant="ghost" icon aria-label={`Set the price of ${m.model_id}`} onPress={() => setPricing(m)}>
                        <Pencil />
                      </Button>
                    </td>
                  </tr>
                ))}
                {models.data && models.data.models.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-muted">
                      No matches.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {pricing && <PriceDialog initial={pricing} onClose={() => setPricing(null)} />}
    </>
  );
}

const rate = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));

/** A price set by hand, USD per 1M tokens: a models.dev sync never overwrites it. */
function PriceDialog({ initial, onClose }: { initial: Partial<CatalogModel>; onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const save = useSetPrice();
  const [form, setForm] = useState({
    catalog_id: initial.catalog_id ?? "",
    model_id: initial.model_id ?? "",
    input: rate(initial.input),
    output: rate(initial.output),
    cache_read: rate(initial.cache_read),
  });
  const set = (field: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [field]: e.target.value }));
  const close = () => {
    setOpen(false);
    setTimeout(onClose, 200);
  };
  const number = (value: string) => (value.trim() === "" ? Number.NaN : Number(value));
  const valid =
    form.catalog_id.trim() && form.model_id.trim() && Number.isFinite(number(form.input)) && Number.isFinite(number(form.output));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title="Set a price"
      description="USD per 1M tokens, for a model models.dev doesn't list or one you pay another rate for. Syncing keeps it."
      width="30rem"
      footer={
        <>
          <Button onPress={close}>Cancel</Button>
          <Button
            variant="primary"
            isDisabled={!valid}
            pending={save.isPending}
            onPress={() =>
              save.mutate(
                {
                  catalog_id: form.catalog_id.trim(),
                  model_id: form.model_id.trim(),
                  name: initial.name,
                  input: number(form.input),
                  output: number(form.output),
                  cache_read: form.cache_read.trim() ? number(form.cache_read) : null,
                },
                { onSuccess: close },
              )
            }
          >
            Save price
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-x-3 gap-y-4">
        <Field label="Catalog" hint="The provider's pricing catalog">
          <Input className="mono" value={form.catalog_id} placeholder="openai" onChange={set("catalog_id")} />
        </Field>
        <Field label="Model id">
          <Input className="mono" value={form.model_id} placeholder="gpt-5.4-mini" onChange={set("model_id")} />
        </Field>
        <Field label="Input">
          <Input inputMode="decimal" className="mono" value={form.input} placeholder="0.25" onChange={set("input")} />
        </Field>
        <Field label="Output">
          <Input inputMode="decimal" className="mono" value={form.output} placeholder="2" onChange={set("output")} />
        </Field>
        <Field label="Cache read" hint="Blank = the input price" className="col-span-2">
          <Input inputMode="decimal" className="mono" value={form.cache_read} onChange={set("cache_read")} />
        </Field>
      </div>
    </Dialog>
  );
}
