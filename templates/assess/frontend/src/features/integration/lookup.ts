/** Configure → Rating lookup: the combinations of a key action count, and the lookup as edited. */
import type { Lookup, LookupRow } from "./types";

export type Combination = { red: number; yellow: number; green: number };
export type LookupInput = Pick<LookupRow, "key_action_count" | "red" | "yellow" | "green" | "rating">;

/** Every (red, yellow, green) of `count` key actions, most red first (as rules.combinations). */
export function combinations(count: number): Combination[] {
  const out: Combination[] = [];
  for (let red = count; red >= 0; red -= 1) {
    for (let yellow = count - red; yellow >= 0; yellow -= 1) out.push({ red, yellow, green: count - red - yellow });
  }
  return out;
}

export const comboKey = (count: number, { red, yellow, green }: Combination) => `${count}:${red}:${yellow}:${green}`;

/** The counts with a tab: the library's, and any the rows hold. */
export function lookupCounts(lookup: Pick<Lookup, "counts" | "rows"> | undefined): number[] {
  if (!lookup) return [];
  return [...new Set([...lookup.counts, ...lookup.rows.map((row) => row.key_action_count)])].sort((a, b) => a - b);
}

/** The rows as combination key → rating. */
export function toMap(rows: Pick<LookupRow, "key_action_count" | "red" | "yellow" | "green" | "rating">[]): Map<string, number> {
  return new Map(rows.map((row) => [comboKey(row.key_action_count, row), row.rating]));
}

/** The map as the API's rows, by count then most red first. */
export function toRows(map: Map<string, number>): LookupInput[] {
  return [...map.entries()]
    .map(([key, rating]) => {
      const [key_action_count, red, yellow, green] = key.split(":").map(Number);
      return { key_action_count, red, yellow, green, rating };
    })
    .sort((a, b) => a.key_action_count - b.key_action_count || b.red - a.red || b.yellow - a.yellow);
}

/** How many of `count`'s combinations have no rating. */
export function missing(map: Map<string, number>, count: number): number {
  return combinations(count).filter((combo) => !map.has(comboKey(count, combo))).length;
}

export function sameMap(a: Map<string, number>, b: Map<string, number>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}
