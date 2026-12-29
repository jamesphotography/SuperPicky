import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";

interface Props {
  /** Renders the trigger; call `toggle` from its onClick. */
  trigger: (open: boolean, toggle: () => void) => ReactNode;
  /** Content, or a function of `close` for content that should close the panel. */
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: "left" | "right";
  /** Compact menu style (smaller width and padding) instead of a full form panel. */
  compact?: boolean;
  className?: string;
  /** Incrementing this number programmatically opens the popover. */
  openSignal?: number;
}

/** Minimal click-to-open panel that closes on outside click or Escape. */
export function Popover({ trigger, children, align = "right", compact = false, className, openSignal = 0 }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (openSignal > 0) setOpen(true);
  }, [openSignal]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      {trigger(open, () => setOpen((o) => !o))}
      {open && (
        <div
          data-popover-open=""
          className={clsx(
            "absolute top-full z-50 mt-1.5 rounded-lg border border-border-color bg-bg-secondary shadow-2xl",
            compact ? "min-w-36 p-1" : "min-w-56 p-3",
            align === "right" ? "right-0" : "left-0",
            className,
          )}
        >
          {typeof children === "function" ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  );
}
