import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Ban, Check, ChevronDown, ChevronRight, Maximize2, Pencil, Undo2 } from "lucide-react";
import clsx from "clsx";
import { Button, ErrorBanner, ICON } from "../ui";
import type { Language } from "../i18n";
import { SpeciesPicker } from "./SpeciesPicker";
import { PhotoLightbox } from "./PhotoLightbox";
import { BirdThumb, useRegionNames, useSpeciesInfos, useThumbsWanted } from "./statsShared";
import { moveFocus, removeCard, type ArrowKey } from "./newSpecies";
import { regionLabel } from "./statsView";
import {
  formatShotDate,
  speciesName,
  statsDecideSpecies,
  statsErrorText,
  statsNewSpecies,
  statsNewSpeciesPhotos,
  statsRejectedSpecies,
  statsUnidentifiedCount,
  statsUnreject,
  type NewSpecies,
  type PhotoBrief,
  type RejectedSpecies,
  type SpeciesDecision,
} from "./statsApi";

const PAGE = 24;

interface Props {
  /** Called after every successful decision so the page can refresh its counts. */
  onChanged: () => void;
  /** An app dialog covers the page: the keys stay off. */
  blocked?: boolean;
  /** Bumped when scanned or decided data changed elsewhere (e.g. a scan run from this tab). */
  dataVersion?: number;
}

const isUnmatched = (c: NewSpecies) => c.classId === null;

