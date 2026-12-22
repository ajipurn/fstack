import { createTypeahead } from "@ui-sdk/core";
import { useEffect, useMemo } from "react";

/** An independent prefix buffer for each menu. A newly opened menu starts fresh. */
export function useTypeahead(open: boolean, delay = 500) {
  const search = useMemo(() => createTypeahead(delay), [delay]);
  useEffect(() => {
    if (!open) search.reset();
  }, [open, search]);
  useEffect(() => search.reset, [search]);
  return search;
}
