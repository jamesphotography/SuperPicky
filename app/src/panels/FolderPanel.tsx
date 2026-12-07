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
import { folderRoots, listFolders, type FolderKind, type FolderNode } from "../api";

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

interface Props {
  /** Show hidden folders (setting). */
  showHidden: boolean;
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

export function FolderPanel({ showHidden, current, onOpen }: Props) {
  const { t } = useTranslation();
  const [roots, setRoots] = useState<FolderNode[]>([]);
  const [children, setChildren] = useState<Map<string, FolderNode[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  const load = useCallback(
    async (path: string) => {
      const kids = await listFolders(path, showHidden).catch(() => [] as FolderNode[]);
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

  const toggle = useCallback(
    (node: FolderNode) => {
      setExpanded((s) => {
        const next = new Set(s);
        if (next.has(node.path)) next.delete(node.path);
        else next.add(node.path);
        return next;
      });
      if (!children.has(node.path)) void load(node.path);
    },
    [children, load],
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
  onToggle: (n: FolderNode) => void;
  onOpen: (path: string) => void;
}

const FolderRow = memo(function FolderRow({ node, depth, open, active, onToggle, onOpen }: RowProps) {
  const { t } = useTranslation();
  const Icon = node.kind ? KIND_ICONS[node.kind] : open ? FolderOpen : Folder;
  const name = node.kind && TRANSLATED.has(node.kind) ? t(`folders.${node.kind}`) : node.name;
  const count = node.imageCount > 0 ? `${node.imageCount.toLocaleString()}${node.countCapped ? "+" : ""}` : "";
  return (
    <div
      role="treeitem"
      aria-expanded={node.hasChildren ? open : undefined}
      aria-selected={active}
      className={clsx(
        "flex h-7 items-center gap-1.5 rounded-md pr-2 text-sm",
        active ? "bg-card-active font-medium text-text-primary" : "text-text-secondary hover:bg-surface hover:text-text-primary",
      )}
      style={{ paddingLeft: 4 + depth * 14 }}
      title={node.path}
      onClick={() => onOpen(node.path)}
      onDoubleClick={() => node.hasChildren && onToggle(node)}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={open ? "collapse" : "expand"}
        className={clsx("flex h-5 w-4 shrink-0 items-center justify-center text-text-tertiary", !node.hasChildren && "invisible")}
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
    </div>
  );
});
