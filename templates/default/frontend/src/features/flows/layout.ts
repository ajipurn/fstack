/** Where a flow's graph is drawn: Start at the left, each node right of all that lead to it, and
 * a loop's edge back under everything. Pixels at the 100% scale; FlowDiagram draws them. */
import type { FlowGraph } from "./types";

export const START = "__start__";
export const END = "__end__";

const NODE = { width: 160, height: 44 };
const PILL = { width: 52, height: 28 };
/** The room an edge that passes a column takes in it. */
const PASSING = { width: 0, height: 12 };
const GAP = { x: 44, y: 18 };
/** A labelled edge's gap, wide enough for LABEL and the curve either side. */
const LABELLED_GAP = 124;
export const LABEL = { width: 84, height: 18 };
const LOOP = { reach: 14, corner: 8, lane: 24 };
/** Around the drawing, for focus rings and the curves of loops. */
const EDGE_ROOM = 4;

export type PlacedNode = { name: string; x: number; y: number; width: number; height: number };
export type PlacedEdge = {
  source: string;
  target: string;
  path: string;
  /** Only its source's condition takes it. */
  conditional: boolean;
  /** What that condition returns, at the label's centre; null when it is just the target's name. */
  label: { text: string; x: number; y: number } | null;
};
export type Layout = { width: number; height: number; nodes: PlacedNode[]; edges: PlacedEdge[] };

/** The edges of one source to one target, as one line. `whens`: what its condition returns to take it. */
export type Link = { source: string; target: string; whens: string[] };

export function linksOf(graph: FlowGraph): Link[] {
  const links = new Map<string, Link>();
  for (const { source, target, when } of graph.edges) {
    const key = JSON.stringify([source, target]);
    const link = links.get(key) ?? { source, target, whens: [] };
    if (when !== null) link.whens.push(when);
    links.set(key, link);
  }
  return [...links.values()];
}

/** What to write on a link: its condition's answers, unless they only repeat the target's name. */
export const labelOf = (link: Link) => link.whens.filter((when) => when !== link.target).join(" / ");

/** Every name after the names that lead to it, and the links that loop back to an earlier one. */
function sorted(names: string[], links: Link[]) {
  const order: string[] = [];
  const loops = new Set<Link>();
  const seen = new Set<string>();
  const open = new Set<string>();
  const visit = (name: string) => {
    seen.add(name);
    open.add(name);
    for (const link of links.filter((l) => l.source === name)) {
      if (open.has(link.target)) loops.add(link);
      else if (!seen.has(link.target)) visit(link.target);
    }
    open.delete(name);
    order.unshift(name);
  };
  for (const name of names) if (!seen.has(name)) visit(name);
  return { order, loops };
}

/** A place in a column: a node's, or an edge's that passes the column on its way. */
type Slot = {
  width: number;
  height: number;
  column: number;
  x: number;
  middle: number;
  before: Slot[];
  after: Slot[];
  /** A loop leaves it: it goes last in its column, next to the lanes loops run in. */
  loops: boolean;
};

const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The heights nearest to `wanted`, top to bottom, that leave `room(i)` between the i-th and the one
 *  before it: those that would come closer move as a block, to the middle of what they wanted. */
function apart(wanted: number[], room: (i: number) => number): number[] {
  const blocks: { offsets: number[]; at: number; total: number }[] = [];
  wanted.forEach((want, i) => {
    let block = { offsets: [0], at: want, total: want };
    for (let above = blocks.at(-1); above; above = blocks.at(-1)) {
      const down = above.offsets.at(-1)! + room(i - block.offsets.length + 1);
      if (above.at + down <= block.at) break;
      blocks.pop();
      const offsets = [...above.offsets, ...block.offsets.map((offset) => offset + down)];
      const total = above.total + block.total - down * block.offsets.length;
      block = { offsets, at: total / offsets.length, total };
    }
    blocks.push(block);
  });
  return blocks.flatMap(({ offsets, at }) => offsets.map((offset) => at + offset));
}

/** Puts a column's slots as level with what they connect to as keeping them apart allows. */
function level(slots: Slot[], side: "before" | "after") {
  const wanted = new Map(slots.map((slot) => [slot, slot[side].length ? mean(slot[side].map((s) => s.middle)) : slot.middle]));
  slots.sort((a, b) => Number(a.loops) - Number(b.loops) || wanted.get(a)! - wanted.get(b)!);
  const middles = apart(
    slots.map((slot) => wanted.get(slot)!),
    (i) => (slots[i - 1].height + slots[i].height) / 2 + GAP.y,
  );
  slots.forEach((slot, i) => (slot.middle = middles[i]));
}