/** The 新鸟种 page: one card per SuperPicky species with no decision; yes / change to / not counted. */
export function NewSpeciesTab({ onChanged, blocked = false, dataVersion = 0 }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [list, setList] = useState<NewSpecies[] | null>(null);
  const [rejected, setRejected] = useState<RejectedSpecies[]>([]);
  const [unidentified, setUnidentified] = useState(0);
  const [rejectedOpen, setRejectedOpen] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [cur, setCur] = useState(0);
  const [picker, setPicker] = useState<NewSpecies | null>(null);
  const [large, setLarge] = useState<{ card: NewSpecies; photos: PhotoBrief[] | null; index: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const seq = useRef(0);
  const decided = useRef(new Set<string>());
  const gridRef = useRef<HTMLUListElement>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const onErr = useCallback((e: unknown) => live.current && setError(statsErrorText(e, t)), [t]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      let [l, r, u] = await Promise.all([statsNewSpecies(), statsRejectedSpecies(), statsUnidentifiedCount()]);
      if (!live.current || mine !== seq.current) return;
      // Cards decided in this tab stay gone until a load that began after the decision confirms it.
      for (const k of [...decided.current]) if (!l.some((c) => c.spKey === k)) decided.current.delete(k);
      const kept = l.filter((c) => !decided.current.has(c.spKey));
      l = kept;
      setList(kept);
      setRejected(r);
      setUnidentified(u);
      setCur((c) => Math.max(0, Math.min(c, l.length - 1)));
    } catch (e) {
      onErr(e);
    }
  }, [onErr]);

  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);

  const firstVersion = useRef(dataVersion);
  useEffect(() => {
    if (dataVersion === firstVersion.current) return;
    firstVersion.current = dataVersion;
    void load();
  }, [dataVersion, load]);

  const cards = list ?? [];
  const shown = cards.slice(0, limit);
  const curCard: NewSpecies | undefined = shown[cur];

  const classIds = useMemo(
    () => [
      ...cards.map((c) => c.classId).filter((x): x is number => x !== null),
      ...cards.map((c) => c.altClassId).filter((x): x is number => x !== null),
      ...rejected.map((r) => r.classId).filter((x): x is number => x !== null),
    ],
    [cards, rejected],
  );
  const infos = useSpeciesInfos(classIds, onErr);
  const regionCodes = useMemo(() => shown.flatMap((c) => [c.firstRegion ?? c.firstCountry]), [shown]);
  const regions = useRegionNames(regionCodes, onErr);
  const wanted = useMemo(() => shown.flatMap((c) => [c.bestPhotoId, ...c.samplePhotoIds.slice(0, 3)]), [shown]);
  useThumbsWanted(wanted);

  const nameOf = (c: NewSpecies): { title: string; sub: string | null } => {
    const info = c.classId !== null ? infos.get(c.classId) : undefined;
    if (info) {
      const name = speciesName(info, lang);
      return { title: name, sub: lang !== "en" && info.en !== name ? info.en : null };
    }
    if (c.classId === null) {
      const raw = c.spSpeciesEn ?? c.spKey.replace(/^unmatched:/, "");
      return { title: t("stats.new.unmatched", { name: raw }), sub: null };
    }
    return { title: c.spSpeciesCn ?? c.spSpeciesEn ?? "…", sub: null };
  };
  const altText = (c: NewSpecies): string | null => {
    if (!c.altSpeciesEn) return null;
    const info = c.altClassId !== null ? infos.get(c.altClassId) : undefined;
    return t("stats.new.alt", {
      name: info ? speciesName(info, lang) : c.altSpeciesEn,
      conf: Math.round((c.altConf ?? 0) * 100),
    });
  };

  const decide = useCallback(
    async (card: NewSpecies, decision: SpeciesDecision) => {
      if (!cards.some((c) => c.spKey === card.spKey)) return;
      setLarge(null);
      setPicker(null);
      // The card goes at once; the focus stays on this index (the next card slides in).
      const r = removeCard(cards, card.spKey);
      decided.current.add(card.spKey);
      seq.current++; // drops loads that started before this decision
      setList(r.list);
      setCur(r.focus);
      try {
        await statsDecideSpecies(card.spKey, decision);
        seq.current++; // ... and those that started while it ran
        if (live.current) onChanged();
      } catch (e) {
        decided.current.delete(card.spKey);
        onErr(e);
        void load();
      }
    },
    [cards, onChanged, onErr, load],
  );

  const openLarge = (card: NewSpecies, photoId?: number) => {
    setLarge({ card, photos: null, index: 0 });
    statsNewSpeciesPhotos(card.spKey)
      .then((photos) => {
        if (!live.current) return;
        if (photos.length === 0) {
          setLarge(null);
          return;
        }
        const at = photoId === undefined ? 0 : Math.max(0, photos.findIndex((p) => p.photoId === photoId));
        setLarge((l) => (l && l.card.spKey === card.spKey ? { card, photos, index: at } : l));
      })
      .catch((e) => {
        setLarge(null);
        onErr(e);
      });
  };

  const unreject = async (key: string) => {
    try {
      await statsUnreject(key);
      void load();
      onChanged();
    } catch (e) {
      onErr(e);
    }
  };

  const columns = () => {
    const cols = gridRef.current ? getComputedStyle(gridRef.current).gridTemplateColumns.split(" ").filter(Boolean).length : 1;
    return Math.max(1, cols);
  };

  // Keys: only while nothing text-like or dialog-like has focus (picker and lightbox own theirs).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || blocked) return;
      const target = e.target as HTMLElement;
      if (target.closest?.("input, textarea, select, [contenteditable], button")) return;
      if (document.querySelector('[data-popover-open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return;
      if (target !== document.body && !gridRef.current?.parentElement?.contains(target)) return;
      const swallow = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      const key = e.key.toLowerCase();
      if (e.key.startsWith("Arrow") && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        swallow();
        const n = moveFocus(cur, shown.length, columns(), e.key as ArrowKey);
        setCur(n);
        const c = shown[n];
        if (c) cardRefs.current.get(c.spKey)?.scrollIntoView({ block: "nearest" });
        return;
      }
      const card = curCard;
      if (!card) return;
      if (e.key === "Enter" || key === "r" || key === "x" || e.key === " ") {
        swallow();
        (document.activeElement as HTMLElement | null)?.blur();
        if (e.repeat) return;
        if (e.key === "Enter") {
          if (!isUnmatched(card)) void decide(card, { kind: "accept" });
        } else if (key === "r") setPicker(card);
        else if (key === "x") void decide(card, { kind: "reject" });
        else openLarge(card);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const onPick = (classId: number) => {
    const card = picker;
    if (card) void decide(card, { kind: "reassign", classId });
  };

  const unknown = t("stats.unknownRegion");
  return (
    <div className="flex flex-col gap-4">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {list === null ? (
        <p className="text-sm text-text-secondary">{t("stats.loading")}</p>
      ) : cards.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("stats.new.empty")}</p>
      ) : (
        <ul ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(16.25rem,1fr))] gap-3">
          {shown.map((c, i) => {
            const { title, sub } = nameOf(c);
            const alt = altText(c);
            const unmatched = isUnmatched(c);
            const place = regionLabel(c.firstRegion ?? c.firstCountry, regions, lang, unknown);
            const line = [
              t("stats.photoCount", { count: c.photos }),
              t("stats.dayCount", { count: c.days }),
              t("stats.new.first", { date: formatShotDate(c.firstShotAt, lang) }),
              place,
            ].join(" · ");
            return (
              <li
                key={c.spKey}
                ref={(el) => {
                  if (el) cardRefs.current.set(c.spKey, el);
                  else cardRefs.current.delete(c.spKey);
                }}
                onMouseDown={() => setCur(i)}
                onFocus={() => setCur(i)}
                className={clsx("flex flex-col gap-2 rounded-lg bg-bg-secondary p-3", i === cur && "ring-1 ring-accent")}
              >
                <button
                  type="button"
                  onClick={() => openLarge(c, c.bestPhotoId)}
                  title={t("stats.new.viewLarge")}
                  className="group relative block aspect-[4/3] w-full overflow-hidden rounded-md"
                >
                  <BirdThumb id={c.bestPhotoId} className="size-full" />
                  <Maximize2
                    size={ICON.sm}
                    className="absolute top-2 right-2 text-white opacity-0 drop-shadow transition-opacity group-hover:opacity-80"
                  />
                </button>
                {c.samplePhotoIds.length > 0 && (
                  <div className="grid grid-cols-3 gap-1.5">
                    {c.samplePhotoIds.slice(0, 3).map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => openLarge(c, id)}
                        title={t("stats.new.viewLarge")}
                        className="aspect-[4/3] overflow-hidden rounded-sm"
                      >
                        <BirdThumb id={id} className="size-full" />
                      </button>
                    ))}
                  </div>
                )}
                <div className="flex flex-col gap-0.5">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-base font-medium">{title}</span>
                    {sub && <span className="text-sm text-text-secondary">{sub}</span>}
                  </div>
                  <span className="text-sm text-text-secondary tabular-nums">{line}</span>
                  <span className="text-xs text-text-secondary tabular-nums">
                    {[
                      c.avgConf !== null ? t("stats.new.conf", { conf: Math.round(c.avgConf * 100) }) : null,
                      alt,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {unmatched && <span className="text-xs text-star">{t("stats.new.unmatchedNote")}</span>}
                </div>
                <div className="mt-auto flex flex-wrap items-center gap-2">
                  {!unmatched && (
                    <Button size="sm" variant="primary" icon={Check} onClick={() => void decide(c, { kind: "accept" })}>
                      {t("stats.new.yes")}
                    </Button>
                  )}
                  <Button size="sm" icon={Pencil} onClick={() => setPicker(c)}>
                    {t("stats.new.reassign")}
                  </Button>
                  <Button size="sm" icon={Ban} onClick={() => void decide(c, { kind: "reject" })}>
                    {t("stats.new.reject")}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {cards.length > limit && (
        <div>
          <Button size="sm" onClick={() => setLimit((l) => l + PAGE)}>
            {t("stats.showMore")}
          </Button>
        </div>
      )}

      {(unidentified > 0 || rejected.length > 0) && (
        <footer className="flex flex-col gap-2 border-t border-border-color pt-3">
          {unidentified > 0 && (
            <p className="text-sm text-text-secondary">{t("stats.new.unidentified", { count: unidentified })}</p>
          )}
          {rejected.length > 0 && (
            <div className="flex flex-col gap-1">
              <button
                type="button"
                onClick={() => setRejectedOpen((o) => !o)}
                className="flex items-center gap-1 self-start text-sm text-text-secondary hover:text-text-primary"
              >
                {rejectedOpen ? <ChevronDown size={ICON.md} /> : <ChevronRight size={ICON.md} />}
                {t("stats.new.rejected", { count: rejected.length })}
              </button>
              {rejectedOpen && (
                <ul className="flex flex-col gap-1">
                  {rejected.map((r) => {
                    const info = r.classId !== null ? infos.get(r.classId) : undefined;
                    const name = info ? speciesName(info, lang) : (r.spSpeciesEn ?? r.spKey.replace(/^unmatched:/, ""));
                    return (
                      <li key={r.spKey} className="flex items-center gap-3 rounded-lg bg-bg-secondary px-3 py-1.5 text-sm">
                        <span className="font-medium">{name}</span>
                        <span className="text-text-secondary tabular-nums">{t("stats.photoCount", { count: r.photos })}</span>
                        <div className="flex-1" />
                        <Button size="sm" icon={Undo2} onClick={() => void unreject(r.spKey)}>
                          {t("stats.new.unreject")}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </footer>
      )}

      {large && large.photos && large.photos.length > 0 && (
        <PhotoLightbox
          photos={large.photos}
          index={large.index}
          title={nameOf(large.card).title}
          subtitle={altText(large.card) ?? nameOf(large.card).sub}
          paused={picker !== null}
          onIndex={(i) => setLarge((l) => (l ? { ...l, index: i } : l))}
          onClose={() => setLarge(null)}
          onAccept={isUnmatched(large.card) ? undefined : () => void decide(large.card, { kind: "accept" })}
          onReassign={() => setPicker(large.card)}
          onReject={() => void decide(large.card, { kind: "reject" })}
        />
      )}
      <SpeciesPicker
        open={picker !== null}
        suggested={picker?.altClassId != null ? [picker.altClassId] : undefined}
        onPick={onPick}
        onClose={() => setPicker(null)}
      />
    </div>
  );
}
