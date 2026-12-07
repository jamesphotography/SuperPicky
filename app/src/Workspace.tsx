import type { ReactNode } from "react";

/**
 * Arranges the panels. Each layout only decides where the same panels go,
 * so adding the XnView-style layout later is a new case here, not a rewrite
 * (Design.md §2.3).
 */
export type LayoutId = "lightroom";

interface Props {
  layout: LayoutId;
  /** Tab hides the side panels, as in Lightroom. */
  showSides: boolean;
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
  /** Floats over the center panel (dev HUD). */
  overlay?: ReactNode;
}

export function Workspace({ showSides, left, center, right, overlay }: Props) {
  return (
    <div className="flex min-h-0 flex-1 gap-1.5">
      {showSides && <aside className="w-64 shrink-0 overflow-hidden rounded-lg bg-bg-secondary">{left}</aside>}
      <main className="relative min-w-0 flex-1 overflow-hidden rounded-lg bg-bg-secondary">
        {center}
        {overlay}
      </main>
      {showSides && <aside className="w-[300px] shrink-0 overflow-hidden rounded-lg bg-bg-secondary">{right}</aside>}
    </div>
  );
}
