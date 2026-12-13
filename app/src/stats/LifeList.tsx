import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Search } from "lucide-react";
import { useUiScale } from "../settings";
import { ErrorBanner, SegmentedControl, ICON } from "../ui";
import type { Language } from "../i18n";
import { formatShotDate, speciesName, statsLifeList, type LifeEntry, statsErrorText } from "./statsApi";
import { filterLifeList, regionLabel, sortLifeList, type LifeSort } from "./statsView";
import { BirdThumb, SpeciesBadges, Stars, placeLabel, useRegionNames, useSpeciesInfos, useThumbsWanted } from "./statsShared";

const MIN_CARD = 200;
/** Base sizes at the standard interface size; multiplied by the interface scale. */
const BASE_GAP = 12;
const BASE_CARD_H = 268;

/** 生涯鸟种: a virtualised wall of cards, one per confirmed species. */
export function LifeList({
  onSpecies,
  active = true,
  dataVersion = 0,
}: {
  onSpecies: (classId: number) => void;
  active?: boolean;
  dataVersion?: number;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [life, setLife] = useState<LifeEntry[] | null>(null);
  const [sort, setSort] = useState<LifeSort>("number");
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let stale = false;
    statsLifeList()
      .then((r) => !stale && setLife(r))
      .catch((e) => !stale && setError(statsErrorText(e, t)));
    return () => {
      stale = true;
    };
  }, [dataVersion]);

  const ids = useMemo(() => (life ?? []).map((e) => e.classId), [life]);
  const infos = useSpeciesInfos(ids, (e) => setError(statsErrorText(e, t)));
  const regions = useRegionNames(
    useMemo(() => (life ?? []).flatMap((e) => [e.firstCountry, e.firstRegion]), [life]),
    (e) => setError(statsErrorText(e, t)),
  );
  const shown = useMemo(
    () => sortLifeList(filterLifeList(life ?? [], infos, q, lang), infos, sort),
    // infos is a mutable shared cache: its size changes when names arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [life, infos.size, q, lang, sort],
  );

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    // A hidden tab measures 0: keep the last real width.
    const ro = new ResizeObserver(() => el.clientWidth > 0 && setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // display:none may drop the scroll offset: remember it while hidden and restore it on return.
  const savedTop = useRef(0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (active) el.scrollTop = savedTop.current;
    return () => {
      savedTop.current = el.scrollTop;
    };
  }, [active]);

  const scale = useUiScale();
  const GAP = Math.round(BASE_GAP * scale);
  const CARD_H = Math.round(BASE_CARD_H * scale);
  const cols = Math.max(1, Math.floor((width + GAP) / (MIN_CARD + GAP)));
  const rowCount = Math.ceil(shown.length / cols);
  const v = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => CARD_H + GAP,
    overscan: 3,
  });
  useLayoutEffect(() => {
    v.measure();
  }, [CARD_H, GAP, v]);
  const rows = v.getVirtualItems();
  const visibleIds: number[] = [];
  for (const r of rows) {
    for (let i = r.index * cols; i < Math.min(shown.length, (r.index + 1) * cols); i++) visibleIds.push(shown[i].bestPhotoId);
  }
  useThumbsWanted(visibleIds, active);

  const sorts: { id: LifeSort; label: string }[] = [
    { id: "number", label: t("stats.life.sortNumber") },
    { id: "family", label: t("stats.life.sortFamily") },
    { id: "rarity", label: t("stats.life.sortRarity") },
    { id: "photos", label: t("stats.life.sortPhotos") },
  ];

  return (
    <div className="flex h-full min-h-[24rem] flex-col gap-3">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      <div className="flex flex-wrap items-center gap-3">
        <SegmentedControl className="w-full max-w-md" value={sort} onChange={setSort} options={sorts} />
        <label className="relative flex items-center">
          <Search size={ICON.sm} className="pointer-events-none absolute left-2 text-text-tertiary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("stats.life.search")}
            className="h-8 w-64 rounded-md bg-bg-secondary pr-2 pl-7 text-sm outline-none focus:ring-1 focus:ring-accent"
          />
        </label>
        <span className="text-sm text-text-secondary">{t("stats.life.count", { count: shown.length })}</span>
      </div>
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        {life === null ? (
          <p className="text-sm text-text-secondary">{t("stats.loading")}</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("stats.life.empty")}</p>
        ) : (
          <div style={{ height: v.getTotalSize(), position: "relative" }}>
            {rows.map((r) => (
              <div
                key={r.key}
                className="absolute right-0 left-0 grid"
                style={{
                  top: r.start,
                  height: CARD_H,
                  gap: GAP,
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                }}
              >
                {shown.slice(r.index * cols, (r.index + 1) * cols).map((e) => {
                  const info = infos.get(e.classId);
                  const place = regionLabel(e.firstRegion ?? e.firstCountry, regions, lang, t("stats.unknownRegion"));
                  return (
                    <button
                      key={e.classId}
                      type="button"
                      onClick={() => onSpecies(e.classId)}
                      className="flex min-w-0 flex-col overflow-hidden rounded-lg bg-bg-secondary text-left transition-colors hover:bg-card-active"
                    >
                      <BirdThumb id={e.bestPhotoId} className="h-32 w-full shrink-0" />
                      <div className="flex min-w-0 flex-col gap-0.5 px-2.5 py-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-text-tertiary tabular-nums">No.{e.number}</span>
                          <Stars n={e.bestRating} />
                          <div className="flex-1" />
                          {info && <SpeciesBadges info={info} />}
                        </div>
                        <span className="truncate text-sm font-medium">{info ? speciesName(info, lang) : "…"}</span>
                        <span className="truncate text-xs text-text-tertiary">
                          {info ? (lang === "en" ? (info.zh ?? "") : info.en) : ""}
                        </span>
                        <span className="truncate text-xs text-text-secondary">
                          {placeLabel(formatShotDate(e.firstShotAt, lang), e.firstCountry || e.firstRegion ? place : null)}
                        </span>
                        <span className="text-xs text-text-tertiary">{t("stats.photoCount", { count: e.photos })}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
