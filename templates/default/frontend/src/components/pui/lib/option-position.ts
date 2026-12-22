import { autoUpdate, flip, offset, shift, size, useFloating } from "@floating-ui/react-dom";

const middleware = [
  offset(5), flip({ padding: 8 }), shift({ padding: 8 }),
  size({ padding: 8, apply({ elements, rects, availableHeight, availableWidth }) {
    elements.floating.style.width = Math.min(rects.reference.width, availableWidth) + "px";
    elements.floating.style.setProperty("--_max-height", Math.max(0, availableHeight) + "px");
  } }),
];

/** Leave transform to Motion when the list itself animates into place. */
export function useOptionPosition(open: boolean, transform = true) {
  return useFloating<HTMLElement>({
    open, strategy: "fixed", placement: "bottom-start", middleware, whileElementsMounted: autoUpdate, transform,
  });
}
