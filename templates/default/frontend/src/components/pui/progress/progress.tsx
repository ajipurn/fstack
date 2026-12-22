import type { ComponentPropsWithRef } from "react";
import { IconCheck } from "@tabler/icons-react";
import "../lib/pui-foundation.css";
import s from "./progress.module.css";

export interface ProgressProps extends Omit<ComponentPropsWithRef<"div">, "children"> {
  value?: number | null;
  max?: number;
  label?: string;
  showValue?: boolean;
  valueLabel?: string;
}

export function Progress({ value = 0, max = 100, label, showValue, valueLabel, className, ...props }: ProgressProps) {
  const total = Number.isFinite(max) && max > 0 ? max : 100;
  const now = value === null ? undefined : Math.min(total, Math.max(0, value || 0));
  const percent = (now ?? 0) / total * 100;
  const text = now === undefined ? undefined : valueLabel ?? Math.round(percent) + "%";
  return (
    <div {...props} role="progressbar" data-slot="progress" aria-valuemin={0} aria-valuemax={total}
      data-complete={now === total || undefined} data-indeterminate={now === undefined || undefined}
      aria-label={label ?? props["aria-label"] ?? "Progress"} aria-valuenow={now} aria-valuetext={text}
      className={[s.progress, className].filter(Boolean).join(" ")}>
      {(label || (showValue && text)) && (
        <div className={s.row}>
          <span>{label}</span>
          {showValue && text && <span className={s.value}>{now === total && <IconCheck size="1em" aria-hidden />}{text}</span>}
        </div>
      )}
      <div className={s.track} data-slot="track">
        <div className={s.fill} data-slot="indicator" style={now === undefined ? undefined : { translate: percent - 100 + "%" }} />
      </div>
    </div>
  );
}
export default Progress;
