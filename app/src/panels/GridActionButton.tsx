import type { ReactNode } from "react";
import clsx from "clsx";
import { useSettings } from "../settings";

export interface GridActionButtonProps {
  icon: ReactNode;
  label: string;
  title: string;
  active?: boolean;
  activeCls?: string;
  badge?: string;
  onClick: () => void;
}

/** 网格上方工具条的按钮，可按设置显示文字 / Button of the bar above the grid; shows its label when labels are on. */
export function GridActionButton({ icon, label, title, active, activeCls, badge, onClick }: GridActionButtonProps) {
  const { showToolbarLabels } = useSettings();
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
      className={clsx(
        "flex shrink-0 items-center justify-center rounded-md transition-colors",
        showToolbarLabels ? "flex-col gap-0.5 px-1.5 py-0.5" : "h-7 min-w-7 gap-1 px-1.5",
        active
          ? (activeCls ?? "bg-card-active text-text-primary")
          : "text-text-secondary hover:bg-surface hover:text-text-primary",
      )}
    >
      <span className="flex items-center gap-1">
        {icon}
        {badge && <span className="tabular text-2xs font-medium leading-none">{badge}</span>}
      </span>
      {showToolbarLabels && <span className="text-2xs leading-none">{label}</span>}
    </button>
  );
}
