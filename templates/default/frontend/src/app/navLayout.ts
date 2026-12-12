import { useSettings } from "../lib/hooks";
import { useMediaQuery } from "../lib/media";

/** The workspace's navigation as drawn: its Configure → Layout choice (a sidebar unless it
 *  picked the header), but below `md` a sidebar folds into the header. */
export function useNavLayout(): "side" | "top" {
  const position = useSettings().data?.nav_position ?? "side";
  const wide = useMediaQuery("(min-width: 48rem)");
  return position === "side" && wide ? "side" : "top";
}
