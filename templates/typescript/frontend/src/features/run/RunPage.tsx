import { ArrowRotateLeft, Copy, Play, Square } from "@gravity-ui/icons";
import { useState, type FormEvent } from "react";
import { errorMessage } from "../../lib/api";
import { ms, tokens, usd } from "../../lib/format";
import { usePrompts, useProviders, useRun } from "../../lib/hooks";
import { notify } from "../../lib/notify";
import { play } from "../../lib/sound";
import { Button, Chip, Empty, Field, Morph, PageHeader, Panel, Skeleton, Textarea } from "../../ui";

export function RunPage() {
  const prompts = usePrompts();
  const providers = useProviders();
  const prompt = prompts.data?.[0];
  const provider = providers.data?.[0];
  const model = provider?.models[0];
  const [input, setInput] = useState("");
  const run = useRun();

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!prompt || !provider?.enabled || !model || !input.trim() || run.isPending) return;
    run.mutate({ prompt_key: prompt.key, provider_id: provider.id, model, variables: { text: input } }, {
      onSuccess: () => play("success"),
      onError: (error) => {
        if (!(error instanceof DOMException)) play("error");
      },
    });
  }

  if (prompts.isPending || providers.isPending) return <Skeleton className="h-96" />;
  if (prompts.isError || providers.isError) {
    return <Empty title="Could not load run settings">{errorMessage(prompts.error ?? providers.error)}</Empty>;
  }
  if (!prompt || !provider?.enabled || !model) {
    return (
      <Empty title="Configure a model">
        Set <code>APP_LLM_MODEL</code> and <code>APP_LLM_API_KEY</code> in <code>backend/.env</code>, then restart the API.
      </Empty>
    );
  }

  return (
    <>
      <PageHeader title="Run" description="Summarize text with the model configured for this workspace." />
      <div className="grid items-start gap-3 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <Panel title="Settings" bodyClassName="space-y-4 p-4">
          <Field label="Prompt"><div className="text-sm">{prompt.name} · v{prompt.version}</div></Field>
          <Field label="Provider"><div className="text-sm">{provider.name}</div></Field>
          <Field label="Model"><div className="mono break-all text-sm">{model}</div></Field>
        </Panel>

        <div className="space-y-3">
          <Panel title="Input" bodyClassName="p-4">
            <form onSubmit={submit} className="space-y-4">
              <Field label="Text" htmlFor="run-input">
                <Textarea id="run-input" rows={6} required maxLength={32_000} value={input}
                  onChange={(event) => setInput(event.target.value)} />
              </Field>
              <div className="flex items-center gap-2">
                {run.isPending ? (
                  <Button type="button" variant="danger-soft" className="flex-1" onClick={run.stop}>
                    <Square /> Stop
                  </Button>
                ) : (
                  <Button type="submit" variant="primary" className="flex-1" disabled={!input.trim()}>
                    <Play /> Run
                  </Button>
                )}
                {run.isError && !run.stopped && (
                  <Button type="button" onClick={run.retry}><ArrowRotateLeft /> Retry</Button>
                )}
              </div>
            </form>
          </Panel>
          <Output run={run} />
        </div>
      </div>
    </>
  );
}

function Output({ run }: { run: ReturnType<typeof useRun> }) {
  const result = run.data;
  const text = result?.text ?? "";
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          Output
          {result && (
            <>
              <Chip>v{result.prompt_version}</Chip>
              <span className="mono truncate text-[11px] text-muted">{result.model}</span>
            </>
          )}
        </span>
      }
      actions={
        result && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(text);
              notify.success("Copied");
            }}
          >
            <Copy /> Copy
          </Button>
        )
      }
      footer={
        <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-1 tabular-nums">
          <span>
            Latency <Morph className="text-ink">{result ? ms(result.latency_ms) : "—"}</Morph>
          </span>
          <span>
            Tokens <Morph className="text-ink">{result ? tokens(result.usage.total_tokens) : "—"}</Morph>
          </span>
          <span>
            Cost <Morph className="text-ink">{result ? (result.cost_usd === null ? "unpriced" : usd(result.cost_usd, { precise: true })) : "—"}</Morph>
          </span>
        </div>
      }
    >
      <div className="min-h-[14rem] p-4">
        {run.isPending ? (
          <div className="space-y-2.5">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-4 w-2/3" />
            <p className="pt-2 text-xs text-muted">Waiting for the model…</p>
          </div>
        ) : run.stopped ? (
          <div className="code fade-up">
            Stopped waiting. A request already sent to the provider can still appear in Usage.
          </div>
        ) : run.isError ? (
          <div className="code !bg-danger-soft !text-danger-ink fade-up">{errorMessage(run.error)}</div>
        ) : result ? (
          <pre key={result.call_ids[0]} className="code fade-up !bg-transparent !p-0 !shadow-none text-[13px] text-ink">
            {text}
          </pre>
        ) : (
          <div className="grid h-[12rem] place-items-center text-center text-sm text-muted">Fill the input and run the prompt.</div>
        )}
      </div>
    </Panel>
  );
}
