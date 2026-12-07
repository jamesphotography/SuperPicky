import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Clapperboard,
  Copy,
  Download,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  House,
  Image,
  Monitor,
  Pencil,
  Server,
  Star,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import clsx from "clsx";
import {
  countFolder,
  driveTouch,
  drivesStartup,
  existingDirs,
  folderAffectedBatches,
  folderCreate,
  folderDeletePermanently,
  folderFileCount,
  folderRename,
  folderRoots,
  folderTrash,
  listFolders,
  reveal,
  type FolderKind,
  type FolderNode,
} from "../api";
import { driveRootOf, formatSpeed, initDrives, isSlow, LIST_SLOW_MBPS, registerRoots, tier, useDrive, within } from "../drives";
import {
  addFavorite,
  isFavorite,
  moveFavorite,
  removeFavorite,
  renameFavoritePrefix,
  useFavorites,
} from "../favorites";
import { flushMarks } from "../marks";
import { renameRecentPrefix } from "../recent";
import { resolveStagingDir } from "../sendto";
import { Button, ContextMenu } from "../ui";
import { DialogShell } from "../FileOpsDialogs";
import { useAgo } from "../Welcome";

const IS_MAC = navigator.userAgent.includes("Mac");

const KIND_ICONS: Record<FolderKind, LucideIcon> = {
  system: HardDrive,
  volume: HardDrive,
  network: Server,
  home: House,
  pictures: Image,
  movies: Clapperboard,
  documents: FileText,
  desktop: Monitor,
  downloads: Download,
};

/** Standard folders get the system's translated name (Finder shows 图片, not Pictures). */
const TRANSLATED: ReadonlySet<FolderKind> = new Set(["pictures", "movies", "documents", "desktop", "downloads"]);

/** Top-level rows that are drives (and get a speed badge). */
const DRIVE_KINDS: ReadonlySet<FolderKind> = new Set(["system", "volume", "network"]);
const isDrive = (n: FolderNode) => !!n.kind && DRIVE_KINDS.has(n.kind);

export const DRAG_MIME = "application/x-birdsville-indices";

interface Props {
  /** Show hidden folders (setting). */
  showHidden: boolean;
  /** Measure and show drive speeds (setting). */
  driveSpeed: boolean;
  /** The folder shown in the grid; highlighted and revealed in the tree. */
  current: string | null;
  /** Bumped after photo move/copy/delete so expanded folders refresh counts. */
  treeVersion?: number;
  onOpen: (path: string) => void;
  onFolderRenamed?: (oldPath: string, newPath: string) => void;
  onFolderDeleted?: (deletedPath: string) => void;
  onDropPhotos?: (indices: number[], dest: string, mode: "move" | "copy") => void;
}

type FolderDialog =
  | { kind: "new"; parent: string }
  | { kind: "rename"; path: string; currentName: string; batches: string[] }
  | { kind: "trash"; path: string; name: string; batches: string[] }
  | { kind: "permDelete"; path: string; name: string; fileCount: number; error: string };

