import { errorText } from "../errorText";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { assertPhotosFree } from "../photoLocks";
import { listenSafe } from "../tauriListen";
import { open as pickDirDialog } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bird,
  CheckCircle2,
  ChevronRight,
  Clapperboard,
  Copy,
  Download,
  FileText,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  HardDrive,
  House,
  Image,
  Monitor,
  Pencil,
  Server,
  Sparkles,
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
  folderCopyAndVerify,
  folderCreate,
  folderDeletePermanently,
  folderFileCount,
  folderMoveCancel,
  folderMovePreflight,
  folderMoveSameVolume,
  folderRemoveVerifiedSources,
  folderRename,
  folderRoots,
  folderTrash,
  listFolders,
  reveal,
  superpickyFolderStatus,
  type CardInfo,
  type ConflictPolicy,
  type ExportKind,
  type FolderConflictStrategy,
  type FolderCopyVerifyReport,
  type FolderKind,
  type FolderMovePreflight,
  type FolderMoveProgress,
  type FolderNode,
  type VerifiedEntry,
} from "../api";
import { formatBytes } from "../ingest";
import {
  driveRootOf,
  formatSpeed,
  initDrives,
  isSlow,
  LIST_SLOW_MBPS,
  registerRoots,
  tier,
  useDrive,
  useFolderSpeed,
  within,
} from "../drives";
import { folderCacheState, requestFolderCache, useFolderCache } from "../folderCache";
import { useSettings } from "../settings";
import { isPathUnderRunningSuperPicky } from "../superpickyRunner";
import {
  addFavorite,
  isFavorite,
  moveFavorite,
  removeFavorite,
  renameFavoritePrefix,
  replacePathPrefix,
  useFavorites,
} from "../favorites";
import { flushMarks } from "../marks";
import { renameRecentPrefix } from "../recent";
import { removeRecursivePrefix, renameRecursivePrefix } from "../recursivePrefs";
import {
  isFolderCompleted,
  removeCompletedPrefix,
  renameCompletedPrefix,
  toggleFolderCompleted,
  useCompletedFolders,
} from "../completedFolders";
import { resolveStagingDir } from "../sendto";
import { Button, ContextMenu, ErrorBanner, ICON } from "../ui";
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
export const FOLDER_DRAG_MIME = "application/x-birdsville-folder";

export interface FolderPanelProps {
  /** Show hidden folders (setting). */
  showHidden: boolean;
  /** Measure and show drive speeds (setting). */
  driveSpeed: boolean;
  /** The folder shown in the grid; highlighted and revealed in the tree. */
  current: string | null;
  /** Bumped after photo move/copy/delete so expanded folders refresh counts. */
  treeVersion?: number;
  /** Detected camera/drone storage cards. */
  cards?: CardInfo[];
  onIngestCard?: (path: string) => void;
  onEjectCard?: (path: string) => void;
  onOpen: (path: string) => void;
  onFolderRenamed?: (oldPath: string, newPath: string) => void;
  onFolderDeleted?: (deletedPath: string) => void;
  onDropPhotos?: (indices: number[], dest: string, mode: "move" | "copy") => void;
  onRunSuperPicky?: (path: string) => void;
  onRunAesthetics?: (path: string) => void;
  /** 显示「已美学打分」标记。Show the "aesthetics scored" badge on folders. */
  showAesthetics?: boolean;
  /** 当前正在选片的文件夹（非空时禁用该目录及子目录的导出入口）。Currently culling folder (disables export entries under it). */
  spRunningDir?: string | null;
  /** 引擎是否支持导出报告（capabilities 含 "report"）。Whether the engine supports report export. */
  canExportReport?: boolean;
  /** 引擎是否支持导出 eBird 清单（capabilities 含 "export-ebird"）。Whether the engine supports eBird export. */
  canExportEbird?: boolean;
  /** 打开导出报告或 eBird 对话框。Open the report or eBird export dialog. */
  onExport?: (kind: ExportKind, dir: string) => void;
  /** Optional widget docked at the very top (e.g. Lightroom-style Navigator). */
  topSlot?: React.ReactNode;
  /** Optional collapsible Collections section rendered right below the navigator. */
  collectionsSlot?: React.ReactNode;
}

type FolderDialog =
  | { kind: "new"; parent: string }
  | { kind: "rename"; path: string; currentName: string; batches: string[] }
  | { kind: "trash"; path: string; name: string; batches: string[] }
  | {
      kind: "permDelete";
      path: string;
      name: string;
      fileCount: number;
      error: string;
      movedTo?: string;
      destParent?: string;
      verified?: VerifiedEntry[];
      skippedFiles?: number;
    }
  | { kind: "moveConfirm"; preflight: FolderMovePreflight; destParent: string; batches: string[]; strategy: FolderConflictStrategy; filePolicy: ConflictPolicy }
  | { kind: "moveProgress"; src: string; dest: string; destParent: string; progress: FolderMoveProgress | null; cancelling: boolean }
  | { kind: "moveVerifyDelete"; report: FolderCopyVerifyReport; destParent: string }
  | { kind: "moveMergePartial"; src: string; dest: string; movedFiles: number; skippedFiles: number }
  | { kind: "moveError"; message: string };

