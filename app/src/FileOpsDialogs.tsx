import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { FolderOpen, Maximize2, Minimize2, Star, Trash2, X } from "lucide-react";
import clsx from "clsx";
import type { ConflictPolicy, PartialTrashFailure } from "./api";
import { useFavorites } from "./favorites";
import { IS_MAC } from "./platform";
import { useRecent } from "./recent";
import { Button, ErrorBanner, IconButton, ICON } from "./ui";

export function MoveCopyDialog({
  mode,
  count,
  currentRoot,
  onConfirm,
  onClose,
}: {
  mode: "move" | "copy";
  count: number;
  currentRoot: string;
  onConfirm: (dest: string, policy: ConflictPolicy) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const favorites = useFavorites();
  const recent = useRecent();
  const [dest, setDest] = useState("");
  const [policy, setPolicy] = useState<ConflictPolicy>("rename");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const browse = async () => {
    const picked = await open({ directory: true, multiple: false, defaultPath: dest || currentRoot });
    if (typeof picked === "string") setDest(picked);
  };

  const quickList: { path: string; name: string; fav: boolean }[] = [];
  const seen = new Set<string>();
  for (const f of favorites) {
    if (!seen.has(f.path)) {
      seen.add(f.path);
      quickList.push({ path: f.path, name: f.name, fav: true });
    }
  }
  for (const r of recent) {
    if (r.path !== currentRoot && !seen.has(r.path)) {
      seen.add(r.path);
      const name = r.path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || r.path;
      quickList.push({ path: r.path, name, fav: false });
    }
  }

  return (
    <DialogShell
      title={mode === "move" ? t("fileops.moveTitle", { count }) : t("fileops.copyTitle", { count })}
      onClose={onClose}
      widthClass={DIALOG_WIDTH.form}
    >
      <div className="flex flex-col gap-3 text-sm">
        <div className="flex items-center gap-2">
          <div
            className="min-w-0 flex-1 truncate rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-xs text-text-primary"
            title={dest || undefined}
          >
            {dest || <span className="text-text-tertiary">{t("fileops.pickDestPlaceholder")}</span>}
          </div>
          <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void browse()}>
            {t("fileops.browse")}
          </Button>
        </div>

        {quickList.length > 0 && (
          <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto rounded-md border border-border-color bg-bg-primary/60 p-1">
            {quickList.map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => setDest(item.path)}
                title={item.path}
                className={clsx(
                  "flex items-center gap-2 rounded px-2 py-1.5 text-left text-xs transition-colors",
                  dest === item.path
                    ? "bg-card-active text-text-primary"
                    : "text-text-secondary hover:bg-bg-secondary hover:text-text-primary",
                )}
              >
                {item.fav ? (
                  <Star size={ICON.sm} className="shrink-0 fill-star text-star" />
                ) : (
                  <FolderOpen size={ICON.sm} className="shrink-0 text-text-tertiary" />
                )}
                <span className="shrink-0 font-medium">{item.name}</span>
                <span className="min-w-0 flex-1 truncate text-text-tertiary">{item.path}</span>
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-xs text-text-secondary">
          <span>{t("fileops.onConflict")}</span>
          <div className="flex items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="conflict-policy"
                checked={policy === "rename"}
                onChange={() => setPolicy("rename")}
              />
              <span>{t("fileops.policyRename")}</span>
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                name="conflict-policy"
                checked={policy === "skip"}
                onChange={() => setPolicy("skip")}
              />
              <span>{t("fileops.policySkip")}</span>
            </label>
          </div>
        </div>

        {mode === "move" && (
          <p className="m-0 text-xs leading-relaxed text-text-tertiary">{t("fileops.moveNotice")}</p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {t("batches.cancel")}
          </Button>
          <Button variant="primary" disabled={!dest} onClick={() => onConfirm(dest, policy)}>
            {mode === "move" ? t("fileops.move") : t("fileops.copy")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}

export function TrashPhotosConfirm({
  count,
  stacks = 0,
  wholeCount = count,
  onConfirm,
  onConfirmWhole,
  onClose,
}: {
  count: number;
  /** 其中有几张是收起的连拍封面，大于 0 时要选删封面还是整组 / How many are covers of collapsed bursts; above 0 it asks which to delete. */
  stacks?: number;
  /** 连同整组一共几张 / How many photos with the whole bursts. */
  wholeCount?: number;
  onConfirm: () => void;
  onConfirmWhole?: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const oneStack = stacks === 1 && count === 1;

  // Esc 取消并关闭，且不再传给后面的大图（那边 Esc 是回到网格）
  // Esc cancels and closes, without reaching the loupe behind (where Esc goes back to the grid).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <DialogShell title={t("fileops.trashTitle")} onClose={onClose} widthClass={DIALOG_WIDTH.confirm}>
      <div className="flex flex-col gap-3 text-sm">
        <p className="m-0 text-text-secondary">
          {stacks === 0
            ? t("fileops.trashBody", { count })
            : oneStack
              ? t("fileops.trashStackBody", { total: wholeCount })
              : t("fileops.trashStacksBody", { total: count, stacks })}
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {t("batches.cancel")}
          </Button>
          {stacks > 0 && (
            <Button variant="secondary" onClick={onConfirmWhole}>
              {oneStack ? t("fileops.trashWholeStack", { total: wholeCount }) : t("fileops.trashWholeStacks", { total: wholeCount })}
            </Button>
          )}
          <Button variant="primary" icon={Trash2} onClick={onConfirm} autoFocus>
            {stacks === 0
              ? t("fileops.moveToTrash")
              : oneStack
                ? t("fileops.trashCoverOnly")
                : t("fileops.trashSelectedOnly", { total: count })}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}

export function PermanentDeletePhotosDialog({
  failures,
  onConfirm,
  onClose,
}: {
  failures: PartialTrashFailure[];
  onConfirm: (paths: string[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const remaining = failures.flatMap((f) => f.remaining);
  const partialCount = failures.reduce((acc, f) => acc + f.partialTrashed, 0);

  return (
    <DialogShell title={t("fileops.permTitle")} onClose={onClose} widthClass={DIALOG_WIDTH.form}>
      <div className="flex flex-col gap-3 text-sm">
        <ErrorBanner
          copyText={failures.map((f) => `${f.label}: ${f.error}`).join("\n")}
        >
          <div className="flex flex-col gap-1">
            <span className="font-semibold">{t("fileops.permPhotosWarn", { count: remaining.length })}</span>
            {partialCount > 0 && (
              <span className="text-xs">{t("fileops.permPartialNote", { count: partialCount })}</span>
            )}
          </div>
        </ErrorBanner>
        <ul className="m-0 max-h-44 select-text cursor-text list-disc space-y-1 overflow-y-auto rounded-md border border-border-color bg-bg-primary/60 py-2 pr-3 pl-6 font-mono text-xs text-text-secondary">
          {failures.map((f) => (
            <li key={f.label}>
              <div className="text-text-primary">{f.label}</div>
              <div className="text-xs text-text-tertiary">{f.error}</div>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {t("batches.cancel")}
          </Button>
          <Button variant="primary" icon={Trash2} onClick={() => onConfirm(remaining)}>
            {t("fileops.confirmPermDelete")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}

/**
 * 弹窗宽度只有三种，按内容类型选用，不再逐个弹窗另设：
 * - confirm: 确认 / 轻提示 (576px)
 * - form: 表单类，如设置、改鸟种、EXIF、识鸟、鸟名查询 (896px)
 * - panel: 工作窗口，如导入、快速导出、批量重命名、接片 (1152px)
 * 单位是 rem，随系统缩放和「界面大小」一起放大；窗口较窄时自动收窄。
 *
 * Only three dialog widths, chosen by kind of content: prompts, forms and
 * workspaces. In rem, so they follow the system scale and the UI size setting,
 * and shrink with a narrow window.
 */
export const DIALOG_WIDTH = {
  confirm: "max-w-xl",
  form: "max-w-4xl",
  panel: "w-[72rem] max-w-[92vw]",
} as const;

export function DialogShell({
  title,
  onClose,
  widthClass,
  expandable = false,
  defaultExpanded = false,
  children,
}: {
  title: string;
  onClose: () => void;
  widthClass: string;
  /** Allow toggling between default modal size and full-window size. */
  expandable?: boolean;
  /** Open directly in full-window size when `expandable` is true. */
  defaultExpanded?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(expandable && defaultExpanded);
  return (
    <div
      role="dialog"
      aria-modal="true"
      className={clsx(
        "fixed inset-0 z-50 flex items-center justify-center bg-black/72 backdrop-blur-xs transition-[padding] duration-150",
        expanded ? "p-2" : "p-4",
      )}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={clsx(
          "flex w-full flex-col overflow-hidden rounded-lg border border-white/10 bg-bg-secondary shadow-2xl",
          expanded ? "h-full max-w-none" : clsx(expandable && "max-h-[90vh]", widthClass),
        )}
      >
        <div
          className={clsx(
            "flex shrink-0 items-center justify-between gap-2 border-b border-border-color bg-bg-primary/50 px-4 py-2.5 select-none",
            // Filling the window puts the title under the macOS traffic lights.
            expanded && IS_MAC && "pl-[78px]",
          )}
          onDoubleClick={expandable ? () => setExpanded((v) => !v) : undefined}
        >
          <h2 className="truncate text-base font-semibold tracking-tight text-text-primary">{title}</h2>
          <div className="flex items-center gap-1">
            {expandable && (
              <IconButton
                icon={expanded ? Minimize2 : Maximize2}
                label={expanded ? t("dialog.restore") : t("dialog.maximize")}
                size="sm"
                onClick={() => setExpanded((v) => !v)}
              />
            )}
            <IconButton icon={X} label={t("batches.close")} size="sm" onClick={onClose} />
          </div>
        </div>
        {expandable ? (
          <div className="flex min-h-0 flex-1 flex-col p-4">{children}</div>
        ) : (
          <div className="p-4">{children}</div>
        )}
      </div>
    </div>
  );
}
