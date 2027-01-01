import { useTranslation } from "react-i18next";
import clsx from "clsx";
import type { Entry } from "./api";
import { originalsOf } from "./edited";

/** 「已修」标记，悬停显示原片；不是修后的版本时不显示 / "Edited" tag naming the original; nothing for other photos. */
export function EditedBadge({ entries, idx, className }: { entries: readonly Entry[]; idx: number; className?: string }) {
  const original = originalsOf(entries)[idx] ?? -1;
  return original < 0 ? null : <EditedTag original={entries[original].rel} className={className} />;
}

/** 同上，已知原片的路径时用 / The tag itself, when the original's path is known. */
export function EditedTag({ original, className }: { original: string; className?: string }) {
  const { t } = useTranslation();
  const name = original.slice(original.lastIndexOf("/") + 1);
  return (
    <span
      className={clsx(
        "shrink-0 whitespace-nowrap rounded px-1 py-px text-2xs font-semibold leading-tight",
        className ?? "bg-success/20 text-success",
      )}
      title={t("edited.title", { name })}
    >
      {t("edited.badge")}
    </span>
  );
}
