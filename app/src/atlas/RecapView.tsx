import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Compass, Film, ImagePlus, Images, Share2, TreePine } from "lucide-react";
import type { Language } from "../i18n";
import { ContextMenu, MenuButton, Button, ErrorBanner } from "../ui";
import {
  atlasErrorText,
  atlasRecap,
  atlasThumbUrl,
  regionDisplayName,
  speciesName,
  type Recap,
  type RegionInfo,
} from "./atlasApi";
import { ShareCardDialog } from "./ShareCardDialog";
import { barLabel } from "./shareCard";
import { barHeights, placeKind, splitPlaces, type MapTarget } from "./recap";

interface Props {
  dataVersion: number;
  regions: readonly RegionInfo[];
  /** null：由后端挑最近有成片的一年；"all"：全部 / null lets the backend choose; "all" is every year. */
  year: string | null;
  onYear: (year: string) => void;
  onSpecies: (classId: number) => void;
  /** 到地图上看那一年 / Shows that year on the map. */
  onMap: (year: string | null, target: MapTarget) => void;
  /** 读好数据、打开窗口后才返回；tree 是生命树动画，best 是年度精选
   *  Resolves once the window is open; "tree" is the animation, "best" a reel of the best photos. */
  onVideo: (recap: Recap, kind: "tree" | "best") => Promise<void>;
  onImport: () => void;
  onRecordFromCull: () => void;
}

const ALL = "all";

