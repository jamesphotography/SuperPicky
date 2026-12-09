import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronDown, ChevronRight, Pencil, RotateCcw, Ban } from "lucide-react";
import clsx from "clsx";
import { Button, ErrorBanner, SegmentedControl } from "../ui";
import type { Language } from "../i18n";
import * as Sel from "../selection";
import { SpeciesPicker } from "./SpeciesPicker";
import { BirdThumb } from "./statsShared";
import {
  confFilterMatches,
  decisionAction,
  groupLabel,
  groupKind,
  nextIndex,
  shouldHandleKey,
  removeGroup,
  removePhotos,
  type ConfFilter,
} from "./confirmQueue";
import {
  formatShotDate,
  speciesName,
  statsChanged,
  statsDecideGroup,
  statsDecidePhotos,
  statsExcluded,
  statsGroupPhotos,
  statsPending,
  statsSpeciesInfo,
  statsThumbsWanted,
  type Decision,
  type PendingGroup,
  type PhotoBrief,
  type SpeciesInfo,
  statsErrorText,
} from "./statsApi";

type QueueView = "pending" | "changed" | "excluded";
type PickTarget =
  | { kind: "group"; group: PendingGroup }
  | { kind: "photos"; ids: number[] }
  | { kind: "listPhoto"; photo: PhotoBrief; from: "changed" | "excluded" };

const IS_MAC = navigator.userAgent.includes("Mac");
const GROUP_PAGE = 50;
const PHOTO_PAGE = 200;

interface Props {
  /** Called after every successful decision so the page can refresh its counts. */
  onChanged: () => void;
  /** An app dialog covers the page: the queue keys stay off. */
  blocked?: boolean;
  /** Whether the queue keys are active (pending view showing) and whether they act on a photo selection, for the shortcut bar. */
  onKeysActive?: (on: boolean, selection: boolean) => void;
  /** Bumped when scanned or confirmed data changed elsewhere (e.g. a scan run from this tab). */
  dataVersion?: number;
}

