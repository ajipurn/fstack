import type { ReactNode } from "react";
import { Morph } from "./Morph";
import { Skeleton } from "./surfaces";

/** KPI tile: a muted label over its morphing value, on one flat card. */
export function Stat({
  label,
  value,
  hint,
  loading,
}: {
  label: ReactNode;
  value: string;
  hint?: ReactNode;
  loading?: boolean;
}) {
  return (
    <div className="card flex flex-col gap-2 px-4 py-3">
      <div className="truncate text-xs font-medium text-muted">{label}</div>
      {loading ? <Skeleton className="h-6 w-24" /> : <Morph className="stat-value">{value}</Morph>}
      {hint && <div className="truncate text-xs text-muted">{hint}</div>}
    </div>
  );
}
