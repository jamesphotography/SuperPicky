import { useTranslation } from "react-i18next";
import { useDeleteProgress } from "./deleteProgress";

/** Shown while many photos are being deleted: how far it is and the file it is at. */
export function DeleteProgressBar() {
  const { t } = useTranslation();
  const p = useDeleteProgress();
  if (!p) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-3 rounded-md bg-bg-secondary px-3 py-1.5 text-xs text-text-primary"
    >
      <span className="shrink-0 tabular-nums">
        {p.finishing ? t("fileops.deleteFinishing") : t("fileops.deleting", { done: p.done, total: p.total })}
      </span>
      <div className="h-1.5 min-w-24 flex-1 overflow-hidden rounded-full bg-bg-tertiary">
        <div
          className="h-full bg-select transition-[width] duration-100"
          style={{ width: `${p.total > 0 ? Math.min(100, (p.done / p.total) * 100) : 0}%` }}
        />
      </div>
      {!p.finishing && (
        <span className="w-56 shrink-0 truncate text-right font-mono text-text-secondary" title={p.currentFile}>
          {p.currentFile}
        </span>
      )}
    </div>
  );
}