/** The 待确认 queue: confirm, reassign or exclude SuperPicky's species suggestions. */
export function ConfirmQueue({ onChanged, blocked = false, onKeysActive, dataVersion = 0 }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [view, setView] = useState<QueueView>("pending");
  const [filter, setFilter] = useState<ConfFilter>("all");
  const [groups, setGroups] = useState<PendingGroup[] | null>(null);
  const [changed, setChanged] = useState<PhotoBrief[]>([]);
  const [excluded, setExcluded] = useState<PhotoBrief[]>([]);
  const [limit, setLimit] = useState(GROUP_PAGE);
  const [photoLimit, setPhotoLimit] = useState(PHOTO_PAGE);
  const [listLimit, setListLimit] = useState(PHOTO_PAGE);
  const [cur, setCur] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [photos, setPhotos] = useState<PhotoBrief[] | null>(null);
  const [sel, setSel] = useState<Sel.Selection>(Sel.EMPTY);
  const [listSel, setListSel] = useState<Set<number>>(new Set());
  const [picker, setPicker] = useState<PickTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const groupsSeq = useRef(0);
  const listsSeq = useRef(0);
  const expandedRef = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef(new Map<string, HTMLElement>());

  const loadGroups = useCallback(async () => {
    const mine = ++groupsSeq.current;
    try {
      const r = await statsPending();
      if (live.current && mine === groupsSeq.current) setGroups(r);
    } catch (e) {
      if (live.current) setError(statsErrorText(e, t));
    }
  }, []);

  const loadLists = useCallback(async () => {
    const mine = ++listsSeq.current;
    try {
      const [c, x] = await Promise.all([statsChanged(), statsExcluded()]);
      if (!live.current || mine !== listsSeq.current) return;
      setChanged(c);
      setExcluded(x);
    } catch (e) {
      if (live.current) setError(statsErrorText(e, t));
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void loadGroups();
    void loadLists();
    return () => {
      live.current = false;
    };
  }, [loadGroups, loadLists]);

  // Data changed elsewhere (a scan started from this tab, a reset in the species page): reload,
  // keeping the cursor, filter and expansion where they are still valid.
  const firstVersion = useRef(dataVersion);
  useEffect(() => {
    if (dataVersion === firstVersion.current) return;
    firstVersion.current = dataVersion;
    void loadGroups();
    void loadLists();
    const gid = expandedRef.current;
    if (!gid) return;
    statsGroupPhotos(gid)
      .then((r) => {
        if (!live.current || expandedRef.current !== gid) return;
        setPhotos(r);
        setSel((s) => Sel.prune(s, r.map((p) => p.photoId)));
      })
      .catch(() => {});
  }, [dataVersion, loadGroups, loadLists]);

  // Rows that left the lists drop out of the multi-selection.
  useEffect(() => {
    const present = new Set([...changed, ...excluded].map((p) => p.photoId));
    setListSel((s) => (s.size === 0 || [...s].every((id) => present.has(id)) ? s : new Set([...s].filter((id) => present.has(id)))));
  }, [changed, excluded]);

  const selIds = [...sel.set];
  const visible = (groups ?? []).filter((g) => confFilterMatches(g.avgConf, filter));
  const shown = visible.slice(0, limit);
  const shownPhotos = photos ? photos.slice(0, photoLimit) : [];
  const curGroup = shown[cur] ?? null;
  // Photos picked in the expanded current group: the decision keys act on them, not the whole group.
  const selActive = expandedId !== null && curGroup?.groupId === expandedId && photos !== null && selIds.length > 0;

  const collapse = useCallback(() => {
    expandedRef.current = null;
    setExpandedId(null);
    setPhotos(null);
    setSel(Sel.EMPTY);
    setPhotoLimit(PHOTO_PAGE);
  }, []);

  // Tell the thumbnail workers what is on screen (never an empty list).
  const wantedKey =
    view === "pending"
      ? [...shown.flatMap((g) => g.samplePhotoIds), ...shownPhotos.map((p) => p.photoId)].join(",")
      : (view === "changed" ? changed : excluded)
          .slice(0, listLimit)
          .map((p) => p.photoId)
          .join(",");
  useEffect(() => {
    if (!wantedKey) return;
    void statsThumbsWanted(wantedKey.split(",").map(Number)).catch(() => {});
  }, [wantedKey]);

  // Names of the species the user confirmed for the "SP changed" rows, one lookup for all.
  const [names, setNames] = useState<Map<number, SpeciesInfo>>(new Map());
  const confirmedKey = [...new Set(changed.map((p) => p.confirmedClassId).filter((c): c is number => c !== null))]
    .sort((a, b) => a - b)
    .join(",");
  useEffect(() => {
    if (!confirmedKey) return;
    let stale = false;
    statsSpeciesInfo(confirmedKey.split(",").map(Number))
      .then((r) => !stale && setNames(new Map(r.map((s) => [s.classId, s]))))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [confirmedKey]);

  const afterDecision = useCallback(() => {
    onChanged();
    void loadLists();
  }, [onChanged, loadLists]);

  const decideGroup = async (g: PendingGroup, d: Decision) => {
    const at = (groups ?? []).findIndex((x) => x.groupId === g.groupId);
    const visAt = shown.findIndex((x) => x.groupId === g.groupId);
    setGroups((p) => (p ? removeGroup(p, g.groupId) : p));
    if (expandedId === g.groupId) collapse();
    if (visAt >= 0) setCur(Math.max(0, nextIndex(Math.min(limit, visible.length - 1), visAt)));
    try {
      await statsDecideGroup(g.groupId, d);
      afterDecision();
    } catch (e) {
      setGroups((p) => {
        if (!p || p.some((x) => x.groupId === g.groupId)) return p;
        const next = [...p];
        next.splice(Math.min(Math.max(at, 0), next.length), 0, g);
        return next;
      });
      setError(statsErrorText(e, t));
    }
  };

  const decidePhotos = async (ids: number[], d: Decision) => {
    if (ids.length === 0 || !photos) return;
    const snapshot = photos;
    const gid = expandedRef.current;
    const gone = new Set(ids);
    setPhotos(removePhotos(snapshot, gone));
    setSel(Sel.EMPTY);
    try {
      await statsDecidePhotos(ids, d);
      afterDecision();
      await loadGroups();
    } catch (e) {
      if (expandedRef.current === gid) setPhotos(snapshot);
      setError(statsErrorText(e, t));
    }
  };

  // The group vanished (all photos decided or changed elsewhere): fold the expansion.
  useEffect(() => {
    if (groups && expandedId && !groups.some((g) => g.groupId === expandedId)) collapse();
  }, [groups, expandedId, collapse]);

  useEffect(() => {
    if (shown.length > 0 && (cur < 0 || cur >= shown.length)) setCur(cur < 0 ? 0 : shown.length - 1);
  }, [cur, shown.length]);

  const expand = async (g: PendingGroup) => {
    expandedRef.current = g.groupId;
    setExpandedId(g.groupId);
    setPhotos(null);
    setSel(Sel.EMPTY);
    setPhotoLimit(PHOTO_PAGE);
    try {
      const r = await statsGroupPhotos(g.groupId);
      if (live.current && expandedRef.current === g.groupId) setPhotos(r);
    } catch (e) {
      if (live.current && expandedRef.current === g.groupId) {
        setError(statsErrorText(e, t));
        collapse();
      }
    }
  };

  const toggleExpand = (g: PendingGroup) => (expandedId === g.groupId ? collapse() : void expand(g));

  const decideListPhoto = async (p: PhotoBrief, from: "changed" | "excluded", d: Decision) => {
    const setList = from === "changed" ? setChanged : setExcluded;
    setList((l) => removePhotos(l, new Set([p.photoId])));
    try {
      await statsDecidePhotos([p.photoId], d);
      afterDecision();
      void loadGroups();
    } catch (e) {
      setList((l) => (l.some((x) => x.photoId === p.photoId) ? l : [p, ...l]));
      setError(statsErrorText(e, t));
    }
  };

  const restoreListSelection = async (from: "changed" | "excluded") => {
    const ids = [...listSel];
    if (ids.length === 0) return;
    const setList = from === "changed" ? setChanged : setExcluded;
    const snapshot = from === "changed" ? changed : excluded;
    const gone = new Set(ids);
    setList((l) => removePhotos(l, gone));
    setListSel(new Set());
    try {
      await statsDecidePhotos(ids, { kind: "reset" });
      afterDecision();
      void loadGroups();
    } catch (e) {
      setList((l) => {
        const have = new Set(l.map((x) => x.photoId));
        return [...snapshot.filter((x) => gone.has(x.photoId) && !have.has(x.photoId)), ...l];
      });
      setError(statsErrorText(e, t));
    }
  };

  const onPick = (classId: number) => {
    const target = picker;
    setPicker(null);
    if (!target) return;
    const d: Decision = { kind: "reassign", classId };
    if (target.kind === "group") void decideGroup(target.group, d);
    else if (target.kind === "listPhoto") void decideListPhoto(target.photo, target.from, d);
    else void decidePhotos(target.ids, d);
  };

  // Keyboard: only while nothing text-like has focus; the picker owns its own keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const swallow = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (picker) {
        if (e.key === "Escape" && !e.isComposing) {
          swallow();
          setPicker(null);
        }
        return;
      }
      const target = e.target as HTMLElement;
      const verdict = shouldHandleKey(e, {
        pendingView: view === "pending",
        editable: !!target.closest?.("input, textarea, select, [contenteditable]"),
        targetOk: target === document.body || !!rootRef.current?.contains(target),
        popoverOpen: !!document.querySelector("[data-popover-open]"),
        blocked: blocked || !!document.querySelector('[role="dialog"]:not([data-species-picker]), [role="alertdialog"], [aria-modal="true"]'),
      });
      if (verdict === "pass") return;
      if (verdict === "swallow") {
        swallow();
        return;
      }
      const g = curGroup;
      const key = e.key.toLowerCase();
      if (e.key === "Escape") {
        if (expandedId) {
          swallow();
          collapse();
        }
        return;
      }
      const move = (to: number) => {
        swallow();
        const n = Math.max(0, Math.min(shown.length - 1, to));
        setCur(n);
        rowRefs.current.get(shown[n]?.groupId)?.scrollIntoView({ block: "nearest" });
      };
      if (e.key === "ArrowDown") move(cur + 1);
      else if (e.key === "ArrowUp") move(cur - 1);
      else if (!g) return;
      else if (e.key === "Enter" || key === "x" || key === "r") {
        swallow();
        if (e.key === "Enter") (document.activeElement as HTMLElement | null)?.blur();
        const dk = e.key === "Enter" ? "enter" : key === "x" ? "x" : "r";
        switch (decisionAction(dk, groupKind(g), selActive)) {
          case "acceptGroup":
            void decideGroup(g, { kind: "accept" });
            break;
          case "pickGroup":
            setPicker({ kind: "group", group: g });
            break;
          case "excludeGroup":
            void decideGroup(g, { kind: "exclude" });
            break;
          case "acceptSelected":
            void decidePhotos(selIds, { kind: "accept" });
            break;
          case "pickSelected":
            setPicker({ kind: "photos", ids: selIds });
            break;
          case "excludeSelected":
            void decidePhotos(selIds, { kind: "exclude" });
            break;
          case "none":
            break;
        }
      } else if (e.key === " ") {
        swallow();
        (document.activeElement as HTMLElement | null)?.blur();
        toggleExpand(g);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const clickPhoto = (e: React.MouseEvent, id: number) => {
    const mods = Sel.pickModsOf(e, IS_MAC);
    if (!mods || !photos) return;
    const items = photos.map((p) => p.photoId);
    setSel((s) => (mods.shift ? Sel.range(s, id, items) : mods.meta ? Sel.toggle(s, id, items) : Sel.single(id)));
  };

  const changeView = (v: QueueView) => {
    collapse();
    setListSel(new Set());
    setView(v);
  };

  useEffect(() => {
    onKeysActive?.(view === "pending", view === "pending" && selActive);
  }, [view, selActive, onKeysActive]);

  const counts = { pending: groups?.reduce((n, g) => n + g.count, 0) ?? 0 };
  const viewOptions = [
    { id: "pending" as const, label: t("stats.queue.views.pending") },
    { id: "changed" as const, label: `${t("stats.queue.views.changed")} (${changed.length})` },
    { id: "excluded" as const, label: `${t("stats.queue.views.excluded")} (${excluded.length})` },
  ];
  const filterOptions: { id: ConfFilter; label: string }[] = [
    { id: "all", label: t("stats.queue.filter.all") },
    { id: "lt90", label: "< 0.9" },
    { id: "lt80", label: "< 0.8" },
    { id: "lt60", label: "< 0.6" },
  ];

  return (
    <div ref={rootRef} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl className="w-full max-w-md" value={view} onChange={changeView} options={viewOptions} />
        {view === "pending" && (
          <>
            <SegmentedControl
              className="w-64"
              value={filter}
              onChange={(f) => {
                setFilter(f);
                setCur(0);
                collapse();
              }}
              options={filterOptions}
            />
            <span className="text-sm text-text-secondary">
              {t("stats.queue.summary", { groups: visible.length, photos: counts.pending })}
            </span>
          </>
        )}
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {view === "pending" && (
        <>
          {groups === null && <p className="text-sm text-text-secondary">{t("stats.loading")}</p>}
          {groups !== null && visible.length === 0 && (
            <p className="text-sm text-text-secondary">{t("stats.queue.empty")}</p>
          )}
          <ul className="flex flex-col gap-2">
            {shown.map((g, i) => {
              const label = groupLabel(g, lang);
              const isCur = i === cur;
              const open = g.groupId === expandedId;
              const low = g.avgConf !== null && g.avgConf < 0.8;
              return (
                <li
                  key={g.groupId}
                  ref={(el) => {
                    if (el) rowRefs.current.set(g.groupId, el);
                    else rowRefs.current.delete(g.groupId);
                  }}
                  onMouseDown={() => setCur(i)}
                  className={clsx(
                    "flex flex-col gap-2 rounded-lg bg-bg-secondary p-3",
                    isCur && "ring-1 ring-accent",
                  )}
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <button
                      type="button"
                      onClick={() => toggleExpand(g)}
                      className="flex items-center gap-1 text-text-secondary hover:text-text-primary"
                      aria-label={open ? t("stats.queue.collapse") : t("stats.queue.expand")}
                      title={open ? t("stats.queue.collapse") : t("stats.queue.expand")}
                    >
                      {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </button>
                    <span className="text-xs text-text-secondary" title={g.folder}>
                      {g.folderRel || g.folder}
                    </span>
                    <span className="text-base font-medium">
                      {label.kind === "unknown"
                        ? t("stats.queue.unknown")
                        : label.kind === "unmatched"
                          ? t("stats.queue.unmatched", { name: label.name })
                          : label.name}
                    </span>
                    {label.sub && <span className="text-sm text-text-secondary">{label.sub}</span>}
                    <span className="text-sm tabular-nums">{t("stats.queue.photoCount", { count: g.count })}</span>
                    {g.avgConf !== null && (
                      <span className={clsx("text-sm tabular-nums", low ? "text-star" : "text-text-secondary")}>
                        {t("stats.queue.avgConf", { value: g.avgConf.toFixed(2) })}
                      </span>
                    )}
                    {g.altSpeciesEn && (
                      <span className="text-sm text-text-secondary">{t("stats.queue.alt", { name: g.altSpeciesEn })}</span>
                    )}
                  </div>
                  <div className="flex gap-1.5 overflow-hidden">
                    {g.samplePhotoIds.slice(0, 6).map((id) => (
                      <BirdThumb key={id} id={id} className="h-20 w-30 shrink-0 rounded-sm" />
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {groupKind(g) === "normal" && (
                      <Button size="sm" variant="primary" icon={Check} onClick={() => void decideGroup(g, { kind: "accept" })}>
                        {t("stats.queue.confirmGroup")}
                      </Button>
                    )}
                    <Button size="sm" icon={Pencil} onClick={() => setPicker({ kind: "group", group: g })}>
                      {t("stats.queue.reassign")}
                    </Button>
                    <Button size="sm" icon={Ban} onClick={() => void decideGroup(g, { kind: "exclude" })}>
                      {t("stats.queue.exclude")}
                    </Button>
                  </div>
                  {open && (
                    <div className="flex flex-col gap-2 border-t border-border-color pt-2">
                      {photos === null ? (
                        <p className="text-sm text-text-secondary">{t("stats.loading")}</p>
                      ) : (
                        <>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm text-text-secondary">
                              {t("stats.queue.selected", { count: selIds.length })}
                            </span>
                            {groupKind(g) === "normal" && (
                              <Button
                                size="sm"
                                variant="primary"
                                icon={Check}
                                disabled={selIds.length === 0}
                                onClick={() => void decidePhotos(selIds, { kind: "accept" })}
                              >
                                {t("stats.queue.confirmSelected")}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              icon={Pencil}
                              disabled={selIds.length === 0}
                              onClick={() => setPicker({ kind: "photos", ids: selIds })}
                            >
                              {t("stats.queue.reassignSelected")}
                            </Button>
                            <Button
                              size="sm"
                              icon={Ban}
                              disabled={selIds.length === 0}
                              onClick={() => void decidePhotos(selIds, { kind: "exclude" })}
                            >
                              {t("stats.queue.excludeSelected")}
                            </Button>
                          </div>
                          <div className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-1.5">
                            {shownPhotos.map((p) => (
                              <button
                                key={p.photoId}
                                type="button"
                                onClick={(e) => clickPhoto(e, p.photoId)}
                                className={clsx(
                                  "relative overflow-hidden rounded-sm text-left",
                                  sel.set.has(p.photoId) && "ring-2 ring-select",
                                  !p.present && "opacity-50",
                                )}
                                title={p.stem}
                              >
                                <BirdThumb id={p.photoId} className="aspect-3/2 w-full" />
                                <span className="absolute inset-x-0 bottom-0 flex justify-between bg-black/55 px-1 text-2xs text-white">
                                  <span className="truncate">{p.stem}</span>
                                  {p.spConf !== null && <span className="tabular-nums">{p.spConf.toFixed(2)}</span>}
                                </span>
                              </button>
                            ))}
                          </div>
                          {photos.length > photoLimit && (
                            <Button size="sm" className="self-start" onClick={() => setPhotoLimit((n) => n + PHOTO_PAGE)}>
                              {t("stats.queue.showMore")}
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {visible.length > limit && (
            <Button className="self-start" onClick={() => setLimit((n) => n + GROUP_PAGE)}>
              {t("stats.queue.showMore")}
            </Button>
          )}
        </>
      )}

      {view !== "pending" && (
        <PhotoList
          rows={(view === "changed" ? changed : excluded).slice(0, listLimit)}
          total={(view === "changed" ? changed : excluded).length}
          kind={view}
          names={names}
          selected={listSel}
          onToggle={(id) =>
            setListSel((s) => {
              const n = new Set(s);
              if (!n.delete(id)) n.add(id);
              return n;
            })
          }
          onSelectAll={() => setListSel(new Set((view === "changed" ? changed : excluded).map((p) => p.photoId)))}
          onClearSel={() => setListSel(new Set())}
          onRestoreSelected={() => void restoreListSelection(view)}
          onRestore={(p) => void decideListPhoto(p, view, { kind: "reset" })}
          onReassign={(p) => setPicker({ kind: "listPhoto", photo: p, from: view })}
          onMore={() => setListLimit((n) => n + PHOTO_PAGE)}
        />
      )}

      <SpeciesPicker open={picker !== null} onPick={onPick} onClose={() => setPicker(null)} />
    </div>
  );
}

function PhotoList({
  rows,
  total,
  kind,
  names,
  selected,
  onToggle,
  onSelectAll,
  onClearSel,
  onRestoreSelected,
  onRestore,
  onReassign,
  onMore,
}: {
  rows: PhotoBrief[];
  total: number;
  kind: "changed" | "excluded";
  names: Map<number, SpeciesInfo>;
  selected: ReadonlySet<number>;
  onToggle: (id: number) => void;
  onSelectAll: () => void;
  onClearSel: () => void;
  onRestoreSelected: () => void;
  onRestore: (p: PhotoBrief) => void;
  onReassign: (p: PhotoBrief) => void;
  onMore: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  if (total === 0) {
    return <p className="text-sm text-text-secondary">{t(kind === "changed" ? "stats.queue.emptyChanged" : "stats.queue.emptyExcluded")}</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      {kind === "changed" && <p className="text-sm text-text-secondary">{t("stats.queue.changedHint")}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={selected.size === total ? onClearSel : onSelectAll}>
          {t(selected.size === total ? "stats.queue.selectNone" : "stats.queue.selectAll")}
        </Button>
        <Button size="sm" icon={RotateCcw} disabled={selected.size === 0} onClick={onRestoreSelected}>
          {t("stats.queue.restoreSelected", { count: selected.size })}
        </Button>
      </div>
      <ul className="flex flex-col gap-1">
        {rows.map((p) => (
          <li key={p.photoId} className={clsx("flex items-center gap-3 rounded-lg bg-bg-secondary p-2", selected.has(p.photoId) && "ring-1 ring-select")}>
            <input
              type="checkbox"
              checked={selected.has(p.photoId)}
              onChange={() => onToggle(p.photoId)}
              className="h-4 w-4 shrink-0 accent-accent"
              aria-label={p.stem}
            />
            <BirdThumb id={p.photoId} className="h-12 w-18 shrink-0 rounded-sm" />
            <span className="w-40 truncate text-sm" title={p.stem}>
              {p.stem}
            </span>
            <span className="w-24 text-sm tabular-nums text-text-secondary">{formatShotDate(p.shotAt, lang)}</span>
            <span className="flex min-w-0 flex-1 flex-col text-sm">
              {kind === "changed" && p.confirmedClassId !== null && (
                <span className="truncate">
                  {t("stats.queue.confirmedAs", {
                    name: names.get(p.confirmedClassId) ? speciesName(names.get(p.confirmedClassId)!, lang) : "…",
                  })}
                </span>
              )}
              <span className="truncate text-text-secondary">
                {p.spSpeciesEn ? t("stats.queue.spNow", { name: p.spSpeciesEn }) : ""}
              </span>
            </span>
            <Button size="sm" icon={RotateCcw} onClick={() => onRestore(p)}>
              {t("stats.queue.restore")}
            </Button>
            {kind === "changed" && (
              <Button size="sm" icon={Pencil} onClick={() => onReassign(p)}>
                {t("stats.queue.reassign")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {total > rows.length && (
        <Button size="sm" className="self-start" onClick={onMore}>
          {t("stats.queue.showMore")}
        </Button>
      )}
    </div>
  );
}
