import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Bookmark, BookmarkCheck, ChevronRight, FolderPlus, Pencil, Save, Trash2 } from "lucide-react";
import clsx from "clsx";
import {
  clearQuickCollection,
  createNamedCollection,
  deleteNamedCollection,
  QUICK_COLLECTION_ID,
  removeFromQuickCollection,
  renameNamedCollection,
  saveQuickAsNamed,
  useCollections,
  type NamedCollection,
} from "./collections";
import { DRAG_MIME } from "./panels/FolderPanel";
import { DialogShell } from "./FileOpsDialogs";
import { Button, ContextMenu, ICON } from "./ui";

const COLLECTIONS_OPEN_KEY = "bv.collectionsOpen";

function loadCollectionsOpen(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(COLLECTIONS_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

interface Props {
  activeCollectionId: string | null;
  /** Full disk paths of currently selected photos, included by default when creating a new collection. */
  selectedPaths?: string[];
  onOpenCollection: (id: string) => void;
  onDropPhotos?: (collectionId: string, indices: number[]) => void;
  onCollectionDeleted?: (id: string) => void;
}

export function CollectionsSection({
  activeCollectionId,
  selectedPaths = [],
  onOpenCollection,
  onDropPhotos,
  onCollectionDeleted,
}: Props) {
  const { t } = useTranslation();
  const cols = useCollections();
  const [open, setOpen] = useState<boolean>(() => loadCollectionsOpen());
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; id: string; named?: NamedCollection } | null>(null);

  const [saveDialog, setSaveDialog] = useState<{ name: string; clearQuick: boolean } | null>(null);
  const [nameDialog, setNameDialog] = useState<{
    mode: "create" | "rename";
    id?: string;
    name: string;
    includeSelected?: boolean;
    removeFromQuick?: boolean;
  } | null>(null);

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLECTIONS_OPEN_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const totalCount = cols.quick.length + cols.named.reduce((s, c) => s + c.paths.length, 0);

  const makeDropHandlers = (targetId: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!onDropPhotos || !e.dataTransfer.types.includes(DRAG_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      if (dragOverId !== targetId) setDragOverId(targetId);
    },
    onDragLeave: () => {
      if (dragOverId === targetId) setDragOverId(null);
    },
    onDrop: (e: React.DragEvent) => {
      if (!onDropPhotos || !e.dataTransfer.types.includes(DRAG_MIME)) return;
      e.preventDefault();
      setDragOverId(null);
      try {
        const parsed = JSON.parse(e.dataTransfer.getData(DRAG_MIME));
        if (Array.isArray(parsed) && parsed.length > 0) {
          onDropPhotos(
            targetId,
            parsed.filter((n): n is number => typeof n === "number"),
          );
        }
      } catch {
        // ignore invalid drag payload
      }
    },
  });

  const handleSaveQuick = () => {
    if (!saveDialog) return;
    const name = saveDialog.name.trim();
    if (!name) return;
    const created = saveQuickAsNamed(name, saveDialog.clearQuick);
    setSaveDialog(null);
    setOpen(true);
    onOpenCollection(created.id);
  };

  const handleNameSubmit = () => {
    if (!nameDialog) return;
    const name = nameDialog.name.trim();
    if (!name) return;
    if (nameDialog.mode === "create") {
      const initial = nameDialog.includeSelected && selectedPaths.length > 0 ? selectedPaths : [];
      const created = createNamedCollection(name, initial);
      if (initial.length > 0 && nameDialog.removeFromQuick) {
        removeFromQuickCollection(initial);
      }
      setOpen(true);
      onOpenCollection(created.id);
    } else if (nameDialog.id) {
      renameNamedCollection(nameDialog.id, name);
    }
    setNameDialog(null);
  };

  return (
    <div className="shrink-0 border-b border-border-color">
      <div className="flex items-center justify-between px-2.5 py-1.5">
        <button
          type="button"
          onClick={toggleOpen}
          aria-expanded={open}
          className="flex min-w-0 items-center gap-1 rounded py-0.5 text-left text-xs font-semibold tracking-wide text-text-tertiary hover:text-text-primary"
        >
          <ChevronRight size={ICON.xs} className={clsx("shrink-0 transition-transform", open && "rotate-90")} />
          <span className="truncate">{t("collections.title")}</span>
          {totalCount > 0 && (
            <span className="tabular ml-1 rounded bg-surface px-1.5 py-px text-2xs font-medium text-text-secondary">
              {cols.quick.length > 0 ? cols.quick.length : totalCount}
            </span>
          )}
        </button>
        <button
          type="button"
          title={t("collections.newNamed")}
          aria-label={t("collections.newNamed")}
          onClick={() =>
            setNameDialog({
              mode: "create",
              name: "",
              includeSelected: selectedPaths.length > 0,
              removeFromQuick: true,
            })
          }
          className="rounded p-1 text-text-tertiary hover:bg-surface hover:text-text-primary"
        >
          <FolderPlus size={ICON.xs} />
        </button>
      </div>

      {open && (
        <div className="flex flex-col gap-0.5 px-1.5 pb-2">
          {/* Quick Collection (B) */}
          <div
            {...makeDropHandlers(QUICK_COLLECTION_ID)}
            onClick={() => onOpenCollection(QUICK_COLLECTION_ID)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtx({ x: e.clientX, y: e.clientY, id: QUICK_COLLECTION_ID });
            }}
            className={clsx(
              "group flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-sm transition-colors",
              dragOverId === QUICK_COLLECTION_ID && "bg-select/25 ring-1 ring-select",
              activeCollectionId === QUICK_COLLECTION_ID
                ? "bg-card-active text-text-primary"
                : "text-text-secondary hover:bg-surface hover:text-text-primary",
            )}
          >
            <Bookmark
              size={ICON.sm}
              className={clsx(
                "shrink-0",
                cols.quick.length > 0 ? "fill-warning text-warning" : "text-text-tertiary",
              )}
            />
            <span className="min-w-0 flex-1 truncate">{t("collections.quick")}</span>
            {cols.quick.length > 0 && (
              <button
                type="button"
                title={t("collections.saveQuick")}
                aria-label={t("collections.saveQuick")}
                onClick={(e) => {
                  e.stopPropagation();
                  setSaveDialog({ name: "", clearQuick: true });
                }}
                className="rounded p-0.5 text-text-tertiary opacity-0 transition-opacity hover:bg-bg-tertiary hover:text-text-primary group-hover:opacity-100"
              >
                <Save size={ICON.xs} />
              </button>
            )}
            <span className="tabular shrink-0 text-xs text-text-tertiary">{cols.quick.length}</span>
          </div>

          {/* Saved Named Collections */}
          {cols.named.map((c) => (
            <div
              key={c.id}
              {...makeDropHandlers(c.id)}
              onClick={() => onOpenCollection(c.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                setCtx({ x: e.clientX, y: e.clientY, id: c.id, named: c });
              }}
              className={clsx(
                "group flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-sm transition-colors",
                dragOverId === c.id && "bg-select/25 ring-1 ring-select",
                activeCollectionId === c.id
                  ? "bg-card-active text-text-primary"
                  : "text-text-secondary hover:bg-surface hover:text-text-primary",
              )}
            >
              <BookmarkCheck size={ICON.sm} className="shrink-0 text-select" />
              <span className="min-w-0 flex-1 truncate" title={c.name}>
                {c.name}
              </span>
              <span className="tabular shrink-0 text-xs text-text-tertiary">{c.paths.length}</span>
            </div>
          ))}
        </div>
      )}

      {ctx && (
        <ContextMenu x={ctx.x} y={ctx.y} onClose={() => setCtx(null)}>
          {ctx.id === QUICK_COLLECTION_ID ? (
            <>
              <button
                type="button"
                disabled={cols.quick.length === 0}
                onClick={() => {
                  setCtx(null);
                  setSaveDialog({ name: "", clearQuick: true });
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Save size={ICON.sm} className="text-select" />
                <span>{t("collections.saveQuick")}</span>
              </button>
              <button
                type="button"
                disabled={cols.quick.length === 0}
                onClick={() => {
                  setCtx(null);
                  clearQuickCollection();
                }}
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-reject hover:bg-bg-tertiary disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 size={ICON.sm} />
                <span>{t("collections.clearQuick")}</span>
              </button>
            </>
          ) : (
            ctx.named && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    const target = ctx.named!;
                    setCtx(null);
                    setNameDialog({ mode: "rename", id: target.id, name: target.name });
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
                >
                  <Pencil size={ICON.sm} className="text-text-secondary" />
                  <span>{t("collections.rename")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const id = ctx.named!.id;
                    setCtx(null);
                    deleteNamedCollection(id);
                    onCollectionDeleted?.(id);
                  }}
                  className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-reject hover:bg-bg-tertiary"
                >
                  <Trash2 size={ICON.sm} />
                  <span>{t("collections.delete")}</span>
                </button>
              </>
            )
          )}
        </ContextMenu>
      )}

      {saveDialog && (
        <DialogShell
          title={t("collections.saveQuickTitle")}
          widthClass="w-[24rem]"
          onClose={() => setSaveDialog(null)}
        >
          <div className="space-y-3">
            <p className="text-xs text-text-secondary">
              {t("collections.saveQuickDesc", { count: cols.quick.length })}
            </p>
            <input
              type="text"
              autoFocus
              value={saveDialog.name}
              onChange={(e) => setSaveDialog({ ...saveDialog, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSaveQuick();
              }}
              placeholder={t("collections.namePlaceholder")}
              className="w-full rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-sm text-text-primary outline-none focus:border-accent"
            />
            <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
              <input
                type="checkbox"
                checked={saveDialog.clearQuick}
                onChange={(e) => setSaveDialog({ ...saveDialog, clearQuick: e.target.checked })}
                className="accent-select"
              />
              <span>{t("collections.clearAfterSave")}</span>
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setSaveDialog(null)}>
                {t("collections.cancel")}
              </Button>
              <Button variant="primary" disabled={!saveDialog.name.trim()} onClick={handleSaveQuick}>
                {t("collections.saveBtn")}
              </Button>
            </div>
          </div>
        </DialogShell>
      )}

      {nameDialog && (
        <DialogShell
          title={nameDialog.mode === "create" ? t("collections.newNamed") : t("collections.rename")}
          widthClass="w-[24rem]"
          onClose={() => setNameDialog(null)}
        >
          <div className="space-y-3">
            <input
              type="text"
              autoFocus
              value={nameDialog.name}
              onChange={(e) => setNameDialog({ ...nameDialog, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleNameSubmit();
              }}
              placeholder={t("collections.namePlaceholder")}
              className="w-full rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-sm text-text-primary outline-none focus:border-accent"
            />
            {nameDialog.mode === "create" && selectedPaths.length > 0 && (
              <div className="space-y-1.5">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-text-secondary">
                  <input
                    type="checkbox"
                    checked={Boolean(nameDialog.includeSelected)}
                    onChange={(e) =>
                      setNameDialog({ ...nameDialog, includeSelected: e.target.checked })
                    }
                    className="accent-select"
                  />
                  <span>{t("collections.includeSelected", { count: selectedPaths.length })}</span>
                </label>
                {nameDialog.includeSelected && (
                  <label className="flex cursor-pointer items-center gap-2 pl-5 text-xs text-text-tertiary">
                    <input
                      type="checkbox"
                      checked={Boolean(nameDialog.removeFromQuick)}
                      onChange={(e) =>
                        setNameDialog({ ...nameDialog, removeFromQuick: e.target.checked })
                      }
                      className="accent-select"
                    />
                    <span>{t("collections.removeSelectedFromQuick")}</span>
                  </label>
                )}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setNameDialog(null)}>
                {t("collections.cancel")}
              </Button>
              <Button variant="primary" disabled={!nameDialog.name.trim()} onClick={handleNameSubmit}>
                {t("collections.saveBtn")}
              </Button>
            </div>
          </div>
        </DialogShell>
      )}
    </div>
  );
}
