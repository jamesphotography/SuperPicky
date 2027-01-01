import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

interface Props {
  x: number;
  y: number;
  onClose: () => void;
  children: ReactNode;
}

/** Floating menu positioned at (x, y); flips inside the viewport and closes on Esc or outside click. */
export function ContextMenu({ x, y, onClose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const left = x + rect.width + pad > window.innerWidth ? Math.max(pad, x - rect.width) : x;
    const top = y + rect.height + pad > window.innerHeight ? Math.max(pad, y - rect.height) : y;
    setPos({ left, top });
  }, [x, y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={ref}
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-50 min-w-[11.25rem] rounded-lg border border-border-color bg-bg-secondary p-1 text-sm text-text-primary shadow-xl"
    >
      {children}
    </div>
  );
}
