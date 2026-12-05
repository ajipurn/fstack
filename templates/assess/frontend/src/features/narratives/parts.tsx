import { ArrowDownToLine, FileArrowUp, TriangleExclamation } from "@gravity-ui/icons";
import { useRef, useState, type ReactNode } from "react";
import { errorMessage } from "../../lib/api";
import { downloadFile } from "../../lib/download";
import { ago, dateTime } from "../../lib/format";
import { notify } from "../../lib/notify";
import { Button, Chip, cn, Focusable, Tooltip, type ButtonProps, type Tone } from "../../ui";
import { sampleUrl } from "./hooks";
import { MARK_LABEL, MARK_TONE, RUN_TONE } from "./status";
import type { Mark, Run } from "./types";

/** The API refuses a larger workbook (413): say so before sending it. */
export const MAX_UPLOAD = 5 * 1024 * 1024;

/** A button that picks a workbook: the file input stays hidden, the button takes the focus. */
export function FileButton({
  onFile,
  accept = ".xlsx",
  children,
  ...props
}: Omit<ButtonProps, "onPress"> & { onFile: (file: File) => void; accept?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = ""; // the same file again is a new pick
          if (!file) return;
          if (file.size > MAX_UPLOAD) notify.error(`${file.name} is over 5 MB: the API refuses it.`);
          else onFile(file);
        }}
      />
      <Button {...props} onPress={() => input.current?.click()}>
        {children ?? (
          <>
            <FileArrowUp /> Choose workbook
          </>
        )}
      </Button>
    </>
  );
}

/** Download one of the API's sample workbooks (the example framework, its roster or its ratings). */
export function SampleButton({ kind, size = "sm", children }: { kind: "library" | "roster" | "ratings"; size?: "sm" | "md"; children?: ReactNode }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size={size}
      variant="ghost"
      pending={busy}
      onPress={() => {
        setBusy(true);
        downloadFile(sampleUrl(kind), `${kind}.xlsx`)
          .catch((error) => notify.error(errorMessage(error)))
          .finally(() => setBusy(false));
      }}
    >
      <ArrowDownToLine /> {children ?? "Sample workbook"}
    </Button>
  );
}

/** An API refusal as a list: a 422 names each wrong row, joined with "; ". */
export function Problems({ error, title = "Nothing was imported" }: { error: unknown; title?: ReactNode }) {
  if (!error) return null;
  const message = errorMessage(error);
  const lines = message
    .replace(/\.$/, "")
    .split("; ")
    .filter(Boolean);
  return (
    <div role="alert" className="rounded-md bg-danger-soft px-3.5 py-3 text-sm text-danger-ink">
      <div className="mb-1 flex items-center gap-1.5 font-medium">
        <TriangleExclamation className="size-3.5 shrink-0" aria-hidden="true" /> {title}
      </div>
      {lines.length > 1 ? (
        <ul className="list-disc space-y-0.5 pl-5 text-xs">
          {lines.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className="text-xs">{message}</p>
      )}
    </div>
  );
}

/** A small label/value list (a report's figures). */
export function Facts({ items, className }: { items: [ReactNode, ReactNode][]; className?: string }) {
  return (
    <dl className={cn("grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm", className)}>
      {items.map(([label, value], index) => (
        <div key={index} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 text-ink-2">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A key action's mark as a coloured dot, named for screen readers. */
export function MarkDot({ mark }: { mark: Mark | null }) {
  const label = mark ? `${mark} ${MARK_LABEL[mark]}` : "Not marked";
  const tone = mark ? MARK_TONE[mark] : null;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        "mt-[5px] inline-block size-2 shrink-0 rounded-full",
        tone === "ok" ? "bg-ok" : tone === "warn" ? "bg-warn" : tone === "danger" ? "bg-danger" : "ring-1 ring-inset ring-line-3",
      )}
    />
  );
}

/** A run's job status as a chip. */
export function RunChip({ run }: { run: Pick<Run, "status" | "stopping"> }) {
  return <Chip tone={run.stopping ? "warn" : RUN_TONE[run.status]}>{run.stopping ? "stopping" : run.status}</Chip>;
}

/** A time as "3 hours ago", the exact time on hover and for screen readers. */
export function When({ at }: { at: string }) {
  const exact = dateTime(at);
  return (
    <time dateTime={at} title={exact}>
      {ago(at)}
      <span className="sr-only"> ({exact})</span>
    </time>
  );
}

/**
 * A chip whose hint shows on hover and on focus (keyboard users reach it too). `Focusable`
 * sets no `data-focus-visible`, so the ring is the browser's `:focus-visible` (a grid's arrow
 * keys move focus by script after a key press, which counts).
 */
export function HintChip({ tone, label, hint, outline }: { tone: Tone; label: string; hint: string; outline?: boolean }) {
  return (
    <Tooltip content={hint}>
      <Focusable>
        <span role="img" tabIndex={0} aria-label={`${label}. ${hint}`} className="inline-flex rounded-full outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <Chip tone={tone} outline={outline}>
            {label}
          </Chip>
        </span>
      </Focusable>
    </Tooltip>
  );
}
