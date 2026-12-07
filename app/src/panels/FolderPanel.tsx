import { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, Folder, FolderOpen, HardDrive } from "lucide-react";
import clsx from "clsx";
import { folderRoots, listFolders, type FolderNode } from "../api";

interface Props {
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

export function FolderPanel({ current, onOpen }: Props) {
  const { t } = useTranslation();
  const [roots, setRoots] = useState<FolderNode[]>([]);
  const [children, setChildren] = useState<Map<string, FolderNode[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  useEffect(() => {
    void folderRoots().then(setRoots);
  }, []);

  const load = useCallback(async (path: string) => {
    const kids = await listFolders(path).catch(() => [] as FolderNode[]);
    setChildren((m) => new Map(m).set(path, kids));
    return kids;
  }, []);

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

  const rows: { node: FolderNode; depth: number; isRoot: boolean }[] = [];
  const walk = (nodes: FolderNode[], depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth, isRoot: depth === 0 });
      if (expanded.has(node.path)) walk(children.get(node.path) ?? [], depth + 1);
    }
  };
  walk(roots, 0);

  return (
    <div className="flex h-full flex-col">
      <div className="px-3 pt-3 pb-1.5 text-xs font-semibold tracking-wide text-text-tertiary">{t("folders.title")}</div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" role="tree" aria-label={t("folders.title")}>
        {rows.map(({ node, depth, isRoot }) => (
          <FolderRow
            key={node.path}
            node={node}
            depth={depth}
            isRoot={isRoot}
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
  isRoot: boolean;
  open: boolean;
  active: boolean;
  onToggle: (n: FolderNode) => void;
  onOpen: (path: string) => void;
}

const FolderRow = memo(function FolderRow({ node, depth, isRoot, open, active, onToggle, onOpen }: RowProps) {
  const Icon = isRoot ? HardDrive : open ? FolderOpen : Folder;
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
      <span className="min-w-0 flex-1 truncate">{node.name}</span>
      <span className="tabular shrink-0 text-xs text-text-tertiary">{count}</span>
    </div>
  );
});
