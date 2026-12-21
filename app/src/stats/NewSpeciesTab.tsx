import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Ban, Check, ChevronDown, ChevronRight, Maximize2, Pencil, Undo2 } from "lucide-react";
import clsx from "clsx";
import { useUiScale } from "../settings";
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

const MIN_CARD = 260;
const BASE_GAP = 12;

interface Props {
  /** Called after every successful decision so the page can refresh its counts. */
  onChanged: () => void;
  /** An app dialog covers the page: the keys stay off. */
  blocked?: boolean;
  /** Bumped when scanned or decided data changed elsewhere (e.g. a scan run from this tab). */
  dataVersion?: number;
}

const isUnmatched = (c: NewSpecies) => c.classId === null;

/** The 新鸟种 page: virtualised wall of cards, one per SuperPicky species with no decision; yes / change to / not counted. */
export function NewSpeciesTab({ onChanged, blocked = false, dataVersion = 0 }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [list, setList] = useState<NewSpecies[] | null>(null);
  const [rejected, setRejected] = useState<RejectedSpecies[]>([]);
  const [unidentified, setUnidentified] = useState(0);
  const [rejectedOpen, setRejectedOpen] = useState(false);
  const [cur, setCur] = useState(0);
  const [picker, setPicker] = useState<NewSpecies | null>(null);
  const [large, setLarge] = useState<{ card: NewSpecies; photos: PhotoBrief[] | null; index: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const seq = useRef(0);
  const decided = useRef(new Set<string>());
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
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

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(() => el.clientWidth > 0 && setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cards = list ?? [];
  const curCard: NewSpecies | undefined = cards[cur];

  const scale = useUiScale();
  const GAP = Math.round(BASE_GAP * scale);
  const cols = Math.max(1, Math.floor((width + GAP) / (MIN_CARD + GAP)));
  const rowCount = Math.ceil(cards.length / cols);
  const cardW = width > 0 ? Math.max(MIN_CARD, (width - GAP * (cols - 1)) / cols) : MIN_CARD;
  const estRowH = Math.round(cardW * 0.75 + (cardW / 3) * 0.75 + 170 * scale);
  const v = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estRowH + GAP,
    overscan: 2,
  });
  useLayoutEffect(() => {
    v.measure();
  }, [cols, estRowH, GAP, v]);
  const rows = v.getVirtualItems();

  const visibleCards = useMemo(() => {
    const out: NewSpecies[] = [];
    for (const r of rows) {
      for (let i = r.index * cols; i < Math.min(cards.length, (r.index + 1) * cols); i++) {
        out.push(cards[i]);
      }
    }
    return out;
  }, [rows, cols, cards]);

  const classIds = useMemo(
    () => [
      ...cards.map((c) => c.classId).filter((x): x is number => x !== null),
      ...cards.map((c) => c.altClassId).filter((x): x is number => x !== null),
      ...rejected.map((r) => r.classId).filter((x): x is number => x !== null),
    ],
    [cards, rejected],
  );
  const infos = useSpeciesInfos(classIds, onErr);
  const regionCodes = useMemo(() => visibleCards.flatMap((c) => [c.firstRegion ?? c.firstCountry]), [visibleCards]);
  const regions = useRegionNames(regionCodes, onErr);
  const wanted = useMemo(
    () => visibleCards.flatMap((c) => [c.bestPhotoId, ...c.samplePhotoIds.slice(0, 3)]),
    [visibleCards],
  );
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

  // Keys: only while nothing text-like or dialog-like has focus (picker and lightbox own theirs).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || blocked) return;
      const target = e.target as HTMLElement;
      if (target.closest?.("input, textarea, select, [contenteditable], button")) return;
      if (document.querySelector('[data-popover-open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return;
      if (target !== document.body && !scrollRef.current?.contains(target)) return;
      const swallow = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      const key = e.key.toLowerCase();
      if (e.key.startsWith("Arrow") && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
        swallow();
        const n = moveFocus(cur, cards.length, cols, e.key as ArrowKey);
        setCur(n);
        if (cards.length > 0) v.scrollToIndex(Math.floor(n / cols), { align: "auto" });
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
    <div className="flex h-full min-h-[24rem] flex-col gap-3">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto pr-1">
        {list === null ? (
          <p className="text-sm text-text-secondary">{t("stats.loading")}</p>
        ) : cards.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("stats.new.empty")}</p>
        ) : (
          <div style={{ height: v.getTotalSize(), position: "relative" }}>
            {rows.map((r) => (
              <div
                key={r.key}
                data-index={r.index}
                ref={v.measureElement}
                className="absolute right-0 left-0 grid"
                style={{
                  top: r.start,
                  gap: GAP,
                  paddingBottom: GAP,
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                }}
              >
                {cards.slice(r.index * cols, (r.index + 1) * cols).map((c, offset) => {
                  const i = r.index * cols + offset;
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
                    <div
                      key={c.spKey}
                      onMouseDown={() => setCur(i)}
                      onFocus={() => setCur(i)}
                      className={clsx("flex min-w-0 flex-col gap-2 rounded-lg bg-bg-secondary p-3", i === cur && "ring-1 ring-accent")}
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
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        {(unidentified > 0 || rejected.length > 0) && (
          <footer className="mt-4 flex flex-col gap-2 border-t border-border-color pt-3">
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
      </div>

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