export function FolderPanel({
  showHidden,
  driveSpeed,
  current,
  treeVersion = 0,
  cards = [],
  onIngestCard,
  onEjectCard,
  onOpen,
  onFolderRenamed,
  onFolderDeleted,
  onDropPhotos,
  onRunSuperPicky,
  onRunAesthetics,
  showAesthetics = false,
  spRunningDir = null,
  canExportReport = false,
  canExportEbird = false,
  onExport,
  topSlot,
  collectionsSlot,
}: FolderPanelProps) {
  const { t } = useTranslation();
  const settings = useSettings();
  const [roots, setRoots] = useState<FolderNode[]>([]);
  const [children, setChildren] = useState<Map<string, FolderNode[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [onlyUnfinished, setOnlyUnfinished] = useState(false);
  const favorites = useFavorites();
  const completedFolders = useCompletedFolders();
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
  // 当前右键文件夹是否直接含 .superpicky/report.db（查询中为 false，不显示导出项）。
  // Whether the context-menu folder directly holds .superpicky/report.db (false while probing).
  const [ctxHasReportDb, setCtxHasReportDb] = useState(false);

  const exportEnabled =
    (settings.labReportExport && canExportReport) || (settings.labEbirdExport && canExportEbird);

  useEffect(() => {
    setCtxHasReportDb(false);
    if (!ctx || !exportEnabled) return;
    let stale = false;
    void superpickyFolderStatus(ctx.path)
      .then((st) => {
        if (!stale) setCtxHasReportDb(st.hasReportDb);
      })
      .catch(() => {
        if (!stale) setCtxHasReportDb(false);
      });
    return () => {
      stale = true;
    };
  }, [ctx, exportEnabled]);
  const [dialog, setDialog] = useState<FolderDialog | null>(null);
  const [inputVal, setInputVal] = useState("");
  const [opErr, setOpErr] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<{ path: string; copy: boolean } | null>(null);
  const [draggingFolder, setDraggingFolder] = useState<string | null>(null);

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const rootsRef = useRef(roots);
  rootsRef.current = roots;
  const draggingFolderRef = useRef<string | null>(null);
  const hoverExpandTimer = useRef<{ path: string; id: number } | null>(null);

  useEffect(() => {
    const unlisten = listenSafe<FolderMoveProgress>("folder-move-progress", (ev) => {
      setDialog((prev) =>
        prev?.kind === "moveProgress" ? { ...prev, progress: ev.payload } : prev,
      );
    });
    return () => {
      unlisten();
      if (hoverExpandTimer.current) window.clearTimeout(hoverExpandTimer.current.id);
    };
  }, []);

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

  const baseNameOf = (p: string) => {
    const trimmed = p.replace(/[\\/]+$/, "");
    const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    return idx < 0 ? trimmed : trimmed.slice(idx + 1);
  };

  const normPath = (p: string) => p.replace(/[\\/]+$/, "") || "/";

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

  const openMoveFolder = useCallback(async (src: string, destParent: string) => {
    setOpErr(null);
    try {
      const [preflight, ws] = await Promise.all([
        folderMovePreflight(src, destParent),
        resolveStagingDir().catch(() => ""),
      ]);
      const batches = ws ? await folderAffectedBatches(ws, src).catch(() => []) : [];
      const strategy: FolderConflictStrategy = !preflight.targetExists
        ? "error"
        : preflight.targetIsDir
          ? "merge"
          : "rename";
      setDialog({ kind: "moveConfirm", preflight, destParent, batches, strategy, filePolicy: "rename" });
    } catch (e) {
      setDialog({ kind: "moveError", message: errorText(e) });
    }
  }, []);

  const pickDestAndMove = async (src: string) => {
    const picked = await pickDirDialog({
      directory: true,
      multiple: false,
      defaultPath: parentDirOf(src),
    });
    if (typeof picked === "string" && picked) {
      void openMoveFolder(src, picked);
    }
  };

  const finalizeFolderMoved = useCallback(
    async (oldPath: string, newPath: string, destParent: string) => {
      renameFavoritePrefix(oldPath, newPath);
      renameRecentPrefix(oldPath, newPath);
      renameRecursivePrefix(oldPath, newPath);
      renameCompletedPrefix(oldPath, newPath);
      setExpanded((prev) => {
        const next = new Set<string>();
        for (const p of prev) {
          const replaced = replacePathPrefix(p, oldPath, newPath);
          next.add(replaced ?? p);
        }
        next.add(destParent);
        return next;
      });
      const oldParent = parentDirOf(oldPath);
      await Promise.all([
        load(oldParent),
        normPath(oldParent) === normPath(destParent) ? Promise.resolve() : load(destParent),
      ]);
      onFolderRenamed?.(oldPath, newPath);
    },
    [load, onFolderRenamed],
  );

  const submitDialog = async () => {
    if (!dialog) return;
    setOpErr(null);
    try {
      const changed =
        dialog.kind === "rename" || dialog.kind === "trash" || dialog.kind === "permDelete"
          ? dialog.path
          : dialog.kind === "moveConfirm"
            ? dialog.preflight.src
            : dialog.kind === "moveVerifyDelete"
              ? dialog.report.src
              : null;
      if (changed !== null) assertPhotosFree([changed]);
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
        renameRecursivePrefix(dialog.path, newPath);
        renameCompletedPrefix(dialog.path, newPath);
        await load(parentDirOf(dialog.path));
        onFolderRenamed?.(dialog.path, newPath);
        setDialog(null);
      } else if (dialog.kind === "trash") {
        await flushMarks();
        try {
          await folderTrash(dialog.path);
          removeFavorite(dialog.path);
          removeRecursivePrefix(dialog.path);
          removeCompletedPrefix(dialog.path);
          await load(parentDirOf(dialog.path));
          onFolderDeleted?.(dialog.path);
          setDialog(null);
        } catch (err) {
          // Never auto-delete permanently: show second confirmation with file count.
          const fileCount = await folderFileCount(dialog.path).catch(() => 0);
          setDialog({ kind: "permDelete", path: dialog.path, name: dialog.name, fileCount, error: errorText(err) });
        }
      } else if (dialog.kind === "permDelete") {
        await flushMarks();
        if (dialog.verified) {
          const res = await folderRemoveVerifiedSources(dialog.path, dialog.verified, true);
          if (res.sourceRemoved && dialog.movedTo && dialog.destParent) {
            await finalizeFolderMoved(dialog.path, dialog.movedTo, dialog.destParent);
            setDialog(null);
          } else {
            const oldParent = parentDirOf(dialog.path);
            if (dialog.destParent) {
              setExpanded((s) => new Set(s).add(dialog.destParent!));
            }
            await Promise.all([
              load(oldParent),
              dialog.destParent && normPath(oldParent) !== normPath(dialog.destParent)
                ? load(dialog.destParent)
                : Promise.resolve(),
            ]);
            setDialog({
              kind: "moveMergePartial",
              src: dialog.path,
              dest: dialog.movedTo ?? dialog.path,
              movedFiles: res.removed,
              skippedFiles: (dialog.skippedFiles ?? 0) + res.changed,
            });
          }
        } else {
          await folderDeletePermanently(dialog.path);
          if (dialog.movedTo && dialog.destParent) {
            await finalizeFolderMoved(dialog.path, dialog.movedTo, dialog.destParent);
          } else {
            removeFavorite(dialog.path);
            removeRecursivePrefix(dialog.path);
            removeCompletedPrefix(dialog.path);
            await load(parentDirOf(dialog.path));
            onFolderDeleted?.(dialog.path);
          }
          setDialog(null);
        }
      } else if (dialog.kind === "moveConfirm") {
        const { preflight, destParent, strategy, filePolicy } = dialog;
        await flushMarks();
        if (preflight.sameVolume) {
          const res = await folderMoveSameVolume(preflight.src, destParent, strategy, filePolicy);
          if (res.sourceRemoved) {
            await finalizeFolderMoved(preflight.src, res.dest, destParent);
            setDialog(null);
          } else {
            const oldParent = parentDirOf(preflight.src);
            setExpanded((s) => new Set(s).add(destParent));
            await Promise.all([
              load(oldParent),
              normPath(oldParent) === normPath(destParent) ? Promise.resolve() : load(destParent),
            ]);
            setDialog({
              kind: "moveMergePartial",
              src: preflight.src,
              dest: res.dest,
              movedFiles: res.movedFiles,
              skippedFiles: res.skippedFiles,
            });
          }
        } else {
          // Cross-volume step 1: copy & verify every file before asking to delete source.
          const plannedDest =
            strategy === "rename" && preflight.suggestedRenameDest
              ? preflight.suggestedRenameDest
              : preflight.dest;
          setDialog({
            kind: "moveProgress",
            src: preflight.src,
            dest: plannedDest,
            destParent,
            progress: null,
            cancelling: false,
          });
          try {
            const report = await folderCopyAndVerify(preflight.src, destParent, strategy, filePolicy);
            setExpanded((s) => new Set(s).add(destParent));
            await load(destParent);
            setDialog({ kind: "moveVerifyDelete", report, destParent });
          } catch (err) {
            setDialog({ kind: "moveError", message: errorText(err) });
          }
        }
      } else if (dialog.kind === "moveVerifyDelete") {
        // Cross-volume step 2: user explicitly confirmed deleting the original source folder.
        const { report, destParent } = dialog;
        await flushMarks();
        let useVerifiedOnly = report.skippedFiles > 0;
        if (!useVerifiedOnly) {
          const currentCount = await folderFileCount(report.src).catch(() => -1);
          if (currentCount !== report.verifiedFiles) {
            useVerifiedOnly = true;
          }
        }
        if (useVerifiedOnly) {
          try {
            const res = await folderRemoveVerifiedSources(report.src, report.verified, false);
            if (res.sourceRemoved) {
              await finalizeFolderMoved(report.src, report.dest, destParent);
              setDialog(null);
            } else {
              const oldParent = parentDirOf(report.src);
              setExpanded((s) => new Set(s).add(destParent));
              await Promise.all([
                load(oldParent),
                normPath(oldParent) === normPath(destParent) ? Promise.resolve() : load(destParent),
              ]);
              setDialog({
                kind: "moveMergePartial",
                src: report.src,
                dest: report.dest,
                movedFiles: res.removed,
                skippedFiles: report.skippedFiles + res.changed,
              });
            }
          } catch (err) {
            setDialog({
              kind: "permDelete",
              path: report.src,
              name: baseNameOf(report.src),
              fileCount: report.verified.length,
              error: errorText(err),
              movedTo: report.dest,
              destParent,
              verified: report.verified,
              skippedFiles: report.skippedFiles,
            });
          }
        } else {
          try {
            await folderTrash(report.src);
            await finalizeFolderMoved(report.src, report.dest, destParent);
            setDialog(null);
          } catch (err) {
            setDialog({
              kind: "permDelete",
              path: report.src,
              name: baseNameOf(report.src),
              fileCount: report.verified.length,
              error: errorText(err),
              movedTo: report.dest,
              destParent,
              verified: report.verified,
              skippedFiles: report.skippedFiles,
            });
          }
        }
      }
    } catch (e) {
      setOpErr(errorText(e));
    }
  };

  const clearHoverExpand = useCallback(() => {
    if (hoverExpandTimer.current) {
      window.clearTimeout(hoverExpandTimer.current.id);
      hoverExpandTimer.current = null;
    }
  }, []);

  const scheduleHoverExpand = useCallback(
    (node: FolderNode) => {
      if (!node.hasChildren || expandedRef.current.has(node.path)) {
        clearHoverExpand();
        return;
      }
      if (hoverExpandTimer.current?.path === node.path) return;
      clearHoverExpand();
      const id = window.setTimeout(() => {
        hoverExpandTimer.current = null;
        if (!expandedRef.current.has(node.path)) {
          toggle(node);
        }
      }, 650);
      hoverExpandTimer.current = { path: node.path, id };
    },
    [clearHoverExpand, toggle],
  );

  const canDropFolderOn = useCallback((src: string, dest: string) => {
    const ns = normPath(src);
    const nd = normPath(dest);
    if (ns === nd) return false;
    if (within(nd, ns)) return false;
    if (normPath(parentDirOf(ns)) === nd) return false;
    return true;
  }, []);

  const handleFolderDragStart = useCallback((e: React.DragEvent, path: string) => {
    e.dataTransfer.setData(FOLDER_DRAG_MIME, path);
    e.dataTransfer.effectAllowed = "move";
    draggingFolderRef.current = path;
    setDraggingFolder(path);
  }, []);

  const handleFolderDragEnd = useCallback(() => {
    draggingFolderRef.current = null;
    setDraggingFolder(null);
    setDragTarget(null);
    clearHoverExpand();
  }, [clearHoverExpand]);

  const handleDragOver = useCallback(
    (e: React.DragEvent, path: string, node?: FolderNode) => {
      const types = e.dataTransfer.types;
      if (types.includes(FOLDER_DRAG_MIME)) {
        const src = draggingFolderRef.current;
        if (src && !canDropFolderOn(src, path)) {
          setDragTarget((prev) => (prev?.path === path ? null : prev));
          clearHoverExpand();
          return;
        }
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setDragTarget((prev) => (prev?.path === path && !prev.copy ? prev : { path, copy: false }));
        if (node) scheduleHoverExpand(node);
        return;
      }
      if (!onDropPhotos || !types.includes(DRAG_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = e.altKey ? "copy" : "move";
      setDragTarget((prev) => (prev?.path === path && prev.copy === e.altKey ? prev : { path, copy: e.altKey }));
      if (node) scheduleHoverExpand(node);
    },
    [onDropPhotos, canDropFolderOn, clearHoverExpand, scheduleHoverExpand],
  );

  const handleDragLeave = useCallback(
    (path: string) => {
      setDragTarget((prev) => (prev?.path === path ? null : prev));
      if (hoverExpandTimer.current?.path === path) clearHoverExpand();
    },
    [clearHoverExpand],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent, path: string) => {
      setDragTarget(null);
      clearHoverExpand();
      const folderSrc = e.dataTransfer.getData(FOLDER_DRAG_MIME) || draggingFolderRef.current;
      if (folderSrc && e.dataTransfer.types.includes(FOLDER_DRAG_MIME)) {
        e.preventDefault();
        draggingFolderRef.current = null;
        setDraggingFolder(null);
        if (canDropFolderOn(folderSrc, path)) {
          void openMoveFolder(folderSrc, path);
        }
        return;
      }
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
    [onDropPhotos, canDropFolderOn, clearHoverExpand, openMoveFolder],
  );

  // One folder can appear twice (Pictures under the system disk and under the
  // home folder), so rows are keyed by their position in the tree.
  const rows: { key: string; node: FolderNode; depth: number }[] = [];
  const walk = (nodes: FolderNode[], depth: number, parent: string) => {
    for (const node of nodes) {
      if (onlyUnfinished && depth > 0 && completedFolders.has(normPath(node.path))) {
        continue;
      }
      const key = `${parent}\u0000${node.path}`;
      rows.push({ key, node, depth });
      if (expanded.has(node.path) && depth < 64) walk(children.get(node.path) ?? [], depth + 1, key);
    }
  };
  walk(roots, 0, "");

  const visibleFavorites = onlyUnfinished
    ? favorites.filter((fav) => !completedFolders.has(normPath(fav.path)))
    : favorites;

  return (
    <div className="flex h-full flex-col">
      {topSlot && <div className="shrink-0 px-2.5 pt-2.5">{topSlot}</div>}
      {collectionsSlot}
      {visibleFavorites.length > 0 && (
        <div className="shrink-0 border-b border-border-color pb-1.5">
          <div className="px-3 pt-2.5 pb-1 text-xs font-semibold tracking-wide text-text-tertiary">
            {t("favorites.title")}
          </div>
          <div className="flex flex-col gap-0.5 px-1.5">
            {favorites.map((fav, i) => {
              if (onlyUnfinished && completedFolders.has(normPath(fav.path))) return null;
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
                  <Star size={ICON.sm} className="shrink-0 fill-star text-star" />
                  <span className="min-w-0 flex-1 truncate">{fav.name}</span>
                  {dropping ? (
                    <span className="shrink-0 text-2xs font-medium text-select">
                      {dragTarget.copy ? t("fileops.dropCopy") : t("fileops.dropMove")}
                    </span>
                  ) : completedFolders.has(normPath(fav.path)) ? (
                    <CheckCircle2 size={ICON.sm} className="shrink-0 text-success" aria-label={t("folders.doneBadge")} />
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {cards.length > 0 && (
        <div className="shrink-0 border-b border-border-color pb-2">
          <div className="px-3 pt-3 pb-1 text-xs font-semibold tracking-wide text-text-tertiary">
            {t("ingest.cardsTitle")}
          </div>
          <div className="flex flex-col gap-1 px-1.5">
            {cards.map((card) => {
              const used = Math.max(0, card.totalBytes - card.freeBytes);
              const cap =
                card.totalBytes > 0
                  ? `${formatBytes(used)} / ${formatBytes(card.totalBytes)}`
                  : card.markers.join(" · ");
              return (
                <div
                  key={card.path}
                  title={card.path}
                  className="flex flex-col gap-1 rounded-md bg-surface/60 px-2 py-1.5 text-sm"
                >
                  <div className="flex items-center gap-1.5">
                    <HardDrive size={ICON.sm} className="shrink-0 text-select" />
                    <span className="min-w-0 flex-1 truncate font-medium text-text-primary">{card.name}</span>
                  </div>
                  <div className="flex items-center justify-between gap-1 text-xs text-text-tertiary">
                    <span className="truncate">{cap}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      {onIngestCard && (
                        <button
                          type="button"
                          onClick={() => onIngestCard(card.path)}
                          className="rounded bg-select/20 px-1.5 py-0.5 text-xs font-medium text-select hover:bg-select/30"
                        >
                          {t("ingest.importBtn")}
                        </button>
                      )}
                      {onEjectCard && (
                        <button
                          type="button"
                          onClick={() => onEjectCard(card.path)}
                          className="rounded px-1.5 py-0.5 text-xs text-text-secondary hover:bg-card-active hover:text-text-primary"
                        >
                          {t("ingest.ejectBtn")}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-1.5">
        <span className="text-xs font-semibold tracking-wide text-text-tertiary">{t("folders.title")}</span>
        <button
          type="button"
          aria-pressed={onlyUnfinished}
          onClick={() => setOnlyUnfinished((v) => !v)}
          className={clsx(
            "rounded-full px-2 py-0.5 text-xs font-medium transition-colors",
            onlyUnfinished
              ? "bg-select/20 text-select hover:bg-select/30"
              : "text-text-tertiary hover:bg-surface hover:text-text-primary",
          )}
        >
          {t("folders.onlyUnfinished")}
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" role="tree" aria-label={t("folders.title")}>
        {rows.map(({ key, node, depth }) => {
          const movable = depth > 0 && !node.kind;
          return (
            <FolderRow
              key={key}
              node={node}
              depth={depth}
              open={expanded.has(node.path)}
              active={node.path === current}
              noKids={children.get(node.path)?.length === 0}
              speed={driveSpeed && depth === 0 && isDrive(node)}
              cacheMark={depth > 0 && !node.kind}
              showAesthetics={showAesthetics}
              movable={movable}
              dragging={draggingFolder === node.path}
              completed={completedFolders.has(normPath(node.path))}
              dropHint={dragTarget?.path === node.path ? (dragTarget.copy ? "copy" : "move") : null}
              onToggle={toggle}
              onOpen={onOpen}
              onContext={(x, y) => {
                const name = node.kind && TRANSLATED.has(node.kind) ? t(`folders.${node.kind}`) : node.name;
                setCtx({ x, y, path: node.path, name, isRoot: depth === 0 || isDrive(node) || !!node.kind });
              }}
              onDragStart={movable ? (e) => handleFolderDragStart(e, node.path) : undefined}
              onDragEnd={movable ? handleFolderDragEnd : undefined}
              onDragOver={(e) => handleDragOver(e, node.path, node)}
              onDragLeave={() => handleDragLeave(node.path)}
              onDrop={(e) => handleDrop(e, node.path)}
            />
          );
        })}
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
              <MenuBtn
                icon={CheckCircle2}
                label={isFolderCompleted(ctx.path) ? t("folders.unmarkDone") : t("folders.markDone")}
                onClick={() => {
                  toggleFolderCompleted(ctx.path);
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
                    icon={CheckCircle2}
                    label={isFolderCompleted(ctx.path) ? t("folders.unmarkDone") : t("folders.markDone")}
                    onClick={() => {
                      toggleFolderCompleted(ctx.path);
                      setCtx(null);
                    }}
                  />
                  <MenuBtn
                    icon={FolderInput}
                    label={t("fileops.moveFolder")}
                    onClick={() => {
                      const { path } = ctx;
                      setCtx(null);
                      void pickDestAndMove(path);
                    }}
                  />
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
          {onRunSuperPicky && (
            <MenuBtn
              icon={Sparkles}
              label={t("spRun.folderMenu")}
              onClick={() => {
                const target = ctx.path;
                setCtx(null);
                onRunSuperPicky(target);
              }}
            />
          )}
          {onExport && ctxHasReportDb && settings.labReportExport && canExportReport && (
            <MenuBtn
              icon={FileText}
              label={t("spRun.exportReport")}
              disabled={isPathUnderRunningSuperPicky(ctx.path, spRunningDir)}
              title={isPathUnderRunningSuperPicky(ctx.path, spRunningDir) ? t("export.exportBusy") : undefined}
              onClick={() => {
                const target = ctx.path;
                setCtx(null);
                onExport("report", target);
              }}
            />
          )}
          {onExport && ctxHasReportDb && settings.labEbirdExport && canExportEbird && (
            <MenuBtn
              icon={Download}
              label={t("spRun.exportEbird")}
              disabled={isPathUnderRunningSuperPicky(ctx.path, spRunningDir)}
              title={isPathUnderRunningSuperPicky(ctx.path, spRunningDir) ? t("export.exportBusy") : undefined}
              onClick={() => {
                const target = ctx.path;
                setCtx(null);
                onExport("ebird", target);
              }}
            />
          )}
          {onRunAesthetics && (
            <MenuBtn
              icon={Sparkles}
              label={t("aesthetics.folderMenu")}
              onClick={() => {
                const target = ctx.path;
                setCtx(null);
                onRunAesthetics(target);
              }}
            />
          )}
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
                  : dialog.kind === "moveConfirm"
                    ? dialog.preflight.sameVolume
                      ? t("fileops.moveFolderTitle")
                      : t("fileops.moveFolderCrossTitle")
                    : dialog.kind === "moveProgress"
                      ? t("fileops.moveFolderCrossTitle")
                      : dialog.kind === "moveVerifyDelete"
                        ? t("fileops.moveFolderVerifyTitle")
                        : dialog.kind === "moveMergePartial"
                          ? t("fileops.moveMergePartialTitle")
                          : dialog.kind === "moveError"
                            ? t("fileops.moveFolderFailedTitle")
                            : t("fileops.permTitle")
          }
          onClose={() => {
            if (dialog.kind === "moveProgress") return;
            setDialog(null);
          }}
          widthClass={
            dialog.kind === "moveConfirm" || dialog.kind === "moveProgress" || dialog.kind === "moveVerifyDelete"
              ? "max-w-lg"
              : "max-w-md"
          }
        >
          <div className="flex flex-col gap-3 text-sm">
            {(dialog.kind === "rename" || dialog.kind === "trash" || dialog.kind === "moveConfirm") && dialog.batches.length > 0 && (
              <div className="flex items-start gap-2 rounded-md bg-warning/15 p-2.5 text-xs text-warning">
                <AlertTriangle size={ICON.sm} className="mt-0.5 shrink-0" />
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

            {dialog.kind === "moveConfirm" && (
              <div className="flex flex-col gap-2.5">
                <div className="flex flex-col gap-1.5 rounded-md border border-border-color bg-bg-primary/60 p-2.5 text-xs">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-text-tertiary">{t("fileops.moveFrom")}</span>
                    <span className="break-all font-mono text-text-primary">{dialog.preflight.src}</span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-text-tertiary">{t("fileops.moveTo")}</span>
                    <span className="break-all font-mono text-text-primary">
                      {dialog.strategy === "rename" && dialog.preflight.suggestedRenameDest
                        ? dialog.preflight.suggestedRenameDest
                        : dialog.preflight.dest}
                    </span>
                  </div>
                </div>
                <p className="m-0 text-xs text-text-secondary">
                  {t("fileops.moveFolderStats", {
                    files: dialog.preflight.fileCount.toLocaleString(),
                    dirs: dialog.preflight.dirCount.toLocaleString(),
                    size: formatBytes(dialog.preflight.totalBytes),
                  })}
                </p>

                {dialog.preflight.targetExists && (
                  <div className="flex flex-col gap-2 rounded-md border border-warning/35 bg-warning/10 p-2.5 text-xs">
                    <div className="flex items-start gap-2 font-medium text-warning">
                      <AlertTriangle size={ICON.sm} className="mt-0.5 shrink-0" />
                      <span>
                        {dialog.preflight.targetIsDir
                          ? t("fileops.conflictExistsDir", { count: dialog.preflight.targetFileCount.toLocaleString() })
                          : t("fileops.conflictExistsFile")}
                      </span>
                    </div>

                    <div className="flex flex-col gap-1.5 pl-1 text-text-primary">
                      {dialog.preflight.targetIsDir && (
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="radio"
                            name="folder-conflict"
                            className="mt-0.5"
                            checked={dialog.strategy === "merge"}
                            onChange={() =>
                              setDialog((prev) =>
                                prev?.kind === "moveConfirm" ? { ...prev, strategy: "merge" } : prev,
                              )
                            }
                          />
                          <span className="flex flex-col gap-0.5">
                            <span className="font-medium">{t("fileops.conflictMerge")}</span>
                            <span className="text-xs text-text-secondary">{t("fileops.conflictMergeDesc")}</span>
                          </span>
                        </label>
                      )}

                      {dialog.strategy === "merge" && dialog.preflight.targetIsDir && (
                        <div className="ml-5 flex flex-col gap-1 rounded border border-border-color bg-bg-primary/70 p-2 text-xs text-text-secondary">
                          <span className="font-medium text-text-primary">{t("fileops.conflictMergeFilePolicy")}</span>
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="radio"
                              name="merge-file-policy"
                              checked={dialog.filePolicy === "rename"}
                              onChange={() =>
                                setDialog((prev) =>
                                  prev?.kind === "moveConfirm" ? { ...prev, filePolicy: "rename" } : prev,
                                )
                              }
                            />
                            <span>{t("fileops.conflictMergeRenameFiles")}</span>
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="radio"
                              name="merge-file-policy"
                              checked={dialog.filePolicy === "skip"}
                              onChange={() =>
                                setDialog((prev) =>
                                  prev?.kind === "moveConfirm" ? { ...prev, filePolicy: "skip" } : prev,
                                )
                              }
                            />
                            <span>{t("fileops.conflictMergeSkipFiles")}</span>
                          </label>
                        </div>
                      )}

                      {dialog.preflight.suggestedRenameDest && (
                        <label className="flex cursor-pointer items-start gap-2">
                          <input
                            type="radio"
                            name="folder-conflict"
                            className="mt-0.5"
                            checked={dialog.strategy === "rename"}
                            onChange={() =>
                              setDialog((prev) =>
                                prev?.kind === "moveConfirm" ? { ...prev, strategy: "rename" } : prev,
                              )
                            }
                          />
                          <span className="flex flex-col gap-0.5">
                            <span className="font-medium">
                              {t("fileops.conflictRenameFolder", {
                                name: baseNameOf(dialog.preflight.suggestedRenameDest),
                              })}
                            </span>
                            <span className="text-xs text-text-secondary">
                              {t("fileops.conflictRenameFolderDesc")}
                            </span>
                          </span>
                        </label>
                      )}

                      <label className="flex cursor-pointer items-start gap-2">
                        <input
                          type="radio"
                          name="folder-conflict"
                          className="mt-0.5"
                          checked={dialog.strategy === "replace"}
                          onChange={() =>
                            setDialog((prev) =>
                              prev?.kind === "moveConfirm" ? { ...prev, strategy: "replace" } : prev,
                            )
                          }
                        />
                        <span className="flex flex-col gap-0.5">
                          <span className="font-medium text-danger">{t("fileops.conflictReplace")}</span>
                          <span className="text-xs text-text-secondary">
                            {t("fileops.conflictReplaceDesc")}
                          </span>
                        </span>
                      </label>
                    </div>
                  </div>
                )}

                {dialog.preflight.sameVolume ? (
                  <p className="m-0 text-xs leading-relaxed text-text-tertiary">{t("fileops.moveFolderSameNote")}</p>
                ) : (
                  <div className="flex items-start gap-2 rounded-md bg-select/15 p-2.5 text-xs text-text-primary">
                    <AlertTriangle size={ICON.sm} className="mt-0.5 shrink-0 text-select" />
                    <span className="leading-relaxed">{t("fileops.moveFolderCrossNote")}</span>
                  </div>
                )}
              </div>
            )}

            {dialog.kind === "moveProgress" && (() => {
              const p = dialog.progress;
              const pct = p
                ? p.bytesTotal > 0
                  ? Math.min(100, Math.round((p.bytesDone / p.bytesTotal) * 100))
                  : p.filesTotal > 0
                    ? Math.min(100, Math.round((p.filesDone / p.filesTotal) * 100))
                    : 100
                : 0;
              return (
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between text-xs text-text-secondary">
                    <span>
                      {p?.phase === "verifying" ? t("ingest.phaseVerifying") : t("ingest.phaseCopying")}
                      {p ? ` · ${p.filesDone} / ${p.filesTotal}` : "…"}
                    </span>
                    <span className="tabular">
                      {p ? `${formatBytes(p.bytesDone)} / ${formatBytes(p.bytesTotal)} (${pct}%)` : "0%"}
                    </span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-bg-primary">
                    <div
                      className="h-full rounded-full bg-select transition-all duration-150"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  {p?.currentFile && (
                    <div className="truncate font-mono text-xs text-text-tertiary" title={p.currentFile}>
                      {p.currentFile}
                    </div>
                  )}
                  <p className="m-0 text-xs text-text-tertiary">{t("fileops.moveProgressSafeNote")}</p>
                </div>
              );
            })()}

            {dialog.kind === "moveVerifyDelete" && (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-start gap-2 rounded-md bg-success/15 p-2.5 text-xs text-success">
                  <CheckCircle2 size={ICON.md} className="mt-0.5 shrink-0" />
                  <div className="flex flex-col gap-0.5">
                    <span className="font-semibold">{t("fileops.moveVerifiedTitle")}</span>
                    <span>
                      {t("fileops.moveVerifiedBody", {
                        files: dialog.report.verifiedFiles.toLocaleString(),
                        dirs: dialog.report.verifiedDirs.toLocaleString(),
                        size: formatBytes(dialog.report.totalBytes),
                      })}
                    </span>
                  </div>
                </div>
                <div className="flex flex-col gap-1.5 rounded-md border border-border-color bg-bg-primary/60 p-2.5 text-xs">
                  <div className="flex flex-col gap-0.5">
                    <span className="text-text-tertiary">{t("fileops.moveNewCopy")}</span>
                    <span className="break-all font-mono text-text-primary">{dialog.report.dest}</span>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <span className="text-text-tertiary">{t("fileops.moveOldSource")}</span>
                    <span className="break-all font-mono text-text-primary">{dialog.report.src}</span>
                  </div>
                </div>
                {dialog.report.skippedFiles > 0 && (
                  <div className="flex items-start gap-2 rounded-md bg-warning/15 p-2.5 text-xs text-warning">
                    <AlertTriangle size={ICON.sm} className="mt-0.5 shrink-0" />
                    <span>
                      {t("fileops.moveVerifiedSkippedWarn", { count: dialog.report.skippedFiles.toLocaleString() })}
                    </span>
                  </div>
                )}
                <p className="m-0 text-xs leading-relaxed text-text-secondary">
                  {t("fileops.moveDeleteSourceAsk")}
                </p>
              </div>
            )}

            {dialog.kind === "moveMergePartial" && (
              <div className="flex flex-col gap-2 text-xs text-text-secondary">
                <p className="m-0 text-text-primary">
                  {t("fileops.moveMergePartialBody", {
                    moved: dialog.movedFiles.toLocaleString(),
                    skipped: dialog.skippedFiles.toLocaleString(),
                  })}
                </p>
                <div className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-primary/60 p-2">
                  <span className="text-text-tertiary">{t("fileops.moveOldSource")}</span>
                  <span className="break-all font-mono text-text-primary">{dialog.src}</span>
                </div>
              </div>
            )}

            {dialog.kind === "moveError" && <ErrorBanner message={dialog.message} />}

            {dialog.kind === "permDelete" && (() => {
              const warnText = dialog.verified
                ? t("fileops.permVerifiedWarn", {
                    verified: dialog.verified.length,
                    skipped: dialog.skippedFiles ?? 0,
                  })
                : t("fileops.permFolderWarn", { name: dialog.name, count: dialog.fileCount });
              return (
                <ErrorBanner copyText={`${warnText}\n${dialog.error}`}>
                  <div className="flex flex-col gap-1">
                    <span className="font-semibold">{warnText}</span>
                    <span className="text-xs opacity-80">{dialog.error}</span>
                  </div>
                </ErrorBanner>
              );
            })()}

            {opErr && <ErrorBanner compact message={opErr} />}

            <div className="flex justify-end gap-2 pt-1">
              {dialog.kind === "moveProgress" ? (
                <Button
                  variant="ghost"
                  disabled={dialog.cancelling}
                  onClick={() => {
                    setDialog((prev) => (prev?.kind === "moveProgress" ? { ...prev, cancelling: true } : prev));
                    void folderMoveCancel();
                  }}
                >
                  {t("batches.cancel")}
                </Button>
              ) : dialog.kind === "moveError" || dialog.kind === "moveMergePartial" ? (
                <Button variant="primary" onClick={() => setDialog(null)}>
                  {t("batches.close")}
                </Button>
              ) : dialog.kind === "moveVerifyDelete" ? (
                <>
                  <Button variant="secondary" onClick={() => setDialog(null)}>
                    {t("fileops.moveKeepSource")}
                  </Button>
                  <Button variant="primary" icon={Trash2} onClick={() => void submitDialog()}>
                    {t("fileops.moveDeleteSource")}
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" onClick={() => setDialog(null)}>
                    {t("batches.cancel")}
                  </Button>
                  <Button
                    variant="primary"
                    disabled={(dialog.kind === "new" || dialog.kind === "rename") && !inputVal.trim()}
                    onClick={() => void submitDialog()}
                  >
                    {dialog.kind === "permDelete"
                      ? t("fileops.confirmPermDelete")
                      : dialog.kind === "moveConfirm"
                        ? dialog.preflight.sameVolume
                          ? t("fileops.confirmMove")
                          : t("fileops.startCopyVerify")
                        : t("fileops.confirm")}
                  </Button>
                </>
              )}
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

interface RowProps {
  /** Show the disk-cache mark (folders, not drives or standard places). */
  cacheMark: boolean;
  node: FolderNode;
  depth: number;
  open: boolean;
  active: boolean;
  noKids: boolean;
  showAesthetics: boolean;
  speed: boolean;
  movable: boolean;
  dragging: boolean;
  completed: boolean;
  dropHint: "move" | "copy" | null;
  onToggle: (n: FolderNode) => void;
  onOpen: (path: string) => void;
  onContext: (x: number, y: number) => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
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
  showAesthetics,
  speed,
  cacheMark,
  movable,
  dragging,
  completed,
  dropHint,
  onToggle,
  onOpen,
  onContext,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
}: RowProps) {
  const { t } = useTranslation();
  const hasKids = node.hasChildren && !noKids;
  const Icon = node.kind ? KIND_ICONS[node.kind] : open ? FolderOpen : Folder;
  const name = node.kind && TRANSLATED.has(node.kind) ? t(`folders.${node.kind}`) : node.name;
  const count = node.imageCount > 0 ? `${node.imageCount.toLocaleString()}${node.countCapped ? "+" : ""}` : "";
  const folderClass = useFolderSpeed(cacheMark ? node.path : null);
  const slow = folderClass === "slow";
  const cacheInfo = useFolderCache(slow ? node.path : null);
  useEffect(() => {
    if (slow) requestFolderCache(node.path);
  }, [slow, node.path]);
  const cacheState = folderCacheState(folderClass, cacheInfo);
  const cacheTip =
    cacheState === "fast"
      ? t("folders.cacheFast")
      : cacheState === "cached"
      ? cacheInfo?.total != null
        ? t("folders.cacheSome", { cached: cacheInfo.cached.toLocaleString(), total: cacheInfo.total.toLocaleString() })
        : t("folders.cacheSomeNoTotal", { cached: cacheInfo?.cached.toLocaleString() })
      : cacheState === "uncached"
        ? t("folders.cacheNone")
        : null;
  return (
    <div
      role="treeitem"
      aria-expanded={hasKids ? open : undefined}
      aria-selected={active}
      draggable={movable}
      className={clsx(
        "flex h-7 items-center gap-1.5 rounded-md pr-2 text-sm transition-colors",
        active ? "bg-card-active font-medium text-text-primary" : "text-text-secondary hover:bg-surface hover:text-text-primary",
        dropHint && "ring-2 ring-select bg-select/15 text-text-primary",
        dragging && "opacity-45",
      )}
      style={{ paddingLeft: 4 + depth * 14 }}
      title={cacheTip ? `${node.path}\n${cacheTip}` : node.path}
      onClick={() => onOpen(node.path)}
      onDoubleClick={() => hasKids && onToggle(node)}
      onContextMenu={(e) => {
        e.preventDefault();
        onContext(e.clientX, e.clientY);
      }}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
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
        <ChevronRight size={ICON.sm} className={clsx("transition-transform duration-150", open && "rotate-90")} />
      </button>
      <Icon
        size={ICON.sm}
        // Fast drive: the drive speed dot's blue.
        color={cacheState === "fast" ? TIER_COLOR.blue : undefined}
        className={clsx("shrink-0", cacheState === "cached" && "text-success")}
      />
      <span className={clsx("min-w-0 flex-1 truncate", completed && !active && "text-text-tertiary")}>
        {name}
      </span>
      {dropHint ? (
        <span className="shrink-0 text-2xs font-medium text-select">
          {dropHint === "copy" ? t("fileops.dropCopy") : t("fileops.dropMove")}
        </span>
      ) : (
        <>
          {node.hasSuperpicky && (
            <span title={t("spRun.folderProcessedBadge")} className="inline-flex shrink-0 items-center">
              <Bird size={ICON.sm} className="text-success" aria-label={t("spRun.folderProcessedBadge")} />
            </span>
          )}
          {showAesthetics && node.aestheticsStatus && (
            <span
              title={node.aestheticsStatus === "done" ? t("aesthetics.badgeDone") : t("aesthetics.badgePartial")}
              className="inline-flex shrink-0 items-center"
            >
              <Sparkles
                size={ICON.sm}
                className={node.aestheticsStatus === "done" ? "text-warning" : "text-warning/50"}
                aria-label={node.aestheticsStatus === "done" ? t("aesthetics.badgeDone") : t("aesthetics.badgePartial")}
              />
            </span>
          )}
          {completed && (
            <CheckCircle2
              size={ICON.sm}
              className="shrink-0 text-success"
              aria-label={t("folders.doneBadge")}
            />
          )}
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
