import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Undo2 } from "lucide-react";
import clsx from "clsx";
import { Button, ErrorBanner, SegmentedControl } from "../ui";
import type { Language } from "../i18n";
import * as Sel from "../selection";
import {
  formatShotDate,
  speciesName,
  statsDecidePhotos,
  statsPhotoLocation,
  statsSpecies,
  type PhotoLocation,
  type PhotoOrder,
  type SpeciesDetail as Detail,
  statsErrorText,
} from "./statsApi";
import { BirdThumb, SpeciesBadges, Stars, useSpeciesInfos, useThumbsWanted } from "./statsShared";

const IS_MAC = navigator.userAgent.includes("Mac");
const PAGE = 300;

interface Props {
  classId: number;
  onBack: () => void;
  onOpenPhoto: (folder: string, fileName: string) => void;
  /** Called after photos were un-confirmed so the page refreshes its counts. */
  onReset: (photoIds: number[]) => void;
  blocked?: boolean;
}

/** One species: info header, its photos (time / rating), reset of confirmations. */
export function SpeciesDetail({ classId, onBack, onOpenPhoto, onReset, blocked = false }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [order, setOrder] = useState<PhotoOrder>("time");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [missing, setMissing] = useState(false);
  const [sel, setSel] = useState<Sel.Selection>(Sel.EMPTY);
  const [limit, setLimit] = useState(PAGE);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, setLocTick] = useState(0);
  const locs = useRef(new Map<number, PhotoLocation | null>());
  const pending = useRef(new Set<number>());
  const seq = useRef(0);
  const live = useRef(true);
  const idList = useMemo(() => [classId], [classId]);
  const infos = useSpeciesInfos(idList, (e) => setError(statsErrorText(e, t)));
  const info = infos.get(classId);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await statsSpecies(classId, order);
      if (!live.current || mine !== seq.current) return;
      setMissing(r === null);
      setDetail(r);
      // Drop selected photos that are gone.
      // Never select a photo the user did not pick: a vanished active photo clears the selection.
      setSel((s) => (r && (s.active === null || r.photos.includes(s.active)) ? Sel.prune(s, r.photos) : Sel.EMPTY));
    } catch (e) {
      if (live.current && mine === seq.current) setError(statsErrorText(e, t));
    }
  }, [classId, order]);

  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);

  useEffect(() => {
    setSel(Sel.EMPTY);
    setConfirming(false);
    setLimit(PAGE);
  }, [classId]);

  const photos = detail?.photos ?? [];
  const shown = photos.slice(0, limit);
  useThumbsWanted(shown);

  // Esc returns to the tab (unless a dialog or popover owns it); capture so the page does not close.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (blocked || document.querySelector('[data-popover-open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return;
      const el = e.target as HTMLElement;
      if (el.closest?.("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      e.stopPropagation();
      if (confirming) setConfirming(false);
      else if (sel.set.size > 0) setSel(Sel.EMPTY);
      else onBack();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [blocked, confirming, sel, onBack]);

  const ensureLoc = (id: number) => {
    if (locs.current.has(id)) return;
    locs.current.set(id, null); // placeholder so hovering again does not re-ask
    pending.current.add(id);
    statsPhotoLocation(id)
      .then((l) => {
        locs.current.set(id, l);
        pending.current.delete(id);
        setLocTick((n) => n + 1);
      })
      .catch(() => {
        locs.current.delete(id);
        pending.current.delete(id);
      });
  };
  const locState = (id: number): "unknown" | "missing" | "ok" =>
    pending.current.has(id) || !locs.current.has(id) ? "unknown" : locs.current.get(id) ? "ok" : "missing";

  const click = (e: React.MouseEvent, id: number) => {
    const mods = Sel.pickModsOf(e, IS_MAC);
    if (!mods) return;
    setConfirming(false);
    setSel((s) => (mods.shift ? Sel.range(s, id, photos) : mods.meta ? Sel.toggle(s, id, photos) : Sel.single(id)));
  };

  const openPhoto = async (id: number) => {
    let loc = locs.current.get(id);
    if (!locs.current.has(id) || pending.current.has(id)) {
      try {
        loc = await statsPhotoLocation(id);
        locs.current.set(id, loc);
        setLocTick((n) => n + 1);
      } catch {
        return;
      }
    }
    if (loc) onOpenPhoto(loc.folder, loc.fileName);
  };

  const ids = Sel.targets(sel);
  const reset = async () => {
    const target = ids;
    if (target.length === 0) return;
    setConfirming(false);
    try {
      await statsDecidePhotos(target, { kind: "reset" });
      setSel(Sel.EMPTY);
      await load();
      onReset(target);
    } catch (e) {
      setError(statsErrorText(e, t));
    }
  };

  const name = info ? speciesName(info, lang) : "…";
  const subName = info && lang !== "en" ? info.en : (info?.zh ?? null);
  const stats: [string, string][] = detail
    ? [
        [t("stats.detail.first"), formatShotDate(detail.firstShotAt, lang)],
        [t("stats.detail.last"), formatShotDate(detail.lastShotAt, lang)],
        [t("stats.detail.days"), detail.days.toLocaleString()],
        [t("stats.detail.places"), detail.places.toLocaleString()],
        [t("stats.detail.photos"), detail.photoCount.toLocaleString()],
        [t("stats.detail.flying"), detail.flying.toLocaleString()],
      ]
    : [];

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Button size="sm" variant="ghost" icon={ArrowLeft} onClick={onBack}>
          {t("stats.detail.back")}
        </Button>
      </div>
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      <header className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          {detail?.number != null && <span className="text-sm text-text-tertiary tabular-nums">No.{detail.number}</span>}
          <h2 className="text-xl font-semibold">{name}</h2>
          {subName && subName !== name && <span className="text-sm text-text-secondary">{subName}</span>}
          {info && <SpeciesBadges info={info} />}
          {detail && <Stars n={detail.bestRating} />}
        </div>
        {info && (
          <div className="text-sm text-text-secondary">
            {info.sci && <span className="italic">{info.sci}</span>}
            {(info.familyZh || info.familyEn || info.familySci) && (
              <span>
                {info.sci ? " · " : ""}
                {lang === "en" ? (info.familyEn ?? info.familySci) : (info.familyZh ?? info.familyEn ?? info.familySci)}
              </span>
            )}
          </div>
        )}
        {detail && (
          <dl className="mt-1 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            {stats.map(([k, v]) => (
              <div key={k} className="flex items-baseline gap-1.5">
                <dt className="text-text-secondary">{k}</dt>
                <dd className="font-medium tabular-nums">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </header>

      {missing ? (
        <p className="text-sm text-text-secondary">{t("stats.detail.none")}</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <SegmentedControl
              className="w-48"
              value={order}
              onChange={setOrder}
              options={[
                { id: "time" as const, label: t("stats.detail.byTime") },
                { id: "rating" as const, label: t("stats.detail.byRating") },
              ]}
            />
            <div className="flex-1" />
            {ids.length > 0 && (
              <>
                <span className="text-sm text-text-secondary">{t("stats.queue.selected", { count: ids.length })}</span>
                {confirming ? (
                  <>
                    <Button size="sm" variant="primary" icon={Undo2} onClick={() => void reset()}>
                      {t("stats.detail.confirmReset", { count: ids.length })}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                      {t("stats.detail.cancel")}
                    </Button>
                  </>
                ) : (
                  <Button size="sm" icon={Undo2} onClick={() => setConfirming(true)}>
                    {t("stats.detail.reset")}
                  </Button>
                )}
              </>
            )}
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-2">
            {shown.map((id) => {
              const st = locState(id);
              return (
                <div
                  key={id}
                  onMouseEnter={() => ensureLoc(id)}
                  onClick={(e) => click(e, id)}
                  onDoubleClick={() => void openPhoto(id)}
                  title={st === "missing" ? t("stats.detail.originalMissing") : st === "ok" ? t("stats.detail.dblOpen") : undefined}
                  className={clsx(
                    "relative aspect-[4/3] cursor-default overflow-hidden rounded-md ring-2 select-none",
                    sel.set.has(id) ? "ring-accent" : "ring-transparent",
                    st === "missing" && "opacity-60",
                  )}
                >
                  <BirdThumb id={id} className="size-full" />
                  {st === "missing" && (
                    <span className="absolute inset-x-0 bottom-0 bg-black/60 px-1 py-0.5 text-center text-[10px] text-white">
                      {t("stats.detail.originalMissing")}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
          {detail && detail.photoCount > detail.photos.length && (
            <p className="text-xs text-text-secondary">
              {t("stats.detail.showingFirst", { shown: detail.photos.length.toLocaleString(), total: detail.photoCount.toLocaleString() })}
            </p>
          )}
          {photos.length > limit && (
            <div>
              <Button size="sm" onClick={() => setLimit((l) => l + PAGE)}>
                {t("stats.queue.showMore")}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
