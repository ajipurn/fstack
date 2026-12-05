/**
 * A shift-click in a list of checkboxes (a mail list's range select): every row from `anchor`
 * (the row clicked last) to `target` goes the way `target` went (`on`). Without an anchor in
 * `order`, only `target` changes. `order` is the rows as shown and pickable (sorted and
 * filtered, disabled rows left out); ids outside it, such as rows ticked on another page, keep
 * their state. Returns a new set.
 */
export function rangeSelect(
  selected: ReadonlySet<string>,
  order: readonly string[],
  anchor: string | null,
  target: string,
  on: boolean,
): Set<string> {
  const from = anchor === null ? -1 : order.indexOf(anchor);
  const to = order.indexOf(target);
  const ids = from >= 0 && to >= 0 ? order.slice(Math.min(from, to), Math.max(from, to) + 1) : [target];
  return setIds(selected, ids, on);
}

/** `selected` with `ids` added (`on`) or removed. Returns a new set. */
export function setIds(selected: ReadonlySet<string>, ids: Iterable<string>, on: boolean): Set<string> {
  const next = new Set(selected);
  for (const id of ids) {
    if (on) next.add(id);
    else next.delete(id);
  }
  return next;
}
