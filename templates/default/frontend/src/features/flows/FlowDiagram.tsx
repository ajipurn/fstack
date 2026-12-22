import { useId, useMemo, type CSSProperties } from "react";
import { cn, Dot, ScrollArea, type Tone } from "../../ui";
import { END, LABEL, labelOf, layoutOf, linksOf, START } from "./layout";
import type { FlowGraph } from "./types";

/** How a node of a run stands: "Done", "Running"… `faint` for one the run hasn't reached. */
export type NodeState = { label: string; tone: Tone; pulse?: boolean; faint?: boolean };

/** The outline of the nodes to look at first: the running and the failed. */
const RING: Partial<Record<Tone, string>> = {
  neutral: "shadow-[0_0_0_1px_var(--line-2)]",
  info: "shadow-[0_0_0_1px_var(--info)]",
  danger: "shadow-[0_0_0_1px_var(--danger)]",
};

const TITLE = new Map([
  [START, "Start"],
  [END, "End"],
]);
const titleOf = (name: string) => TITLE.get(name) ?? name;

/** The flow's nodes and the edges between them, left to right: a dashed edge is one a
 *  condition takes, with what it returns. Only shown, never edited: flows are code. With
 *  `stateOf`, each node says how it stands in a run; `onOpen(node)` answers what opening the
 *  node does, for the nodes that open. */
export function FlowDiagram({
  graph,
  label,
  stateOf,
  onOpen,
}: {
  graph: FlowGraph;
  label: string;
  stateOf?: (node: string) => NodeState;
  onOpen?: (node: string) => (() => void) | undefined;
}) {
  const id = useId();
  const layout = useMemo(() => layoutOf(graph), [graph]);
  const links = useMemo(() => linksOf(graph), [graph]);
  const place = (box: { x: number; y: number; width: number; height: number }): CSSProperties => ({
    left: `${(box.x / layout.width) * 100}%`,
    top: `${(box.y / layout.height) * 100}%`,
    width: `${(box.width / layout.width) * 100}%`,
    height: `${(box.height / layout.height) * 100}%`,
  });
  // What a screen reader hears in place of the lines.
  const leadsTo = (name: string) =>
    links
      .filter((link) => link.source === name)
      .map((link) => [titleOf(link.target), labelOf(link) && `on ${labelOf(link)}`].filter(Boolean).join(" "))
      .join(", ");
  return (
    <ScrollArea axis="horizontal">
      {/* The padding is inside, so the scrollbar runs under the nodes. */}
      <div className="w-max min-w-full p-4">
        <figure
          aria-label={label}
          className="relative mx-auto"
          style={{ width: `calc(${layout.width}px * var(--pui-scale))`, height: `calc(${layout.height}px * var(--pui-scale))` }}
        >
          <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="absolute inset-0 size-full" fill="none" aria-hidden="true">
            <marker id={id} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M1.5 1 7 4 1.5 7" className="stroke-line-3" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </marker>
            {layout.edges.map((edge) => (
              <path
                key={`${edge.source} ${edge.target}`}
                d={edge.path}
                className="stroke-line-3"
                strokeWidth="1.5"
                strokeDasharray={edge.conditional ? "4 4" : undefined}
                markerEnd={`url(#${id})`}
              />
            ))}
          </svg>
          {layout.edges.map(
            ({ source, target, label: at }) =>
              at && (
                <span
                  key={`${source} ${target}`}
                  aria-hidden="true"
                  title={at.text}
                  className="absolute grid place-items-center"
                  style={place({ x: at.x - LABEL.width / 2, y: at.y - LABEL.height / 2, ...LABEL })}
                >
                  <span className="mono max-w-full truncate bg-surface px-1 text-2xs text-muted">{at.text}</span>
                </span>
              ),
          )}
          <ol>
            {layout.nodes.map((node) => {
              const next = leadsTo(node.name);
              const then = next && <span className="sr-only">, then {next}</span>;
              if (TITLE.has(node.name)) {
                return (
                  <li key={node.name} className="absolute grid place-items-center rounded-full bg-surface-3 text-2xs font-medium text-muted" style={place(node)}>
                    <span>
                      {titleOf(node.name)}
                      {then}
                    </span>
                  </li>
                );
              }
              const state = stateOf?.(node.name);
              const open = onOpen?.(node.name);
              const Box = open ? "button" : "div";
              return (
                <li key={node.name} className="absolute" style={place(node)}>
                  <Box
                    {...(open && { type: "button", onClick: open })}
                    className={cn(
                      "flex size-full flex-col justify-center rounded-[var(--control-r)] bg-surface px-3 text-left",
                      RING[state?.tone ?? "neutral"] ?? RING.neutral,
                      open && "cursor-pointer transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                    )}
                  >
                    <span title={node.name} className={cn("mono block w-full truncate text-xs", state?.faint ? "text-muted" : "text-ink")}>
                      {node.name}
                    </span>
                    {state && (
                      <span className="flex items-center gap-1.5 text-2xs text-muted">
                        <Dot tone={state.tone} pulse={state.pulse} />
                        <span className="sr-only">, </span>
                        {state.label}
                      </span>
                    )}
                    {then}
                  </Box>
                </li>
              );
            })}
          </ol>
        </figure>
      </div>
    </ScrollArea>
  );
}
