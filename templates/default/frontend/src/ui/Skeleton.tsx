import { MorphBlock, SkeletonMorph } from "@/components/pui/skeleton-morph/skeleton-morph";
import type { ReactNode } from "react";

/** A skeleton's corners: a control's, the way pui rounds its own (`--pui-radius-sm`). */
const CORNER = "var(--pui-radius-sm)";

type Block = {
  /** Text lines, each a bar as tall as the line; the last of several is shorter. */
  lines?: number;
  width?: number | string;
  height?: number | string;
  radius?: number | string | "circle";
};

/**
 * pui's skeleton (SkeletonMorph) for one piece that is still loading: `lines` of text, or a
 * block `width` × `height`. Given `children`, they take its place, morphing in, once `loading`
 * turns false; without them it only waits, for the caller to swap it out.
 */
export function Skeleton({
  loading = true,
  children,
  className,
  ...block
}: Block & { loading?: boolean; children?: ReactNode; className?: string }) {
  return (
    <SkeletonMorph loading={loading} className={className}>
      <MorphBlock radius={CORNER} {...block}>
        {children}
      </MorphBlock>
    </SkeletonMorph>
  );
}

/** A panel's shape while it loads: its head, then `rows` lines of varying length. */
function PanelBlocks({ rows }: { rows: number }) {
  return (
    <section className="panel">
      <header className="panel-head">
        <MorphBlock width="8rem" radius={CORNER} />
      </header>
      <div className="panel-body space-y-4 p-4">
        {Array.from({ length: rows }, (_, i) => (
          <MorphBlock key={i} width={`${[92, 74, 85, 60, 80, 68][i % 6]}%`} radius={CORNER} />
        ))}
      </div>
    </section>
  );
}

/** A panel still loading (a tab's or a section's body). */
export function PanelSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <SkeletonMorph loading>
      <PanelBlocks rows={rows} />
    </SkeletonMorph>
  );
}

/** A page still loading its first data: the shape of its header (title, description) and a
 *  panel, in place of the page. */
export function PageSkeleton() {
  return (
    <SkeletonMorph loading loadingLabel="Loading page">
      <div className="page-head">
        <div className="w-full max-w-xl space-y-3">
          <MorphBlock width="14rem" height={24} radius={CORNER} />
          <MorphBlock lines={2} radius={CORNER} />
        </div>
      </div>
      <PanelBlocks rows={6} />
    </SkeletonMorph>
  );
}

/** A detail view still loading (a drawer's rows): `rows` label and value pairs. */
export function DetailSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <SkeletonMorph loading>
      <div className="divide-y divide-line">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="grid grid-cols-[8rem_minmax(0,1fr)] items-center gap-4 py-2.5">
            <MorphBlock width="70%" radius={CORNER} />
            <MorphBlock width={`${[55, 40, 70, 35, 60, 45][i % 6]}%`} radius={CORNER} />
          </div>
        ))}
      </div>
    </SkeletonMorph>
  );
}

/** Bar heights for a chart's skeleton: a gentle rise and fall, the same on every render. */
const BARS = Array.from({ length: 30 }, (_, i) => Math.round(38 + 26 * Math.sin(i / 3.2) + 14 * Math.sin(i / 1.3)));

/** A chart still loading: bars along its baseline. With `head`, a metric card's tabs and value
 *  above them (Overview's Metric explorer). */
export function ChartSkeleton({ height = "16rem", head = false }: { height?: string; head?: boolean }) {
  return (
    <SkeletonMorph loading loadingLabel="Loading chart" className={head ? "card p-4" : undefined}>
      {head && (
        <div className="mb-5 space-y-4">
          <div className="flex gap-2">
            {[64, 72, 56, 64].map((w, i) => (
              <MorphBlock key={i} width={w} height={20} radius={CORNER} />
            ))}
          </div>
          <MorphBlock width="7rem" height={32} radius={CORNER} />
        </div>
      )}
      <div className="flex items-end gap-1.5" style={{ height }}>
        {BARS.map((h, i) => (
          <MorphBlock key={i} height={`calc(${height} * ${h / 100})`} radius={CORNER} className="flex-1" />
        ))}
      </div>
    </SkeletonMorph>
  );
}
