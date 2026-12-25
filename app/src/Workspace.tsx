import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ICON } from "./ui";

/**
 * Arranges the panels. Each layout only decides where the same panels go,
 * so adding the XnView-style layout later is a new case here, not a rewrite
 * (Design.md §2.3).
 */
export type LayoutId = "lightroom";

interface Props {
  layout: LayoutId;
  showLeft: boolean;
  showRight: boolean;
  /** Edge handles that collapse/expand the side panels (hidden in focus mode). */
  handles: boolean;
  /** 右侧没有面板时设为 false / False where there is no right panel. */
  rightHandle?: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  left: ReactNode;
  center: ReactNode;
  right: ReactNode;
  /** Floats over the center panel (dev HUD). */
  overlay?: ReactNode;
}

function EdgeHandle({ side, open, label, onClick }: { side: "left" | "right"; open: boolean; label: string; onClick: () => void }) {
  // 平时就看得见，不必先把鼠标移过来 / Visible without hovering first.
  // The arrow points the way the panel moves when clicked.
  const Icon = (side === "left") === open ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={label}
      title={label}
      onClick={onClick}
      className={clsx(
        "absolute top-1/2 z-20 flex h-20 w-3.5 -translate-y-1/2 items-center justify-center bg-text-primary/20 text-text-primary opacity-60 transition hover:bg-accent hover:text-button-text hover:opacity-100",
        side === "left" ? "left-0 rounded-r-md" : "right-0 rounded-l-md",
      )}
    >
      <Icon size={ICON.xs} />
    </button>
  );
}

export function Workspace({ showLeft, showRight, handles, rightHandle = true, onToggleLeft, onToggleRight, left, center, right, overlay }: Props) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-0 flex-1 gap-1.5">
      {showLeft && <aside className="w-64 shrink-0 overflow-hidden rounded-lg bg-bg-secondary">{left}</aside>}
      <main className="relative min-w-0 flex-1 overflow-hidden rounded-lg bg-bg-secondary">
        {center}
        {overlay}
        {handles && <EdgeHandle side="left" open={showLeft} label={t("keys.toggleLeftPanel")} onClick={onToggleLeft} />}
        {handles && rightHandle && <EdgeHandle side="right" open={showRight} label={t("keys.toggleRightPanel")} onClick={onToggleRight} />}
      </main>
      {showRight && <aside className="w-[18.75rem] shrink-0 overflow-hidden rounded-lg bg-bg-secondary">{right}</aside>}
    </div>
  );
}