export function layoutOf(graph: FlowGraph): Layout {
  const links = linksOf(graph);
  const { order, loops } = sorted([START, ...graph.nodes, END], links);
  const onward = links.filter((link) => !loops.has(link));

  // Only Start is in the first column, so a loop to any other node has room at its left.
  const column = new Map(order.map((name) => [name, name === START ? 0 : 1]));
  for (const name of order) {
    for (const link of onward) if (link.source === name) column.set(link.target, Math.max(column.get(link.target)!, column.get(name)! + 1));
  }
  const last = Math.max(...column.values());
  column.set(END, last);

  const columns: Slot[][] = Array.from({ length: last + 1 }, () => []);
  const slotIn = (at: number, size: { width: number; height: number }): Slot => {
    const slot = { ...size, column: at, x: 0, middle: columns[at].length * (NODE.height + GAP.y), before: [], after: [], loops: false };
    columns[at].push(slot);
    return slot;
  };
  const named = new Map([START, ...graph.nodes, END].map((name) => [name, slotIn(column.get(name)!, name === START || name === END ? PILL : NODE)]));
  const ways = new Map(
    onward.map((link) => {
      const [from, to] = [named.get(link.source)!, named.get(link.target)!];
      const passing = Array.from({ length: Math.max(0, to.column - from.column - 1) }, (_, i) => slotIn(from.column + 1 + i, PASSING));
      const way = [from, ...passing, to];
      way.slice(1).forEach((slot, i) => {
        way[i].after.push(slot);
        slot.before.push(way[i]);
      });
      return [link, way];
    }),
  );

  for (const link of loops) named.get(link.source)!.loops = true;

  // There and back settles the order. Ending on "before" keeps a fan-out close to its source.
  for (let pass = 0; pass < 4; pass++) {
    for (const slots of columns) level(slots, "before");
    for (const slots of columns.toReversed()) level(slots, "after");
  }
  for (const slots of columns) level(slots, "before");

  let x = EDGE_ROOM;
  const right: number[] = [];
  columns.forEach((slots, at) => {
    for (const slot of slots) slot.x = x;
    right[at] = x + Math.max(0, ...slots.map((slot) => slot.width));
    const labelled = onward.some((link) => named.get(link.source)!.column === at && labelOf(link));
    x = right[at] + (labelled ? LABELLED_GAP : GAP.x);
  });
  const slots = columns.flat();
  const top = Math.min(...slots.map((slot) => slot.middle - slot.height / 2)) - EDGE_ROOM;
  for (const slot of slots) slot.middle -= top;
  const bottom = Math.max(...slots.map((slot) => slot.middle + slot.height / 2));

  const labels = labelsOf(
    onward.filter((link) => labelOf(link)).map((link) => [link, ways.get(link)!]),
    right,
  );
  const edges = links.map((link): PlacedEdge => {
    const text = labelOf(link);
    const way = ways.get(link);
    const lane = bottom + LOOP.lane * ([...loops].indexOf(link) + 1);
    const [path, middle] = way ? [onwardPath(way, right), labels.get(link)] : loopPath(named.get(link.source)!, named.get(link.target)!, lane);
    return {
      source: link.source,
      target: link.target,
      path,
      conditional: link.whens.length > 0,
      label: text && middle ? { text, ...middle } : null,
    };
  });
  return {
    width: right[last] + EDGE_ROOM + (loops.size ? LOOP.reach : 0),
    height: bottom + EDGE_ROOM + (loops.size ? LOOP.lane * loops.size + LABEL.height / 2 : 0),
    nodes: [...named].map(([name, slot]) => ({ name, x: slot.x, y: slot.middle - slot.height / 2, width: slot.width, height: slot.height })),
    edges,
  };
}

type Point = { x: number; y: number };

/** Where each link's label goes: on its curve's first stretch, halfway along unless another label is
 *  there, and then nearer to one end. */
function labelsOf(ways: [Link, Slot[]][], right: number[]): Map<Link, Point> {
  const places = new Map<Link, Point>();
  for (const at of right.keys()) {
    const here = ways
      .filter(([, [from]]) => from.column === at)
      .map(([link, [from, to]]) => ({ link, from, to, middle: (from.middle + to.middle) / 2 }))
      .sort((a, b) => a.middle - b.middle || a.from.middle - b.from.middle);
    const middles = apart(
      here.map((label) => label.middle),
      () => LABEL.height,
    );
    here.forEach(({ link, from, to }, i) => {
      const [y, fall] = [middles[i], to.middle - from.middle];
      const down = fall ? Math.min(1, Math.max(0, (y - from.middle) / fall)) : 0.5;
      // The curve's own y is 3t² - 2t³ of its fall: the t it is `down` of it at, then its x there.
      const t = 0.5 - Math.sin(Math.asin(1 - 2 * down) / 3);
      const across = (1.5 * t * (1 - t) + t ** 3 - 0.5) * LABELLED_GAP;
      const slack = (LABELLED_GAP - LABEL.width) / 2;
      places.set(link, { x: (right[at] + to.x) / 2 + Math.min(slack, Math.max(-slack, across)), y });
    });
  }
  return places;
}

/** A curve from each slot of the way to the next, straight through the columns it passes. */
function onwardPath(way: Slot[], right: number[]): string {
  const [from] = way;
  let path = `M${from.x + from.width} ${from.middle}`;
  way.slice(1).forEach((slot, i) => {
    const start = i === 0 ? from.x + from.width : right[way[i].column];
    const half = (start + slot.x) / 2;
    path += ` C${half} ${way[i].middle} ${half} ${slot.middle} ${slot.x} ${slot.middle}`;
    if (i < way.length - 2) path += ` H${right[slot.column]}`;
  });
  return path;
}

/** Out at the right of `from`, back along `lane` under the drawing, and in at the left of `to`; its
 *  label goes in the middle of the lane. */
function loopPath(from: Slot, to: Slot, lane: number): [path: string, label: Point] {
  const { reach, corner: c } = LOOP;
  const [out, back] = [from.x + from.width + reach, to.x - reach];
  const path = [
    `M${from.x + from.width} ${from.middle} H${out - c} Q${out} ${from.middle} ${out} ${from.middle + c}`,
    `V${lane - c} Q${out} ${lane} ${out - c} ${lane} H${back + c} Q${back} ${lane} ${back} ${lane - c}`,
    `V${to.middle + c} Q${back} ${to.middle} ${back + c} ${to.middle} H${to.x}`,
  ].join(" ");
  return [path, { x: (out + back) / 2, y: lane }];
}
