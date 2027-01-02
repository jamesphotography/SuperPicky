import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Film, FolderOpen, RefreshCw, Search, Star } from "lucide-react";
import clsx from "clsx";
import { reveal } from "../api";
import type { Language } from "../i18n";
import { latestGate } from "../latest";
import { Button, ErrorBanner, IconButton, SegmentedControl, ICON } from "../ui";
import {
  atlasErrorText,
  atlasListArtworks,
  atlasPortfolioFacets,
  atlasReassignSpecies,
  atlasSetSpeciesCover,
  atlasThumbUrl,
  formatShortDate,
  regionDisplayName,
  speciesName,
  type ArtworkItem,
  type PortfolioFacets,
  type QualityFilter,
  type RegionInfo,
} from "./atlasApi";
import { classifyQuality } from "./quality";
import { useArtworkMenu } from "./ArtworkMenu";
import { byTime, NEW_REEL, REEL_MAX, REEL_MIN, toggleWork, type ReelDraft } from "./reel";
import { ReelDialog } from "./ReelDialog";
import { SpeciesPicker } from "./SpeciesPicker";
import { useEscape } from "./escLayers";

type Mode = "species" | "timeline";

const SEARCH_DELAY_MS = 200;

interface Props {
  dataVersion: number;
  regions: readonly RegionInfo[];
  onSpecies: (classId: number) => void;
  onChanged: () => void;
  /** 正在选的影集，没在选就是 null / The reel being put together, if any. */
  reel: ReelDraft | null;
  onReel: (reel: ReelDraft | null) => void;
  /** 已完成但要提醒用户的事，显示在页面顶部 / Done, with something the user should know. */
  onWarning: (message: string) => void;
  onNotice: (message: string) => void;
}

