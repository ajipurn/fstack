import type { ReactNode } from "react";
import { Label, ProgressBar } from "react-aria-components";
import { cn } from "./cn";
import { Morph } from "./Morph";
import type { Tone } from "./surfaces";

/**
 * A progress bar with its label and value ("42%", or `valueLabel` such as "21 of 50") above
 * the track. `value` runs from 0 to `max`; null is work that can't say how far it is (a stripe
 * slides along the track). The fill glides to each new value. Without `label`, give it an
 * `aria-label`.
 */
export function Progress({
  value,
  max = 100,
  label,
  valueLabel,
  showValue = true,
  tone = "accent",
  className,
  "aria-label": ariaLabel,
}: {
  value: number | null;
  max?: number;
  label?: ReactNode;
  valueLabel?: string;
  showValue?: boolean;
  tone?: Tone;
  className?: string;
  "aria-label"?: string;
}) {
  return (
    <ProgressBar
      value={value ?? 0}
      maxValue={max}
      isIndeterminate={value === null}
      valueLabel={valueLabel}
      aria-label={ariaLabel}
      className={cn("progress", className)}
      data-tone={tone}
    >
      {({ percentage, valueText, isIndeterminate }) => (
        <>
          {(label || (showValue && !isIndeterminate)) && (
            <div className="progress-head">
              {label && <Label className="progress-label">{label}</Label>}
              {showValue && !isIndeterminate && valueText && <Morph className="progress-value">{valueText}</Morph>}
            </div>
          )}
          <div className="progress-track">
            {isIndeterminate ? (
              <div className="progress-stripe" />
            ) : (
              <div className="progress-fill" style={{ transform: `scaleX(${(percentage ?? 0) / 100})` }} />
            )}
          </div>
        </>
      )}
    </ProgressBar>
  );
}