export function FolderPanel({
  showHidden,
  driveSpeed,
  current,
  treeVersion = 0,
  onOpen,
  onFolderRenamed,
  onFolderDeleted,
  onDropPhotos,
}: Props) {
  const { t } = useTranslation();
  const [roots, setRoots] = useState<FolderNode[]>([]);
  const [children, setChildren] = useState<Map<string, FolderNode[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const favorites = useFavorites();
  const [favAvail, setFavAvail] = useState<boolean[]>([]);
  const [ctx, setCtx] = useState<{
    x: number;
    y: number;
    path: string;
    name: string;
    isRoot: boolean;
    fromFav?: boolean;
    favIdx?: number;
  } | null>(null);
  const [dialog, setDialog] = useState<FolderDialog | null>(null);
  const [inputVal, setInputVal] = useState("");
  const [opErr, setOpErr] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<{ path: string; copy: boolean } | null>(null);

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const rootsRef = useRef(roots);
  rootsRef.current = roots;

  const load = useCallback(
    async (path: string) => {
      const light = isSlow(driveRootOf(path, rootsRef.current), LIST_SLOW_MBPS);
      const kids = await listFolders(path, showHidden, light).catch(() => [] as FolderNode[]);
      setChildren((m) => new Map(m).set(path, kids));
      return kids;
    },
    [showHidden],
  );

  // Refresh favorite availability when the list changes.
  const favKey = favorites.map((f) => f.path).join("\0");
  useEffect(() => {
    if (favorites.length === 0) {
      setFavAvail([]);
      return;
    }
    let live = true;
    void existingDirs(favorites.map((f) => f.path))
      .then((res) => live && setFavAvail(res))
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [favKey, treeVersion]);

  // (Re)list everything open when the hidden-folder setting or treeVersion changes.
  useEffect(() => {
    let live = true;
    void folderRoots(showHidden).then((r) => {
      if (!live) return;
      registerRoots(r);
      setRoots(r);
    });
    if (treeVersion === 0) setChildren(new Map());
    for (const path of expandedRef.current) void load(path);
    return () => {
      live = false;
    };
  }, [showHidden, load, treeVersion]);

  // Solid-state drives are measured at startup; the backend skips the rest.
  useEffect(() => {
    if (!driveSpeed || roots.length === 0) return;
    initDrives();
    void drivesStartup(roots.filter(isDrive).map((r) => ({ path: r.path, kind: r.kind! })));
  }, [driveSpeed, roots]);

  /** The user is on `path`, so its drive is awake: let the backend measure it. */
  const touch = useCallback(
    (path: string) => {
      if (!driveSpeed) return;
      const r = driveRootOf(path, roots);
      if (r) void driveTouch(r.path, r.kind!, path);
    },
    [driveSpeed, roots],
  );

  useEffect(() => {
    if (current) touch(current);
  }, [current, touch]);

  // A folder opened on a slow drive was listed without its count: fill it in.
  useEffect(() => {
    if (!current || !isSlow(driveRootOf(current, rootsRef.current), LIST_SLOW_MBPS)) return;
    let live = true;
    void countFolder(current, showHidden)
      .then((n) => {
        if (!live) return;
        setChildren((m) => {
          const next = new Map<string, FolderNode[]>();
          for (const [k, list] of m)
            next.set(k, list.map((c) => (c.path === n.path ? { ...c, ...n, name: c.name, kind: c.kind } : c)));
          return next;
        });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [current, showHidden, treeVersion]);

  const toggle = useCallback(
    (node: FolderNode) => {
      const opening = !expandedRef.current.has(node.path);
      if (opening) touch(node.path);
      setExpanded((s) => {
        const next = new Set(s);
        if (next.has(node.path)) next.delete(node.path);
        else next.add(node.path);
        return next;
      });
      if (!children.has(node.path)) void load(node.path);
    },
    [children, load, touch],
  );

  // Reveal the current folder: expand each ancestor down from its root.
  useEffect(() => {
    if (!current || roots.length === 0) return;
    let live = true;
    void (async () => {
      let level = roots;
      for (let depth = 0; depth < 32 && live; depth++) {
        const node: FolderNode | undefined = level
          .filter((n) => within(current, n.path))
          .sort((a, b) => b.path.length - a.path.length)[0];
        if (!node || node.path === current) break;
        setExpanded((s) => (s.has(node.path) ? s : new Set(s).add(node.path)));
        level = await load(node.path);
      }
    })();
    return () => {
      live = false;
    };
  }, [current, roots, load]);

  const parentDirOf = (p: string) => {
    const trimmed = p.replace(/[\\/]+$/, "");
    const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return idx <= 0 ? "/" : trimmed.slice(0, idx);
  };

  const openNewFolder = (parent: string) => {
    setOpErr(null);
    setInputVal("");
    setDialog({ kind: "new", parent });
  };

  const openRename = async (path: string, currentName: string) => {
    setOpErr(null);
    setInputVal(currentName);
    const ws = await resolveStagingDir().catch(() => "");
    const batches = ws ? await folderAffectedBatches(ws, path).catch(() => []) : [];
    setDialog({ kind: "rename", path, currentName, batches });
  };

  const openTrash = async (path: string, name: string) => {
    setOpErr(null);
    const ws = await resolveStagingDir().catch(() => "");
    const batches = ws ? await folderAffectedBatches(ws, path).catch(() => []) : [];
    setDialog({ kind: "trash", path, name, batches });
  };

  const submitDialog = async () => {
    if (!dialog) return;
    setOpErr(null);
    try {
      if (dialog.kind === "new") {
        await folderCreate(dialog.parent, inputVal);
        setExpanded((s) => new Set(s).add(dialog.parent));
        await load(dialog.parent);
        setDialog(null);
      } else if (dialog.kind === "rename") {
        await flushMarks();
        const newPath = await folderRename(dialog.path, inputVal);
        renameFavoritePrefix(dialog.path, newPath);
        renameRecentPrefix(dialog.path, newPath);
        await load(parentDirOf(dialog.path));
        onFolderRenamed?.(dialog.path, newPath);
        setDialog(null);
      } else if (dialog.kind === "trash") {
        await flushMarks();
        try {
          await folderTrash(dialog.path);
          removeFavorite(dialog.path);
          await load(parentDirOf(dialog.path));
          onFolderDeleted?.(dialog.path);
          setDialog(null);
        } catch (err) {
          // Never auto-delete permanently: show second confirmation with file count.
          const fileCount = await folderFileCount(dialog.path).catch(() => 0);
          setDialog({ kind: "permDelete", path: dialog.path, name: dialog.name, fileCount, error: String(err) });
        }
      } else if (dialog.kind === "permDelete") {
        await flushMarks();
        await folderDeletePermanently(dialog.path);
        removeFavorite(dialog.path);
        await load(parentDirOf(dialog.path));
        onFolderDeleted?.(dialog.path);
        setDialog(null);
      }
    } catch (e) {
      setOpErr(String(e));
    }
  };

  const handleDragOver = useCallback((e: React.DragEvent, path: string) => {
    if (!onDropPhotos || !e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
    setDragTarget((prev) => (prev?.path === path && prev.copy === e.altKey ? prev : { path, copy: e.altKey }));
  }, [onDropPhotos]);

  const handleDragLeave = useCallback((path: string) => {
    setDragTarget((prev) => (prev?.path === path ? null : prev));
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent, path: string) => {
      setDragTarget(null);
      if (!onDropPhotos) return;
      const raw = e.dataTransfer.getData(DRAG_MIME);
      if (!raw) return;
      e.preventDefault();
      try {
        const indices: unknown = JSON.parse(raw);
        if (Array.isArray(indices) && indices.length > 0) {
          onDropPhotos(indices.filter((n): n is number => typeof n === "number"), path, e.altKey ? "copy" : "move");
        }
      } catch {
        // Ignore malformed drag payload.
      }
    },
    [onDropPhotos],
  );

  // One folder can appear twice (Pictures under the system disk and under the
  // home folder), so rows are keyed by their position in the tree.
  const rows: { key: string; node: FolderNode; depth: number }[] = [];
  const walk = (nodes: FolderNode[], depth: number, parent: string) => {
    for (const node of nodes) {
      const key = `${parent}\u0000${node.path}`;
      rows.push({ key, node, depth });
      if (expanded.has(node.path) && depth < 64) walk(children.get(node.path) ?? [], depth + 1, key);
    }
  };
  walk(roots, 0, "");

  return (
    <div className="flex h-full flex-col">
      {favorites.length > 0 && (
        <div className="shrink-0 border-b border-border-color pb-1.5">
          <div className="px-3 pt-2.5 pb-1 text-xs font-semibold tracking-wide text-text-tertiary">
            {t("favorites.title")}
          </div>
          <div className="flex flex-col gap-0.5 px-1.5">
            {favorites.map((fav, i) => {
              const ok = favAvail[i] ?? true;
              const dropping = dragTarget?.path === fav.path;
              return (
                <div
                  key={fav.path}
                  title={fav.path}
                  onClick={() => ok && onOpen(fav.path)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setCtx({ x: e.clientX, y: e.clientY, path: fav.path, name: fav.name, isRoot: false, fromFav: true, favIdx: i });
                  }}
                  onDragOver={(e) => ok && handleDragOver(e, fav.path)}
                  onDragLeave={() => handleDragLeave(fav.path)}
                  onDrop={(e) => ok && handleDrop(e, fav.path)}
                  className={clsx(
                    "flex h-7 items-center gap-1.5 rounded-md px-2 text-sm transition-colors",
                    !ok && "cursor-not-allowed opacity-45",
                    ok && (fav.path === current ? "bg-card-active font-medium text-text-primary" : "cursor-pointer text-text-secondary hover:bg-surface hover:text-text-primary"),
                    dropping && "ring-2 ring-select bg-select/15 text-text-primary",
                  )}
                >
                  <Star size={13} className="shrink-0 fill-amber-400 text-amber-400" />
                  <span className="min-w-0 flex-1 truncate">{fav.name}</span>
                  {dropping && (
                    <span className="shrink-0 text-[10px] font-medium text-select">
                      {dragTarget.copy ? t("fileops.dropCopy") : t("fileops.dropMove")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="px-3 pt-3 pb-1.5 text-xs font-semibold tracking-wide text-text-tertiary">{t("folders.title")}</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" role="tree" aria-label={t("folders.title")}>
        {rows.map(({ key, node, depth }) => (
          <FolderRow
            key={key}
            node={node}
            depth={depth}
            open={expanded.has(node.path)}
            active={node.path === current}
            noKids={children.get(node.path)?.length === 0}
            speed={driveSpeed && depth === 0 && isDrive(node)}
            dropHint={dragTarget?.path === node.path ? (dragTarget.copy ? "copy" : "move") : null}
            onToggle={toggle}
            onOpen={onOpen}
            onContext={(x, y) => {
              const name = node.kind && TRANSLATED.has(node.kind) ? t(`folders.${node.kind}`) : node.name;
              setCtx({ x, y, path: node.path, name, isRoot: depth === 0 || isDrive(node) });
            }}
            onDragOver={(e) => handleDragOver(e, node.path)}
            onDragLeave={() => handleDragLeave(node.path)}
            onDrop={(e) => handleDrop(e, node.path)}
          />
        ))}
      </div>

      {ctx && (
        <ContextMenu x={ctx.x} y={ctx.y} onClose={() => setCtx(null)}>
          {ctx.fromFav ? (
            <>
              <MenuBtn
                icon={ArrowUp}
                label={t("settings.moveUp")}
                disabled={ctx.favIdx === 0}
                onClick={() => {
                  moveFavorite(ctx.path, -1);
                  setCtx(null);
                }}
              />
              <MenuBtn
                icon={ArrowDown}
                label={t("settings.moveDown")}
                disabled={ctx.favIdx === favorites.length - 1}
                onClick={() => {
                  moveFavorite(ctx.path, 1);
                  setCtx(null);
                }}
              />
              <MenuBtn
                icon={Star}
                label={t("favorites.remove")}
                onClick={() => {
                  removeFavorite(ctx.path);
                  setCtx(null);
                }}
              />
              <div className="my-1 h-px bg-border-color" />
            </>
          ) : (
            <>
              <MenuBtn
                icon={Star}
                label={isFavorite(ctx.path) ? t("favorites.remove") : t("favorites.add")}
                onClick={() => {
                  if (isFavorite(ctx.path)) removeFavorite(ctx.path);
                  else addFavorite(ctx.path, ctx.name);
                  setCtx(null);
                }}
              />
              <MenuBtn
                icon={FolderPlus}
                label={t("fileops.newSubfolder")}
                onClick={() => {
                  const p = ctx.path;
                  setCtx(null);
                  openNewFolder(p);
                }}
              />
              {!ctx.isRoot && (
                <>
                  <MenuBtn
                    icon={Pencil}
                    label={t("fileops.renameFolder")}
                    onClick={() => {
                      const { path, name } = ctx;
                      setCtx(null);
                      void openRename(path, name);
                    }}
                  />
                  <MenuBtn
                    icon={Trash2}
                    label={t("fileops.moveToTrash")}
                    onClick={() => {
                      const { path, name } = ctx;
                      setCtx(null);
                      void openTrash(path, name);
                    }}
                  />
                </>
              )}
              <div className="my-1 h-px bg-border-color" />
            </>
          )}
          <MenuBtn
            icon={Copy}
            label={t("send.copyPath")}
            onClick={() => {
              void navigator.clipboard.writeText(ctx.path);
              setCtx(null);
            }}
          />
          <MenuBtn
            icon={FolderOpen}
            label={IS_MAC ? t("send.reveal") : t("send.revealExplorer")}
            onClick={() => {
              void reveal(ctx.path);
              setCtx(null);
            }}
          />
        </ContextMenu>
      )}

      {dialog && (
        <DialogShell
          title={
            dialog.kind === "new"
              ? t("fileops.newSubfolder")
              : dialog.kind === "rename"
                ? t("fileops.renameFolder")
                : dialog.kind === "trash"
                  ? t("fileops.trashFolderTitle")
                  : t("fileops.permTitle")
          }
          onClose={() => setDialog(null)}
          widthClass="max-w-md"
        >
          <div className="flex flex-col gap-3 text-sm">
            {(dialog.kind === "rename" || dialog.kind === "trash") && dialog.batches.length > 0 && (
              <div className="flex items-start gap-2 rounded-md bg-amber-500/15 p-2.5 text-xs text-amber-300">
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>{t("fileops.affectedBatchesWarn", { count: dialog.batches.length, names: dialog.batches.join(", ") })}</span>
              </div>
            )}

            {(dialog.kind === "new" || dialog.kind === "rename") && (
              <input
                type="text"
                autoFocus
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submitDialog();
                  if (e.key === "Escape") setDialog(null);
                }}
                placeholder={t("fileops.folderNamePlaceholder")}
                className="rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-sm text-text-primary outline-none focus:ring-1 focus:ring-accent"
              />
            )}

            {dialog.kind === "trash" && (
              <p className="m-0 text-text-secondary">{t("fileops.trashFolderBody", { name: dialog.name })}</p>
            )}

            {dialog.kind === "permDelete" && (
              <div className="flex items-start gap-2 rounded-md bg-reject/15 p-3 text-reject">
                <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                <div className="flex flex-col gap-1">
                  <span className="font-semibold">
                    {t("fileops.permFolderWarn", { name: dialog.name, count: dialog.fileCount })}
                  </span>
                  <span className="text-xs opacity-80">{dialog.error}</span>
                </div>
              </div>
            )}

            {opErr && <div className="rounded-md bg-reject/15 p-2 text-xs text-reject">{opErr}</div>}

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={() => setDialog(null)}>
                {t("batches.cancel")}
              </Button>
              <Button
                variant="primary"
                disabled={(dialog.kind === "new" || dialog.kind === "rename") && !inputVal.trim()}
                onClick={() => void submitDialog()}
              >
                {dialog.kind === "permDelete" ? t("fileops.confirmPermDelete") : t("fileops.confirm")}
              </Button>
            </div>
          </div>
        </DialogShell>
      )}
    </div>
  );
}

function MenuBtn({
  icon: Icon,
  label,
  disabled,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors",
        disabled ? "cursor-not-allowed text-text-tertiary opacity-45" : "text-text-primary hover:bg-bg-tertiary",
      )}
    >
      <Icon size={14} className="text-text-secondary" />
      <span>{label}</span>
    </button>
  );
}

interface RowProps {
  node: FolderNode;
  depth: number;
  open: boolean;
  active: boolean;
  noKids: boolean;
  speed: boolean;
  dropHint: "move" | "copy" | null;
  onToggle: (n: FolderNode) => void;
  onOpen: (path: string) => void;
  onContext: (x: number, y: number) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
}

const FolderRow = memo(function FolderRow({
  node,
  depth,
  open,
  active,
  noKids,
  speed,
  dropHint,
  onToggle,
  onOpen,
  onContext,
  onDragOver,
  onDragLeave,
  onDrop,
}: RowProps) {
  const { t } = useTranslation();
  const hasKids = node.hasChildren && !noKids;
  const Icon = node.kind ? KIND_ICONS[node.kind] : open ? FolderOpen : Folder;
  const name = node.kind && TRANSLATED.has(node.kind) ? t(`folders.${node.kind}`) : node.name;
  const count = node.imageCount > 0 ? `${node.imageCount.toLocaleString()}${node.countCapped ? "+" : ""}` : "";
  return (
    <div
      role="treeitem"
      aria-expanded={hasKids ? open : undefined}
      aria-selected={active}
      className={clsx(
        "flex h-7 items-center gap-1.5 rounded-md pr-2 text-sm transition-colors",
        active ? "bg-card-active font-medium text-text-primary" : "text-text-secondary hover:bg-surface hover:text-text-primary",
        dropHint && "ring-2 ring-select bg-select/15 text-text-primary",
      )}
      style={{ paddingLeft: 4 + depth * 14 }}
      title={node.path}
      onClick={() => onOpen(node.path)}
      onDoubleClick={() => hasKids && onToggle(node)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContext(e.clientX, e.clientY);
      }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={open ? "collapse" : "expand"}
        className={clsx("flex h-5 w-4 shrink-0 items-center justify-center text-text-tertiary", !hasKids && "invisible")}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(node);
        }}
      >
        <ChevronRight size={13} className={clsx("transition-transform duration-150", open && "rotate-90")} />
      </button>
      <Icon size={15} strokeWidth={1.75} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {dropHint ? (
        <span className="shrink-0 text-[10px] font-medium text-select">
          {dropHint === "copy" ? t("fileops.dropCopy") : t("fileops.dropMove")}
        </span>
      ) : (
        <>
          <span className="tabular shrink-0 text-xs text-text-tertiary">{count}</span>
          {speed && <DriveBadge root={node.path} />}
        </>
      )}
    </div>
  );
});

const TIER_COLOR = {
  red: "var(--color-speed-red)",
  orange: "var(--color-speed-orange)",
  yellow: "var(--color-speed-yellow)",
  green: "var(--color-speed-green)",
  blue: "var(--color-speed-blue)",
} as const;

/** Coloured dot + last measured speed; faded until measured this launch. */
function DriveBadge({ root }: { root: string }) {
  const { t } = useTranslation();
  const ago = useAgo();
  const { last, fresh, testing, noFile } = useDrive(root);
  const lines = [root];
  if (last) {
    lines.push(t("drives.speed", { speed: formatSpeed(last.mbps) }));
    lines.push(t("drives.latency", { ms: last.latencyMs < 10 ? last.latencyMs.toFixed(1) : Math.round(last.latencyMs) }));
    lines.push(t("drives.tested", { ago: ago(last.testedAt) }));
    if (last.medium) lines.push(t(`drives.${last.medium}`));
    if (last.smallSample) lines.push(t("drives.smallSample"));
  } else if (!testing && !noFile) {
    lines.push(t("drives.never"));
  }
  if (noFile) lines.push(t("drives.noFile"));
  if (testing) lines.push(t("drives.testing"));
  return (
    <span
      className={clsx("flex shrink-0 items-center gap-1 text-xs text-text-tertiary tabular", last && !fresh && !testing && "opacity-50")}
      title={lines.join("\n")}
    >
      <span
        className={clsx("inline-block size-1.5 rounded-full", testing && "animate-pulse", !last && "border border-text-tertiary")}
        style={last ? { background: TIER_COLOR[tier(last.mbps)] } : undefined}
      />
      {last ? formatSpeed(last.mbps) : noFile ? "—" : ""}
    </span>
  );
}