export function PortfolioView({ dataVersion, regions, onSpecies, onChanged, reel, onReel, onWarning, onNotice }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [mode, setMode] = useState<Mode>("species");
  const [query, setQuery] = useState("");
  const [year, setYear] = useState("");
  const [lens, setLens] = useState("");
  const [qualityTier, setQualityTier] = useState<QualityFilter | "">("");
  const [flyingOnly, setFlyingOnly] = useState(false);
  const [artworks, setArtworks] = useState<ArtworkItem[]>([]);
  const [facets, setFacets] = useState<PortfolioFacets | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reassignId, setReassignId] = useState<number | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const { openMenu, menu } = useArtworkMenu(regions, onNotice, setError);
  useEscape(lightboxUrl !== null, () => setLightboxUrl(null));

  const chosen = reel?.works ?? [];
  const picking = reel !== null;
  const isChosen = (a: ArtworkItem) => chosen.some((c) => c.id === a.id);
  const toggle = (a: ArtworkItem) => reel && onReel({ ...reel, works: toggleWork(reel.works, a) });
  const searchBox = useRef<HTMLInputElement>(null);
  // Esc 先清搜索；选了照片就不退出，免得一按全没了 / Esc clears the search first, and never throws away a selection.
  useEscape(picking, () => {
    if (document.activeElement === searchBox.current) {
      setQuery("");
      searchBox.current?.blur();
    } else if (!chosen.length) onReel(null);
  });
  const tileClass = (a: ArtworkItem) =>
    isChosen(a)
      ? "border-accent ring-2 ring-accent"
      : clsx("border-border-color", picking && chosen.length >= REEL_MAX && "opacity-50");
  const tick = (a: ArtworkItem) =>
    isChosen(a) && (
      <span className="absolute bottom-1.5 left-1.5 rounded-full bg-accent p-1 text-white shadow">
        <Check size={ICON.sm} />
      </span>
    );

  // 打字时等一下再查；先发后到的旧结果不要 / Wait for a pause in typing, and drop late answers.
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [query]);
  const [begin] = useState(latestGate);

  const load = useCallback(async () => {
    const isLatest = begin();
    try {
      const [list, f] = await Promise.all([
        atlasListArtworks({
          query: search || null,
          year: year || null,
          lens: lens || null,
          flyingOnly: flyingOnly || null,
          qualityTier: qualityTier || null,
        }),
        atlasPortfolioFacets(),
      ]);
      if (!isLatest()) return;
      setArtworks(list);
      setFacets(f);
      setError(null);
    } catch (e) {
      if (isLatest()) setError(atlasErrorText(e, t));
    }
  }, [begin, search, year, lens, flyingOnly, qualityTier, t]);

  useEffect(() => {
    void load();
  }, [load, dataVersion]);

  const bySpecies = useMemo(() => {
    const map = new Map<number, { cover: ArtworkItem; items: ArtworkItem[] }>();
    for (const a of artworks) {
      const cur = map.get(a.classId);
      if (!cur) {
        map.set(a.classId, { cover: a, items: [a] });
      } else {
        cur.items.push(a);
        if (a.isCover) cur.cover = a;
      }
    }
    return [...map.values()];
  }, [artworks]);

  return (
    <div className="flex flex-col gap-3">
      {facets && (
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-lg bg-bg-secondary p-3">
            <div className="text-xs text-text-secondary">{t("atlas.portfolio.statArtworks")}</div>
            <div className="text-xl font-semibold tabular text-text-primary">{facets.totalArtworks.toLocaleString()}</div>
          </div>
          <div className="rounded-lg bg-bg-secondary p-3">
            <div className="text-xs text-text-secondary">{t("atlas.portfolio.statMastered")}</div>
            <div className="text-xl font-semibold tabular text-pick">{facets.totalMasteredSpecies.toLocaleString()}</div>
          </div>
          <div className="rounded-lg bg-bg-secondary p-3">
            <div className="text-xs text-text-secondary">{t("atlas.portfolio.statRecordOnly")}</div>
            <div className="text-xl font-semibold tabular text-text-secondary">
              {facets.totalRecordOnlySpecies.toLocaleString()}
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[13rem] flex-1">
          <Search
            size={ICON.sm}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-text-tertiary"
          />
          <input
            ref={searchBox}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("atlas.portfolio.searchPlaceholder")}
            className="h-8 w-full rounded-md border border-border-color bg-bg-secondary pr-3 pl-8 text-sm text-text-primary outline-none focus:border-accent"
          />
        </div>

        <select
          value={year}
          onChange={(e) => setYear(e.target.value)}
          className="h-8 rounded-md border border-border-color bg-bg-secondary pl-2 text-xs text-text-primary"
        >
          <option value="">{t("atlas.portfolio.allYears")}</option>
          {(facets?.years ?? []).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>

        {(facets?.lenses.length ?? 0) > 0 && (
          <select
            value={lens}
            onChange={(e) => setLens(e.target.value)}
            className="h-8 max-w-[14rem] rounded-md border border-border-color bg-bg-secondary pl-2 text-xs text-text-primary"
          >
            <option value="">{t("atlas.portfolio.allLenses")}</option>
            {facets!.lenses.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        )}

        <select
          value={qualityTier}
          onChange={(e) => setQualityTier(e.target.value as QualityFilter | "")}
          className="h-8 rounded-md border border-border-color bg-bg-secondary pl-2 text-xs text-text-primary"
        >
          <option value="">{t("atlas.quality.filterAll")}</option>
          <option value="hd">{t("atlas.quality.filterHd")}</option>
          <option value="print">{t("atlas.quality.filterPrint")}</option>
          <option value="web_only">{t("atlas.quality.filterWebOnly")}</option>
        </select>

        <button
          type="button"
          onClick={() => setFlyingOnly((v) => !v)}
          className={clsx(
            "h-8 rounded-md border px-2.5 text-xs transition-colors",
            flyingOnly
              ? "border-accent bg-accent/15 text-accent"
              : "border-border-color bg-bg-secondary text-text-secondary hover:text-text-primary",
          )}
        >
          {t("atlas.flyingTag")}
        </button>

        <SegmentedControl<Mode>
          value={mode}
          onChange={setMode}
          options={[
            { id: "species", label: t("atlas.portfolio.groupSpecies") },
            { id: "timeline", label: t("atlas.portfolio.groupTimeline") },
          ]}
        />
        {!picking && (
          <Button
            size="sm"
            variant="secondary"
            icon={Film}
            disabled={(facets?.totalArtworks ?? 0) < REEL_MIN}
            title={(facets?.totalArtworks ?? 0) < REEL_MIN ? t("atlas.reel.tooFew", { min: REEL_MIN }) : undefined}
            onClick={() => onReel(NEW_REEL)}
          >
            {t("atlas.video.make")}
          </Button>
        )}
      </div>

      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      {artworks.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border-color bg-bg-secondary/50 p-10 text-center">
          <p className="text-sm text-text-secondary">{t("atlas.portfolio.empty")}</p>
          <p className="mt-1 text-xs text-text-tertiary">{t("atlas.portfolio.emptyHint")}</p>
        </div>
      ) : mode === "species" ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {bySpecies.map(({ cover, items }) => {
            const q = classifyQuality(cover.width, cover.height);
            return (
              <button
                key={cover.classId}
                type="button"
                aria-pressed={picking ? isChosen(cover) : undefined}
                onClick={() => (picking ? toggle(cover) : onSpecies(cover.classId))}
                onContextMenu={(e) => (picking ? e.preventDefault() : openMenu(e, cover))}
                className={clsx(
                  "group flex flex-col overflow-hidden rounded-lg border bg-bg-secondary text-left transition-colors hover:border-accent",
                  tileClass(cover),
                )}
              >
                <div className="relative aspect-[4/3] w-full overflow-hidden bg-bg-primary">
                  <img
                    src={atlasThumbUrl("a", cover.id, "s")}
                    alt={speciesName(cover.species, lang)}
                    className="h-full w-full object-cover transition-transform group-hover:scale-[1.03]"
                  />
                  {q === "hd" && (
                    <span
                      title={t("atlas.quality.hdTooltip")}
                      className="absolute top-1.5 left-1.5 rounded bg-pick/90 px-1.5 py-0.5 text-xs font-semibold tracking-wide text-white shadow-sm"
                    >
                      {t("atlas.quality.hdBadge")}
                    </span>
                  )}
                  {q === "web_only" && (
                    <span
                      title={t("atlas.quality.webOnlyTooltip")}
                      className="absolute top-1.5 left-1.5 rounded bg-warning/90 px-1.5 py-0.5 text-xs font-medium text-white shadow-sm"
                    >
                      {t("atlas.quality.webOnlyBadge")}
                    </span>
                  )}
                  {tick(cover)}
                  {items.length > 1 && (
                    <span className="absolute right-1.5 bottom-1.5 rounded bg-black/70 px-1.5 py-0.5 text-xs tabular text-white">
                      {items.length}
                    </span>
                  )}
                </div>
                <div className="flex flex-col gap-0.5 p-2.5">
                  <div className="truncate text-sm font-medium text-text-primary">
                    {speciesName(cover.species, lang)}
                  </div>
                  {lang !== "en" && cover.species && (
                    <div className="truncate text-xs text-text-tertiary">{cover.species.en}</div>
                  )}
                  <div className="mt-0.5 flex items-center justify-between gap-1 text-xs text-text-secondary">
                    <span>{formatShortDate(cover.shotAt ?? cover.archivedAt)}</span>
                    <span className="truncate">{regionDisplayName(cover.region ?? cover.country, regions, lang)}</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {artworks.map((a) => {
            const q = classifyQuality(a.width, a.height);
            return (
              <div
                key={a.id}
                onContextMenu={(e) => (picking ? e.preventDefault() : openMenu(e, a))}
                className={clsx("flex flex-col overflow-hidden rounded-lg border bg-bg-secondary", tileClass(a))}
              >
                <button
                  type="button"
                  aria-pressed={picking ? isChosen(a) : undefined}
                  onClick={() => (picking ? toggle(a) : setLightboxUrl(atlasThumbUrl("a", a.id, "l")))}
                  className="relative aspect-[4/3] w-full overflow-hidden bg-bg-primary"
                >
                  <img
                    src={atlasThumbUrl("a", a.id, "s")}
                    alt={a.origFilename}
                    className="h-full w-full object-cover"
                  />
                  {q === "hd" && (
                    <span
                      title={t("atlas.quality.hdTooltip")}
                      className="absolute top-1.5 left-1.5 rounded bg-pick/90 px-1.5 py-0.5 text-xs font-semibold tracking-wide text-white shadow-sm"
                    >
                      {t("atlas.quality.hdBadge")}
                    </span>
                  )}
                  {q === "web_only" && (
                    <span
                      title={t("atlas.quality.webOnlyTooltip")}
                      className="absolute top-1.5 left-1.5 rounded bg-warning/90 px-1.5 py-0.5 text-xs font-medium text-white shadow-sm"
                    >
                      {t("atlas.quality.webOnlyBadge")}
                    </span>
                  )}
                  {tick(a)}
                  {a.isFlying && (
                    <span className="absolute top-1.5 right-1.5 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">
                      {t("atlas.flyingTag")}
                    </span>
                  )}
                </button>
              <div className="flex flex-col gap-1 p-2.5 text-xs">
                <button
                  type="button"
                  onClick={() => (picking ? toggle(a) : onSpecies(a.classId))}
                  className="truncate text-left text-sm font-medium text-text-primary hover:text-accent"
                >
                  {speciesName(a.species, lang)}
                </button>
                <div className="flex items-center justify-between gap-1 text-text-secondary">
                  <span>{formatShortDate(a.shotAt ?? a.archivedAt)}</span>
                  <span className="truncate">{regionDisplayName(a.region ?? a.country, regions, lang)}</span>
                </div>
                <div className={clsx("mt-1 flex items-center gap-1", picking && "invisible")}>
                  <IconButton
                    size="sm"
                    icon={Star}
                    active={a.isCover}
                    label={t("atlas.portfolio.setCover")}
                    onClick={() => void atlasSetSpeciesCover(a.classId, a.id).then(() => { onChanged(); void load(); })}
                  />
                  <IconButton
                    size="sm"
                    icon={RefreshCw}
                    label={t("atlas.portfolio.reassignSpecies")}
                    onClick={() => setReassignId(a.id)}
                  />
                  {a.absPath && (
                    <IconButton
                      size="sm"
                      icon={FolderOpen}
                      label={t("atlas.portfolio.reveal")}
                      onClick={() => void reveal(a.absPath!)}
                    />
                  )}
                </div>
              </div>
            </div>
            );
          })}
        </div>
      )}

      {picking && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-border-color bg-bg-secondary px-4 py-2.5 shadow-2xl">
          <span className="text-sm tabular text-text-primary">
            {t("atlas.reel.chosen", { count: chosen.length, min: REEL_MIN, max: REEL_MAX })}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-text-tertiary">{t("atlas.reel.pickHint")}</span>
          <Button
            size="sm"
            variant="ghost"
            disabled={!chosen.length}
            onClick={() => onReel(NEW_REEL)}
          >
            {t("atlas.reel.clear")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => onReel(null)}>
            {t("atlas.cancel")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={Film}
            disabled={chosen.length < REEL_MIN}
            onClick={() => onReel({ ...reel, works: reel.arranged ? reel.works : byTime(reel.works), open: true })}
          >
            {t("atlas.reel.next")}
          </Button>
        </div>
      )}
      {reel?.open && (
        <ReelDialog
          works={chosen}
          regions={regions}
          onWorks={(works, moved) => onReel({ ...reel, works, arranged: reel.arranged || moved })}
          onClose={() => onReel({ ...reel, open: false })}
        />
      )}

      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
          onClick={() => setLightboxUrl(null)}
        >
          <img src={lightboxUrl} alt="" className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
        </div>
      )}

      {menu}

      <SpeciesPicker
        open={reassignId !== null}
        onPick={(sp) => {
          const id = reassignId;
          setReassignId(null);
          if (id === null) return;
          void atlasReassignSpecies(id, sp.classId)
            .then((res) => {
              if (res.xmpFailed) onWarning(t("atlas.errors.xmpFailed"));
              onChanged();
              void load();
            })
            .catch((e) => setError(atlasErrorText(e, t)));
        }}
        onClose={() => setReassignId(null)}
      />
    </div>
  );
}
