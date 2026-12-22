import { useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { useCollapse } from "./motion";

interface RevealProps extends HTMLAttributes<HTMLDivElement> {
  open: boolean;
  children: ReactNode;
}

/**
 * Mounts its children when it opens, springs their height open, and unmounts them once it has closed again.
 * Closing content keeps what it showed when it began to close, and stays readable until it is gone.
 */
export function Reveal({ open, children, ...rest }: RevealProps) {
  const [mounted, setMounted] = useState(open);
  const kept = useRef(children);
  if (open) kept.current = children;
  if (open && !mounted) setMounted(true);
  return mounted ? (
    <RevealBody open={open} onClosed={() => setMounted(false)} {...rest}>
      {kept.current}
    </RevealBody>
  ) : null;
}

function RevealBody({ open, onClosed, children, ...rest }: RevealProps & { onClosed: () => void }) {
  const ref = useCollapse<HTMLDivElement>(open, { appear: true, onClosed });
  return (
    <div ref={ref} {...rest}>
      {children}
    </div>
  );
}