/** 某一年（或全部）拍了多少种、在哪里拍的 / How many species in one year, or in all, and where. */
export function RecapView({
  dataVersion,
  regions,
  year,
  onYear,
  onSpecies,
  onMap,
  onVideo,
  onImport,
  onRecordFromCull,
}: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [recap, setRecap] = useState<Recap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [allPlaces, setAllPlaces] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [filming, setFilming] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    // 连着换年份时，只认最后一次要的 / When the year changes quickly only the last answer counts.
    let alive = true;
    atlasRecap(year)
      .then((r) => {
        if (!alive) return;
        setRecap(r);
        setAllPlaces(false);
        setError(null);
      })
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [year, dataVersion, t]);

  const heights = useMemo(() => barHeights(recap?.bars ?? []), [recap]);

  if (!recap) {
    return error ? (
      <ErrorBanner message={error} onDismiss={() => setError(null)} />
    ) : (
      <p className="py-10 text-center text-sm text-text-secondary">{t("atlas.loading")}</p>
    );
  }

  if (recap.artworks + recap.records === 0 && recap.years.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-lg border border-dashed border-border-color bg-bg-secondary/50 p-10">
        <p className="text-center text-sm text-text-secondary">{t("atlas.recap.empty")}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="sm" variant="primary" icon={ImagePlus} onClick={onImport}>
            {t("atlas.importBtn")}
          </Button>
          <Button size="sm" variant="secondary" icon={TreePine} onClick={onRecordFromCull}>
            {t("atlas.batch.btn")}
          </Button>
        </div>
      </div>
    );
  }

  const film = (kind: "tree" | "best") => {
    setMenu(null);
    setFilming(true);
    void onVideo(recap, kind).finally(() => setFilming(false));
  };
  const { shown, more } = splitPlaces(recap.places);
  const notes = [
    recap.noPlace > 0 && t("atlas.recap.noPlace", { count: recap.noPlace }),
    recap.year && recap.noDate > 0 && t("atlas.recap.noDate", { count: recap.noDate }),
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-4">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          <MenuButton icon={TreePine} label={t("atlas.video.tree")} onClick={() => film("tree")} />
          <MenuButton icon={Images} label={t(recap.year ? "atlas.video.best" : "atlas.video.bestAll")} onClick={() => film("best")} />
        </ContextMenu>
      )}

      <section className="flex flex-wrap items-end gap-x-8 gap-y-3 rounded-lg bg-bg-secondary px-5 py-4">
        <div className="flex items-baseline gap-2">
          <span className="text-5xl leading-none font-bold tabular text-text-primary">
            {recap.species.toLocaleString()}
          </span>
          <span className="text-lg font-medium text-pick">{t("atlas.recap.species", { count: recap.species })}</span>
        </div>
        {recap.newSpecies !== null && (
          <div>
            <div className="text-lg font-semibold tabular text-text-primary">
              {t("atlas.recap.newSpecies", { count: recap.newSpecies })}
            </div>
            <div className="text-xs text-text-tertiary">{t("atlas.recap.newHint")}</div>
          </div>
        )}
        <div className="text-sm tabular text-text-secondary">
          {[
            recap.artworks > 0 && t("atlas.opening.artworks", { count: recap.artworks }),
            recap.records > 0 && t("atlas.opening.records", { count: recap.records }),
            recap.places.length > 0 && t("atlas.opening.places", { count: recap.places.length }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
        <div className="flex-1" />
        <select
          aria-label={t("atlas.recap.year")}
          value={recap.year ?? ALL}
          onChange={(e) => onYear(e.target.value)}
          className="h-8 rounded-lg border border-border-color bg-bg-primary px-2 text-sm text-text-primary"
        >
          {recap.years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
          <option value={ALL}>{t("atlas.portfolio.allYears")}</option>
        </select>
        <Button
          size="sm"
          variant="primary"
          icon={Share2}
          disabled={recap.artworks === 0}
          title={recap.artworks === 0 ? t("atlas.share.needArtwork") : undefined}
          onClick={() => setSharing(true)}
        >
          {t("atlas.share.make")}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={Film}
          disabled={recap.artworks === 0 || filming}
          title={recap.artworks === 0 ? t("atlas.video.needArtwork") : undefined}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            setMenu({ x: box.left, y: box.bottom + 4 });
          }}
        >
          {t("atlas.video.make")}
        </Button>
      </section>

      {recap.bars.length > 0 && (
        <section className="rounded-lg bg-bg-secondary px-5 py-4">
          <h2 className="mb-3 text-sm font-semibold text-text-primary">
            {recap.year ? t("atlas.recap.byMonth") : t("atlas.recap.byYear")}
          </h2>
          <ul className="flex gap-1.5">
            {recap.bars.map((bar, i) => {
              const text = t("atlas.recap.bar", { label: barLabel(recap, bar.key, lang), species: bar.species, photos: bar.photos });
              return (
                <li key={bar.key} title={text} aria-label={text} className="flex max-w-28 min-w-0 flex-1 flex-col items-center gap-1">
                  <div className="flex h-28 w-full flex-col items-center justify-end gap-0.5">
                    {bar.species > 0 && <span className="text-xs tabular text-text-secondary">{bar.species}</span>}
                    {/* 上面留一行给数字 / One line above is left for the number. */}
                    <div className="w-full rounded-t bg-pick" style={{ height: `${heights[i] * 0.82}%` }} />
                  </div>
                  <span className="w-full truncate border-t border-border-color pt-1 text-center text-xs text-text-tertiary">
                    {barLabel(recap, bar.key, lang)}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {recap.places.length > 0 && (
        <section className="rounded-lg bg-bg-secondary px-5 py-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-text-primary">{t("atlas.recap.footprint")}</h2>
            <Button size="sm" variant="ghost" icon={Compass} onClick={() => onMap(recap.year, { region: recap.places[0].code, world: true })}>
              {t("atlas.recap.onMap")}
            </Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {(allPlaces ? recap.places : shown).map((p) => (
              <button
                key={p.code}
                type="button"
                onClick={() => onMap(recap.year, { region: p.code, world: false })}
                className="flex items-baseline gap-2 rounded-md border border-border-color bg-bg-primary px-3 py-1.5 text-sm text-text-primary transition-colors hover:border-accent"
              >
                {placeKind(p.code, regions) === "countryOnly"
                  ? t("atlas.recap.countryOnly", { place: regionDisplayName(p.code, regions, lang) })
                  : regionDisplayName(p.code, regions, lang)}
                <span className="font-semibold tabular text-pick">{p.species}</span>
              </button>
            ))}
            {!allPlaces && more.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setAllPlaces(true)}>
                {t("atlas.recap.more", { count: more.length })}
              </Button>
            )}
          </div>
        </section>
      )}

      {recap.fresh.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-text-primary">
            {t("atlas.recap.fresh", { year: recap.year })}
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
            {recap.fresh.map(({ species, cover }) => (
              <button
                key={species.classId}
                type="button"
                onClick={() => onSpecies(species.classId)}
                className="overflow-hidden rounded-lg border border-border-color bg-bg-secondary text-left transition-colors hover:border-accent"
              >
                <img
                  src={atlasThumbUrl(cover.kind, cover.id, "s")}
                  alt=""
                  loading="lazy"
                  className="aspect-[4/3] w-full bg-bg-primary object-cover"
                />
                <div className="truncate px-2.5 py-2 text-sm text-text-primary">{speciesName(species, lang)}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      {notes.length > 0 && (
        <p className="text-xs text-text-tertiary">{notes.join(" ")}</p>
      )}

      {sharing && (
        <ShareCardDialog target={{ kind: "year", recap }} regions={regions} onClose={() => setSharing(false)} />
      )}
    </div>
  );
}
