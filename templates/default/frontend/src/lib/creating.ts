import { useSearchParams } from "react-router";

/** A list page's "New …" dialog, open while the URL has `?new`, so a link (the sidebar's +)
 *  can open it. */
export function useCreating(): [boolean, (open: boolean) => void] {
  const [params, setParams] = useSearchParams();
  const setOpen = (open: boolean) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (open) next.set("new", "");
        else next.delete("new");
        return next;
      },
      { replace: true },
    );
  return [params.has("new"), setOpen];
}
