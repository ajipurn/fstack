import { describe, expect, it } from "vitest";
import { END, LABEL, layoutOf, START, type Layout } from "./layout";
import type { FlowGraph } from "./types";

/** "a > b" is an edge always taken, "a > b ? yes" one a's condition takes on "yes". */
function graph(...edges: string[]): FlowGraph {
  const parsed = edges.map((text) => {
    const [ends, when = null] = text.split(" ? ");
    const [source, target] = ends.split(" > ");
    return { source, target, when };
  });
  const names = new Set(parsed.flatMap((edge) => [edge.source, edge.target]));
  return { nodes: [...names].filter((name) => name !== START && name !== END), edges: parsed };
}

const SHAPES: Record<string, FlowGraph> = {
  "a line": graph(`${START} > a`, "a > b", `b > ${END}`),
  "a fan-out and its join": graph(`${START} > a`, "a > b", "a > c", "a > d", "b > e", "c > e", "d > e", `e > ${END}`),
  "edges that pass a column": graph(`${START} > a`, "a > b", "a > c", "b > d", "d > e", "c > e", `e > ${END}`, `a > ${END} ? stop`),
  "loops, one inside the other": graph(`${START} > a`, "a > b", "b > a ? again", "b > c ? on", "c > a ? restart", `c > ${END} ? done`),
  "a node that leads to itself": graph(`${START} > a`, "a > a ? again", `a > ${END} ? done`),
  "a node nothing leads to": { ...graph(`${START} > a`, `a > ${END}`), nodes: ["a", "alone"] },
  "a loop nothing leads to": graph(`${START} > a`, `a > ${END}`, "b > c", "c > b ? again", `c > ${END} ? done`),
  "conditions that cross": graph(
    ...[`${START} > draft`, "draft > legal", "draft > style", "legal > publish ? ok", "legal > fix ? bad"],
    ...["style > publish ? fine", "style > fix ? wrong", `publish > ${END}`, `fix > ${END}`],
  ),
  "more answers than there is room for in a row": graph(
    ...[`${START} > a`, "b > c", "c > d", `d > ${END}`],
    ...["a > b ? 1", "a > c ? 2", "a > d ? 3", `a > ${END} ? 4`],
  ),
  "only Start and End": graph(`${START} > ${END}`),
};

type Box = { x: number; y: number; width: number; height: number };
const clear = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y + 0.01 || b.y + b.height <= a.y + 0.01;

const node = (layout: Layout, name: string) => layout.nodes.find((n) => n.name === name)!;
const middle = (layout: Layout, name: string) => node(layout, name).y + node(layout, name).height / 2;

describe.each(Object.entries(SHAPES))("%s", (_, shape) => {
  const layout = layoutOf(shape);

  it("places every node once, inside the drawing and apart from the others", () => {
    expect(layout.nodes.map((n) => n.name).sort()).toEqual([START, ...shape.nodes, END].sort());
    for (const a of layout.nodes) {
      expect(a.x >= 0 && a.y >= 0 && a.x + a.width <= layout.width && a.y + a.height <= layout.height).toBe(true);
      for (const b of layout.nodes) {
        expect(a === b || clear(a, b)).toBe(true);
      }
    }
  });

  it("keeps the labels apart, and off the nodes", () => {
    const labels = layout.edges.flatMap(({ label }) => (label ? [{ x: label.x - LABEL.width / 2, y: label.y - LABEL.height / 2, ...LABEL }] : []));
    labels.forEach((label, i) => {
      for (const other of [...labels.slice(i + 1), ...layout.nodes]) expect(clear(label, other)).toBe(true);
    });
  });

  it("draws every edge, from its source to its target", () => {
    expect(layout.edges).toHaveLength(shape.edges.length);
    for (const edge of layout.edges) {
      const [from, to] = [node(layout, edge.source), node(layout, edge.target)];
      expect(edge.path).not.toMatch(/NaN|undefined|Infinity|-/); // nor left of or above the drawing
      expect(edge.path.startsWith(`M${from.x + from.width} `)).toBe(true);
      expect(edge.path).toMatch(new RegExp(`[ H]${to.x}( [-\\d.]+)?$`));
    }
  });
});

it("puts each node right of the ones that lead to it, unless it loops back to them", () => {
  const layout = layoutOf(SHAPES["loops, one inside the other"]);
  const xs = [START, "a", "b", "c", END].map((name) => node(layout, name).x);
  expect(xs).toEqual([...xs].sort((a, b) => a - b));
});

it("keeps a line level, and a fan-out centred on its source and its join", () => {
  const line = layoutOf(SHAPES["a line"]);
  expect(new Set(line.nodes.map((n) => middle(line, n.name))).size).toBe(1);
  const fan = layoutOf(SHAPES["a fan-out and its join"]);
  expect(middle(fan, "c")).toBeCloseTo(middle(fan, "a"));
  expect(middle(fan, "e")).toBeCloseTo(middle(fan, "a"));
});

it("draws the edges of one pair as one, with every answer that takes it", () => {
  const layout = layoutOf(graph(`${START} > a`, "a > b ? yes", "a > b ? maybe", `a > ${END} ? no`, `b > ${END}`));
  const edge = layout.edges.filter((e) => e.source === "a" && e.target === "b");
  expect(edge).toHaveLength(1);
  expect(edge[0]).toMatchObject({ conditional: true, label: { text: "yes / maybe" } });
});

it("leaves out a label that only repeats the target's name", () => {
  const layout = layoutOf(graph(`${START} > a`, "a > b ? b", `a > ${END} ? ${END}`, `b > ${END}`));
  expect(layout.edges.filter((e) => e.conditional).map((e) => e.label)).toEqual([null, null]);
});
