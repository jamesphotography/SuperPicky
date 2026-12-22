import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Bookmark, BookmarkCheck, BookmarkMinus, CheckSquare, ChevronRight, Columns2, Copy, FolderInput, FolderOpen, ImageDown, ImagePlus, Layers, PanelsLeftRight, Pencil, RotateCcw, RotateCw, Send, Tag, Trash2, XCircle } from "lucide-react";
import clsx from "clsx";
import { existingDirs, reveal, type Editor } from "./api";
import { ContextMenu, Kbd, ICON } from "./ui";

const IS_MAC = navigator.userAgent.includes("Mac");
const MOD = IS_MAC ? "⌘" : "Ctrl+";

function useEditorAvailability(editors: Editor[]): boolean[] {
  const [ok, setOk] = useState<boolean[]>(() => editors.map(() => true));
  const key = editors.map((e) => e.path).join("\0");
  useEffect(() => {
    if (editors.length === 0) {
      setOk([]);
      return;
    }
    let live = true;
    void existingDirs(editors.map((e) => e.path))
      .then((res) => live && setOk(res))
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return ok;
}

export function EditorMenuList({
  editors,
  count,
  onPick,
}: {
  editors: Editor[];
  count: number;
  onPick: (editor: Editor) => void;
}) {
  const { t } = useTranslation();
  const avail = useEditorAvailability(editors);

  if (editors.length === 0) {
    return (
      <div className="px-2.5 py-2 text-xs text-text-tertiary">
        {t("send.noEditors")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      {count > 1 && (
        <div className="px-2.5 py-1 text-xs text-text-tertiary">
          {t("send.selectedCount", { count })}
        </div>
      )}
      {editors.map((ed, i) => {
        const exists = avail[i] ?? true;
        const shortcut = i === 0 ? `${MOD}E` : i === 1 ? (IS_MAC ? "⌘⌥E" : "Ctrl+Alt+E") : null;
        return (
          <button
            key={`${ed.path}-${i}`}
            type="button"
            disabled={!exists}
            onClick={() => onPick(ed)}
            title={exists ? ed.path : t("send.editorMissing")}
            className={clsx(
              "flex w-full items-center justify-between gap-4 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
              exists
                ? "text-text-primary hover:bg-bg-tertiary"
                : "cursor-not-allowed text-text-tertiary opacity-50",
            )}
          >
            <span className="truncate">{ed.name}</span>
            {shortcut && <Kbd>{shortcut}</Kbd>}
          </button>
        );
      })}
    </div>
  );
}

/** Right-click context menu with a "Send to ▸" submenu, copy path, and reveal in file manager. */
export function SendContextMenu({
  x,
  y,
  editors,
  count,
  canSend = true,
  paths,
  activePath,
  onPick,
  onApplePhotos,
  onExport,
  onEditMeta,
  onRename,
  onRotate,
  onMove,
  onCopy,
  onTrash,
  onStitch,
  onIdentify,
  identifyDisabled = false,
  identifyTooltip,
  burstStack,
  collectionMenu,
  onClose,
}: {
  x: number;
  y: number;
  editors: Editor[];
  count: number;
  /** False when the selection contains only videos (nothing sendable to photo editors). */
  canSend?: boolean;
  /** Full paths of all selected photos (for Copy path). */
  paths: string[];
  /** Full path of the right-clicked / active photo (for Reveal). */
  activePath: string | null;
  onPick: (editor: Editor) => void;
  /** macOS-only: open the Apple Photos import dialog. */
  onApplePhotos?: () => void;
  onExport?: () => void;
  onEditMeta?: () => void;
  onRename?: () => void;
  onRotate?: (deltaCw: 1 | -1) => void;
  onMove?: () => void;
  onCopy?: () => void;
  onTrash?: () => void;
  /** Set when the selection can be stitched into a panorama. */
  onStitch?: () => void;
  /** Open the BirdID panel for the active photo. */
  onIdentify?: () => void;
  identifyDisabled?: boolean;
  identifyTooltip?: string;
  /** Set when the right-clicked photo belongs to an active burst stack. */
  burstStack?: {
    count: number;
    compareCount: number;
    expanded: boolean;
    onToggleExpand: () => void;
    onSelectAll: () => void;
    onCompare: () => void;
    onKeepCoverRejectOthers?: () => void;
  };
  /** Collection actions (Quick Collection toggle, add to named collections, remove from current collection). */
  collectionMenu?: {
    inQuick: boolean;
    onToggleQuick: () => void;
    named: { id: string; name: string }[];
    onAddToNamed: (id: string) => void;
    onRemoveFromCurrent?: () => void;
  };
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [subOpen, setSubOpen] = useState(false);
  const [colSubOpen, setColSubOpen] = useState(false);
  const flipLeft = x + 380 > window.innerWidth;
  const revealLabel = IS_MAC ? t("send.reveal") : t("send.revealExplorer");

  return (
    <ContextMenu x={x} y={y} onClose={onClose}>
      {burstStack && (
        <>
          <button
            type="button"
            onClick={() => {
              onClose();
              burstStack.onToggleExpand();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
          >
            <Layers size={ICON.sm} className="text-select" />
            <span>
              {burstStack.expanded
                ? t("burstStack.menuCollapse", { count: burstStack.count })
                : t("burstStack.menuExpand", { count: burstStack.count })}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              burstStack.onSelectAll();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
          >
            <CheckSquare size={ICON.sm} className="text-select" />
            <span>{t("burstStack.menuSelectAll", { count: burstStack.count })}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              burstStack.onCompare();
            }}
            className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
          >
            <span className="flex items-center gap-2">
              <Columns2 size={ICON.sm} className="text-select" />
              <span>{t("burstStack.menuCompare", { count: burstStack.compareCount })}</span>
            </span>
            <Kbd>C</Kbd>
          </button>
          {burstStack.onKeepCoverRejectOthers && (
            <button
              type="button"
              onClick={() => {
                onClose();
                burstStack.onKeepCoverRejectOthers!();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
            >
              <XCircle size={ICON.sm} className="text-reject" />
              <span>{t("burstStack.menuKeepCover", { count: burstStack.count - 1 })}</span>
            </button>
          )}
          <div className="my-1 border-t border-border-color" />
        </>
      )}
      {collectionMenu && (
        <>
          <button
            type="button"
            onClick={() => {
              onClose();
              collectionMenu.onToggleQuick();
            }}
            className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
          >
            <span className="flex items-center gap-2">
              <Bookmark
                size={ICON.sm}
                className={collectionMenu.inQuick ? "fill-warning text-warning" : "text-warning"}
              />
              <span>
                {collectionMenu.inQuick ? t("collections.menuRemoveQuick") : t("collections.menuAddQuick")}
              </span>
            </span>
            <Kbd>B</Kbd>
          </button>
          {collectionMenu.named.length > 0 && (
            <div
              className="relative"
              onMouseEnter={() => setColSubOpen(true)}
              onMouseLeave={() => setColSubOpen(false)}
            >
              <button
                type="button"
                onClick={() => setColSubOpen((v) => !v)}
                className={clsx(
                  "flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm",
                  colSubOpen ? "bg-bg-tertiary text-text-primary" : "text-text-primary hover:bg-bg-tertiary",
                )}
              >
                <span className="flex items-center gap-2">
                  <BookmarkCheck size={ICON.sm} className="text-select" />
                  <span>{t("collections.menuAddToNamed")}</span>
                </span>
                <ChevronRight size={ICON.sm} className="text-text-tertiary" />
              </button>
              {colSubOpen && (
                <div
                  className={clsx(
                    "absolute top-0 z-50",
                    flipLeft ? "right-full pr-1" : "left-full pl-1",
                  )}
                >
                  <div className="min-w-[11rem] rounded-lg border border-border-color bg-bg-secondary p-1 shadow-xl">
                    {collectionMenu.named.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => {
                          onClose();
                          collectionMenu.onAddToNamed(c.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
                      >
                        <BookmarkCheck size={ICON.xs} className="shrink-0 text-select" />
                        <span className="truncate">{c.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          {collectionMenu.onRemoveFromCurrent && (
            <button
              type="button"
              onClick={() => {
                onClose();
                collectionMenu.onRemoveFromCurrent!();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-reject hover:bg-bg-tertiary"
            >
              <BookmarkMinus size={ICON.sm} />
              <span>{t("collections.menuRemoveCurrent")}</span>
            </button>
          )}
          <div className="my-1 border-t border-border-color" />
        </>
      )}
      <div
        className="relative"
        onMouseEnter={() => canSend && setSubOpen(true)}
        onMouseLeave={() => setSubOpen(false)}
      >
        <button
          type="button"
          disabled={!canSend}
          onClick={() => canSend && setSubOpen((v) => !v)}
          className={clsx(
            "flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm",
            !canSend
              ? "cursor-not-allowed text-text-tertiary opacity-50"
              : subOpen
                ? "bg-bg-tertiary text-text-primary"
                : "text-text-primary hover:bg-bg-tertiary",
          )}
        >
          <span className="flex items-center gap-2">
            <Send size={ICON.sm} className="text-text-secondary" />
            <span>{t("send.sendTo")}</span>
          </span>
          <ChevronRight size={ICON.sm} className="text-text-tertiary" />
        </button>
        {canSend && subOpen && (
          <div
            className={clsx(
              "absolute top-0 z-50",
              flipLeft ? "right-full pr-1" : "left-full pl-1",
            )}
          >
            <div className="min-w-[12.5rem] rounded-lg border border-border-color bg-bg-secondary p-1 shadow-xl">
              <EditorMenuList
                editors={editors}
                count={count}
                onPick={(ed) => {
                  onClose();
                  onPick(ed);
                }}
              />
            </div>
          </div>
        )}
      </div>
      {onApplePhotos && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onApplePhotos();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
        >
          <ImagePlus size={ICON.sm} className="text-text-secondary" />
          <span>{t("applePhotos.menuItem")}</span>
        </button>
      )}
      {onExport && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onExport();
          }}
          className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
        >
          <span className="flex items-center gap-2">
            <ImageDown size={ICON.sm} className="text-text-secondary" />
            <span>{t("quickExport.menuItem")}</span>
          </span>
          <Kbd>{`${MOD}⇧E`}</Kbd>
        </button>
      )}
      {onEditMeta && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onEditMeta();
          }}
          className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
        >
          <span className="flex items-center gap-2">
            <Tag size={ICON.sm} className="text-text-secondary" />
            <span>{t("exifEditor.menuItem")}</span>
          </span>
          <Kbd>{`${MOD}I`}</Kbd>
        </button>
      )}
      {onRename && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onRename();
          }}
          className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
        >
          <span className="flex items-center gap-2">
            <Pencil size={ICON.sm} className="text-text-secondary" />
            <span>{t("batchRename.menuItem")}</span>
          </span>
          <Kbd>F2</Kbd>
        </button>
      )}
      {onStitch && (
        <button
          type="button"
          onClick={() => {
            onClose();
            onStitch();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
        >
          <PanelsLeftRight size={ICON.sm} className="text-text-secondary" />
          <span>{t("pano.menuItem")}</span>
        </button>
      )}
      {onIdentify && (
        <button
          type="button"
          disabled={identifyDisabled}
          title={identifyDisabled ? identifyTooltip : undefined}
          onClick={() => {
            if (identifyDisabled) return;
            onClose();
            onIdentify();
          }}
          className={clsx(
            "flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm",
            identifyDisabled
              ? "cursor-not-allowed text-text-tertiary opacity-50"
              : "text-text-primary hover:bg-bg-tertiary",
          )}
        >
          <span className="flex items-center gap-2">
            <Bird size={ICON.sm} className={identifyDisabled ? "text-text-tertiary" : "text-text-secondary"} />
            <span>{t("menu.birdid")}</span>
          </span>
          <Kbd>{`${MOD}⇧I`}</Kbd>
        </button>
      )}
      {onRotate && (
        <>
          <div className="my-1 h-px bg-border-color" />
          <button
            type="button"
            onClick={() => {
              onClose();
              onRotate(-1);
            }}
            className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
          >
            <span className="flex items-center gap-2">
              <RotateCcw size={ICON.sm} className="text-text-secondary" />
              <span>{t("rotate.ccw")}</span>
            </span>
            <Kbd>{`${MOD}[`}</Kbd>
          </button>
          <button
            type="button"
            onClick={() => {
              onClose();
              onRotate(1);
            }}
            className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
          >
            <span className="flex items-center gap-2">
              <RotateCw size={ICON.sm} className="text-text-secondary" />
              <span>{t("rotate.cw")}</span>
            </span>
            <Kbd>{`${MOD}]`}</Kbd>
          </button>
        </>
      )}
      {(onMove || onCopy || onTrash) && (
        <>
          <div className="my-1 h-px bg-border-color" />
          {onMove && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onMove();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
            >
              <FolderInput size={ICON.sm} className="text-text-secondary" />
              <span>{t("fileops.moveToMenu")}</span>
            </button>
          )}
          {onCopy && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onCopy();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
            >
              <Copy size={ICON.sm} className="text-text-secondary" />
              <span>{t("fileops.copyTo")}</span>
            </button>
          )}
          {onTrash && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onTrash();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-reject hover:bg-reject/15"
            >
              <Trash2 size={ICON.sm} />
              <span>{t("fileops.moveToTrash")}</span>
            </button>
          )}
        </>
      )}
      {paths.length > 0 && (
        <>
          <div className="my-1 h-px bg-border-color" />
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard.writeText(paths.join("\n"));
              onClose();
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
          >
            <Copy size={ICON.sm} className="text-text-secondary" />
            <span>{paths.length > 1 ? t("send.copyPaths", { count: paths.length }) : t("send.copyPath")}</span>
          </button>
          {activePath && (
            <button
              type="button"
              onClick={() => {
                void reveal(activePath);
                onClose();
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-text-primary hover:bg-bg-tertiary"
            >
              <FolderOpen size={ICON.sm} className="text-text-secondary" />
              <span>{revealLabel}</span>
            </button>
          )}
        </>
      )}
    </ContextMenu>
  );
}
