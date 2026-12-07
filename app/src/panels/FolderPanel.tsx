import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronRight,
  Clapperboard,
  Download,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  House,
  Image,
  Monitor,
  Server,
  type LucideIcon,
} from "lucide-react";
import clsx from "clsx";
import { countFolder, driveTouch, drivesStartup, folderRoots, listFolders, type FolderKind, type FolderNode } from "../api";
import { formatSpeed, getDrive, initDrives, tier, useDrive } from "../drives";
import { useAgo } from "../Welcome";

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

interface Props {
  /** Show hidden folders (setting). */
  showHidden: boolean;
  /** Measure and show drive speeds (setting). */
  driveSpeed: boolean;
  /** The folder shown in the grid; highlighted and revealed in the tree. */
  current: string | null;
  onOpen: (path: string) => void;
}

/** True when `path` is `dir` itself or lies inside it. */
function within(path: string, dir: string) {
  if (path === dir) return true;
  const d = dir.endsWith("/") || dir.endsWith("\\") ? dir : dir + (dir.includes("\\") ? "\\" : "/");
  return path.startsWith(d);
}

/** The drive `path` lies on: the longest drive root containing it. */
function rootOf(path: string, roots: FolderNode[]) {
  return roots.filter((r) => isDrive(r) && within(path, r.path)).sort((a, b) => b.path.length - a.path.length)[0];
}

/** Below this a drive's folders are listed by name only (no per-folder reads). */
const SLOW_MBPS = 500;

/** Network shares (until measured otherwise) and drives measured below SLOW_MBPS. */
function isSlow(root: FolderNode | undefined) {
  if (!root) return false;
  const mbps = getDrive(root.path).last?.mbps;
  return mbps !== undefined ? mbps < SLOW_MBPS : root.kind === "network";
}

export function FolderPanel({ showHidden, driveSpeed, current, onOpen }: Props) {
  const { t } = useTranslation();
  const [roots, setRoots] = useState<FolderNode[]>([]);
  const [children, setChildren] = useState<Map<string, FolderNode[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  // Read through a ref so `load` (and the effects using it) don't change with roots.
  const rootsRef = useRef(roots);
  rootsRef.current = roots;

  const load = useCallback(
    async (path: string) => {
      const light = isSlow(rootOf(path, rootsRef.current));
      const kids = await listFolders(path, showHidden, light).catch(() => [] as FolderNode[]);
      setChildren((m) => new Map(m).set(path, kids));
      return kids;
    },
    [showHidden],
  );

  // (Re)list everything open when the hidden-folder setting changes.
  useEffect(() => {
    let live = true;
    void folderRoots(showHidden).then((r) => live && setRoots(r));
    setChildren(new Map());
    for (const path of expandedRef.current) void load(path);
    return () => {
      live = false;
    };
  }, [showHidden, load]);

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
      const r = rootOf(path, roots);
      if (r) void driveTouch(r.path, r.kind!, path);
    },
    [driveSpeed, roots],
  );

  useEffect(() => {
    if (current) touch(current);
  }, [current, touch]);

  // A folder opened on a slow drive was listed without its count: fill it in.
  useEffect(() => {
    if (!current || !isSlow(rootOf(current, rootsRef.current))) return;
    let live = true;
    void countFolder(current, showHidden).then((n) => {
      if (!live) return;
      setChildren((m) => {
        const next = new Map<string, FolderNode[]>();
        for (const [k, list] of m) next.set(k, list.map((c) => (c.path === n.path ? { ...c, ...n, name: c.name, kind: c.kind } : c)));
        return next;
      });
    }).catch(() => {});
    return () => {
      live = false;
    };
  }, [current, showHidden]);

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
    let cancelled = false;
    void (async () => {
      let level: FolderNode[] = roots;
      for (let depth = 0; depth < 32 && !cancelled; depth++) {
        const node: FolderNode | undefined = level.filter((n) => within(current, n.path)).sort((a, b) => b.path.length - a.path.length)[0];
        if (!node || node.path === current) return;
        setExpanded((s) => (s.has(node.path) ? s : new Set(s).add(node.path)));
        level = await load(node.path);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [current, roots, load]);

  // A folder can appear twice (Pictures under the system disk and under the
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
      <div className="px-3 pt-3 pb-1.5 text-xs font-semibold tracking-wide text-text-tertiary">{t("folders.title")}</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" role="tree" aria-label={t("folders.title")}>
        {rows.map(({ key, node, depth }) => (
          <FolderRow
            key={key}
            node={node}
            depth={depth}
            open={expanded.has(node.path)}
            active={node.path === current}
            // Listed light, opened, and nothing inside: drop the guessed arrow.
            noKids={children.get(node.path)?.length === 0}
            speed={driveSpeed && depth === 0 && isDrive(node)}
            onToggle={toggle}
            onOpen={onOpen}
          />
        ))}
      </div>
    </div>
  );
}

interface RowProps {
  node: FolderNode;
  depth: number;
  open: boolean;
  active: boolean;
  /** Known to have no subfolders (overrides a guessed hasChildren). */
  noKids: boolean;
  /** Show the drive-speed badge. */
  speed: boolean;
  onToggle: (n: FolderNode) => void;
  onOpen: (path: string) => void;
}

const FolderRow = memo(function FolderRow({ node, depth, open, active, noKids, speed, onToggle, onOpen }: RowProps) {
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
        "flex h-7 items-center gap-1.5 rounded-md pr-2 text-sm",
        active ? "bg-card-active font-medium text-text-primary" : "text-text-secondary hover:bg-surface hover:text-text-primary",
      )}
      style={{ paddingLeft: 4 + depth * 14 }}
      title={node.path}
      onClick={() => onOpen(node.path)}
      onDoubleClick={() => hasKids && onToggle(node)}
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
      <span className="tabular shrink-0 text-xs text-text-tertiary">{count}</span>
      {speed && <DriveBadge root={node.path} />}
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
