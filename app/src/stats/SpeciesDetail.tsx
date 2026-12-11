import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Ban, ChevronDown, ChevronRight, Pencil, Undo2 } from "lucide-react";
import clsx from "clsx";
import { Button, ErrorBanner, ICON } from "../ui";
import type { Language } from "../i18n";
import {
  formatShotDate,
  speciesName,
  statsOverrideRecord,
  statsPhotoLocation,
  statsRecordPhotos,
  statsSpecies,
  statsSpeciesRecords,
  statsUndoSpecies,
  type PhotoBrief,
  type PhotoLocation,
  type RecordAction,
  type SpeciesDetail as Detail,
  type SpeciesRecord,
  statsErrorText,
} from "./statsApi";
import { SpeciesPicker } from "./SpeciesPicker";
import { BirdThumb, SpeciesBadges, Stars, useRegionNames, useSpeciesInfos, useThumbsWanted } from "./statsShared";
import { recordPlaceLabel } from "./statsView";

interface Props {
  classId: number;
  onBack: () => void;
  onOpenPhoto: (folder: string, fileName: string) => void;
  /** Called after a decision changed the counts so the page refreshes them. */
  onChanged: () => void;
  blocked?: boolean;
}

const recordKey = (r: Pick<SpeciesRecord, "day" | "place">) => `${r.day}\u0000${r.place}`;

/** One species: info header, its records (date · place · photos) with per-record fixes, undo of the confirmation. */
export function SpeciesDetail({ classId, onBack, onOpenPhoto, onChanged, blocked = false }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [records, setRecords] = useState<SpeciesRecord[]>([]);
  const [missing, setMissing] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [photos, setPhotos] = useState<PhotoBrief[] | null>(null);
  const [picking, setPicking] = useState<SpeciesRecord | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, setLocTick] = useState(0);
  const locs = useRef(new Map<number, PhotoLocation | null>());
  const pending = useRef(new Set<number>());
  const seq = useRef(0);
  const photoSeq = useRef(0);
  const live = useRef(true);
  const idList = useMemo(() => [classId], [classId]);
  const infos = useSpeciesInfos(idList, (e) => setError(statsErrorText(e, t)));
  const info = infos.get(classId);
  const regionCodes = useMemo(() => records.flatMap((r) => [r.country, r.region]), [records]);
  const regions = useRegionNames(regionCodes, (e) => setError(statsErrorText(e, t)));
  const thumbIds = useMemo(() => records.map((r) => r.bestPhotoId), [records]);
  useThumbsWanted([...thumbIds, ...(expanded && photos ? photos.map((p) => p.photoId) : [])]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const [r, recs] = await Promise.all([statsSpecies(classId), statsSpeciesRecords(classId)]);
      if (!live.current || mine !== seq.current) return;
      setMissing(r === null);
      setDetail(r);
      setRecords(recs);
      setExpanded((k) => (k && recs.some((x) => recordKey(x) === k) ? k : null));
    } catch (e) {
      if (live.current && mine === seq.current) setError(statsErrorText(e, t));
    }
  }, [classId, t]);

  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);

  useEffect(() => {
    setConfirming(false);
    setExpanded(null);
  }, [classId]);

  const loadPhotos = useCallback(
    async (r: SpeciesRecord) => {
      const mine = ++photoSeq.current;
      try {
        const p = await statsRecordPhotos(classId, r.day, r.place);
        if (live.current && mine === photoSeq.current) setPhotos(p);
      } catch (e) {
        if (live.current && mine === photoSeq.current) setError(statsErrorText(e, t));
      }
    },
    [classId, t],
  );

  const toggle = (r: SpeciesRecord) => {
    const k = recordKey(r);
    if (expanded === k) {
      setExpanded(null);
      return;
    }
    setExpanded(k);
    setPhotos(null);
    void loadPhotos(r);
  };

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
      else onBack();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [blocked, confirming, onBack]);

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

  const override = async (r: SpeciesRecord, action: RecordAction) => {
    setPicking(null);
    try {
      await statsOverrideRecord(classId, r.day, r.place, action);
      await load();
      onChanged();
    } catch (e) {
      setError(statsErrorText(e, t));
    }
  };

  const undo = async () => {
    setConfirming(false);
    try {
      await statsUndoSpecies(classId);
      onChanged();
      onBack();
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
          <div className="flex-1" />
          {confirming ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-text-secondary">{t("stats.detail.undoNote")}</span>
              <Button size="sm" variant="primary" icon={Undo2} onClick={() => void undo()}>
                {t("stats.detail.undoOk")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                {t("stats.detail.cancel")}
              </Button>
            </div>
          ) : (
            <Button size="sm" icon={Undo2} onClick={() => setConfirming(true)}>
              {t("stats.detail.undo")}
            </Button>
          )}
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
        <ul className="flex flex-col gap-2">
          {records.map((r) => {
            const k = recordKey(r);
            const open = expanded === k;
            const place = recordPlaceLabel(r.country, r.region, regions, lang, t("stats.unknownRegion"));
            return (
              <li key={k} className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-2">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => toggle(r)}
                    aria-expanded={open}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  >
                    {open ? <ChevronDown size={ICON.md} className="shrink-0" /> : <ChevronRight size={ICON.md} className="shrink-0" />}
                    <BirdThumb id={r.bestPhotoId} className="h-12 w-16 shrink-0 rounded-sm" />
                    <span className="text-sm font-medium tabular-nums">{formatShotDate(r.day || null, lang)}</span>
                    <span className="truncate text-sm text-text-secondary">{place}</span>
                    <span className="shrink-0 text-sm tabular-nums">{t("stats.photoCount", { count: r.photos })}</span>
                  </button>
                  {rejecting === k ? (
                    <>
                      <span className="text-sm text-text-secondary">{t("stats.detail.recordRejectNote")}</span>
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                          setRejecting(null);
                          void override(r, { kind: "exclude" });
                        }}
                      >
                        {t("stats.detail.recordRejectOk")}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setRejecting(null)}>
                        {t("stats.detail.cancel")}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button size="sm" icon={Ban} onClick={() => setRejecting(k)}>
                        {t("stats.detail.recordReject")}
                      </Button>
                      <Button size="sm" icon={Pencil} onClick={() => setPicking(r)}>
                        {t("stats.detail.recordReassign")}
                      </Button>
                    </>
                  )}
                </div>
                {open && (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(8.75rem,1fr))] gap-2 border-t border-border-color pt-2">
                    {photos === null ? (
                      <p className="text-sm text-text-secondary">{t("stats.loading")}</p>
                    ) : (
                      photos.map((p) => {
                        const st = locState(p.photoId);
                        return (
                          <div
                            key={p.photoId}
                            onMouseEnter={() => ensureLoc(p.photoId)}
                            onDoubleClick={() => void openPhoto(p.photoId)}
                            title={st === "missing" ? t("stats.detail.originalMissing") : st === "ok" ? t("stats.detail.dblOpen") : undefined}
                            className={clsx(
                              "relative aspect-[4/3] cursor-default overflow-hidden rounded-md select-none",
                              st === "missing" && "opacity-60",
                            )}
                          >
                            <BirdThumb id={p.photoId} className="size-full" />
                            {st === "missing" && (
                              <span className="absolute inset-x-0 bottom-0 bg-black/60 px-1 py-0.5 text-center text-2xs text-white">
                                {t("stats.detail.originalMissing")}
                              </span>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <SpeciesPicker
        open={picking !== null}
        onPick={(id) => picking && void override(picking, { kind: "reassign", classId: id })}
        onClose={() => setPicking(null)}
      />
    </div>
  );
}
