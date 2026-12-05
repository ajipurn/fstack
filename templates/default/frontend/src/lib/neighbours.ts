export type Neighbours = {
  prev: string | null;
  next: string | null;
  /** 1-based place in the list; null when the id isn't in it. */
  position: number | null;
  total: number;
};

/**
 * Where `id` sits in a list shown in `order`, and the ids either side: a detail view's
 * previous/next buttons (J/K) that walk the list as it was sorted and filtered.
 *
 * An id that has left the list (filtered out, deleted) keeps its place when `was` (its last
 * 0-based index) is given: the arrows go to the rows now either side of that spot.
 */
export function neighbours(order: readonly string[], id: string, was?: number | null): Neighbours {
  const total = order.length;
  const index = order.indexOf(id);
  if (index >= 0) {
    return {
      prev: index > 0 ? order[index - 1] : null,
      next: index < total - 1 ? order[index + 1] : null,
      position: index + 1,
      total,
    };
  }
  if (was === null || was === undefined || !Number.isFinite(was)) return { prev: null, next: null, position: null, total };
  const spot = Math.min(Math.max(0, Math.trunc(was)), total);
  return {
    prev: spot > 0 ? order[spot - 1] : null,
    next: spot < total ? order[spot] : null,
    position: null,
    total,
  };
}
