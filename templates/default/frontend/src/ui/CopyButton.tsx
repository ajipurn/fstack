import { Check, Copy } from "./icons";
import { useEffect, useRef, useState } from "react";
import { copyText } from "../lib/clipboard";
import { notify } from "../lib/notify";
import { Button, IconButton, type ButtonSize } from "@/components/pui/button/button";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { cn } from "./cn";

/** Copy to clipboard; the icon turns into a check for a moment (the tooltip closes on the
 *  click, so the button shows it). Without `label` it is an icon button with a tooltip.
 *  `text` may be a function, read at click time. */
export function CopyButton({
  text,
  label,
  tooltip = "Copy",
  size = "xs",
  className,
}: {
  text: string | (() => string);
  label?: string;
  tooltip?: string;
  size?: ButtonSize;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    if (!(await copyText(typeof text === "function" ? text() : text))) {
      notify.error("Couldn’t copy to the clipboard.");
      return;
    }
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }

  const shared = {
    variant: "ghost",
    size,
    className: cn("copy-btn", className),
    "data-copied": copied ? "" : undefined,
    onClick: () => void copy(),
  } as const;
  const content = (
    <>
      <span className="copy-swap" aria-hidden>
        <Copy />
        <Check />
      </span>
      {label && (
        <span className="copy-swap" aria-hidden>
          <span>{label}</span>
          <span>Copied</span>
        </span>
      )}
      {label && <span className="sr-only">{label}</span>}
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied" : ""}
      </span>
    </>
  );
  if (label) return <Button {...shared}>{content}</Button>;
  return (
    <Tooltip content={tooltip}>
      <IconButton {...shared} aria-label={tooltip}>
        {content}
      </IconButton>
    </Tooltip>
  );
}
