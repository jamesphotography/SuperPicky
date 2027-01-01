import clsx from "clsx";
import type { LucideIcon } from "lucide-react";
import { ICON } from "./Icon";

/** 右键菜单里的一项 / One entry of a context menu. */
export function MenuButton({
  icon: Icon,
  label,
  disabled,
  title,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={clsx(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
        disabled ? "cursor-not-allowed text-text-tertiary opacity-45" : "text-text-primary hover:bg-bg-tertiary",
      )}
    >
      <Icon size={ICON.sm} className="text-text-secondary" />
      <span>{label}</span>
    </button>
  );
}
