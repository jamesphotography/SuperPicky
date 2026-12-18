import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";
import { ErrorBanner, ICON } from "../ui";
import type { Language } from "../i18n";
import {
  speciesName,
  statsRegions,
  statsRegionSpecies,
  type RegionStat,
  type SpeciesCount,
  statsErrorText,
} from "./statsApi";
import { regionLabel, unknownLast } from "./statsView";
import { BirdThumb, useRegionNames, useSpeciesInfos, useThumbsWanted } from "./statsShared";

/** One step of the drill-down: the world, a country's subregions, or a species list. */
type Level =
  | { kind: "countries" }
  | { kind: "states"; country: string }
  | { kind: "species"; code: string | null; parent: string | null };

/** 地区: countries, then states/provinces, then the species seen there. */
export function RegionStats({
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
  const [level, setLevel] = useState<Level>({ kind: "countries" });
  const [rows, setRows] = useState<RegionStat[] | null>(null);
  const [species, setSpecies] = useState<SpeciesCount[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A level change clears the old rows; a data reload keeps them until the new ones arrive.
  const shownLevel = useRef<Level | null>(null);
  useEffect(() => {
    let stale = false;
    const fresh = shownLevel.current !== level;
    shownLevel.current = level;
    setError(null);
    if (level.kind === "species") {
      if (fresh) setSpecies(null);
      statsRegionSpecies(level.code ?? undefined, level.parent ?? undefined)
        .then((r) => !stale && setSpecies(r))
        .catch((e) => !stale && setError(statsErrorText(e, t)));
    } else {
      if (fresh) setRows(null);
      statsRegions(level.kind === "states" ? level.country : undefined)
        .then((r) => !stale && setRows(unknownLast(r)))
        .catch((e) => !stale && setError(statsErrorText(e, t)));
    }
    return () => {
      stale = true;
    };
  }, [level, dataVersion]);

  const codes = useMemo(
    () => [
      ...(rows ?? []).map((r) => r.code),
      level.kind === "states" ? level.country : null,
      level.kind === "species" ? level.code : null,
      level.kind === "species" ? level.parent : null,
    ],
    [rows, level],
  );
  const names = useRegionNames(codes, (e) => setError(statsErrorText(e, t)));
  const label = (code: string | null) => regionLabel(code, names, lang, t("stats.unknownRegion"));

  const speciesIds = useMemo(() => (species ?? []).map((s) => s.classId), [species]);
  const infos = useSpeciesInfos(speciesIds, (e) => setError(statsErrorText(e, t)));
  useThumbsWanted((species ?? []).map((s) => s.bestPhotoId), active);

  const country = level.kind === "states" ? level.country : level.kind === "species" ? level.parent : null;
  const crumbs: { text: string; go: Level | null }[] = [{ text: t("stats.region.all"), go: { kind: "countries" } }];
  if (country) {
    crumbs.push({
      text: label(country),
      go: level.kind === "states" ? null : { kind: "states", country },
    });
  }
  if (level.kind === "species" && level.code !== null && level.code !== country) {
    crumbs.push({ text: label(level.code), go: null });
  }
  if (level.kind === "species" && level.code === null) crumbs.push({ text: t("stats.unknownRegion"), go: null });
  if (crumbs.length > 0 && crumbs[crumbs.length - 1].go) crumbs[crumbs.length - 1].go = null;

  const pickSeq = useRef(0);
  const pick = (r: RegionStat) => {
    const mine = ++pickSeq.current;
    if (level.kind === "countries" && r.code !== null) {
      // A country opens its subregions; one without any shows its species instead.
      void statsRegions(r.code)
        .then((subs) =>
          mine === pickSeq.current &&
          setLevel(
            subs.some((s) => s.code !== null)
              ? { kind: "states", country: r.code as string }
              : { kind: "species", code: r.code, parent: r.code },
          ),
        )
        .catch((e) => mine === pickSeq.current && setError(statsErrorText(e, t)));
    } else {
      setLevel({ kind: "species", code: r.code, parent: level.kind === "states" ? level.country : null });
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      <nav className="flex flex-wrap items-center gap-1 text-sm">
        {crumbs.map((c, i) => (
          <span key={i} className="flex items-center gap-1">
            {i > 0 && <ChevronRight size={ICON.sm} className="text-text-tertiary" />}
            {c.go ? (
              <button type="button" className="text-accent hover:underline" onClick={() => {
                  pickSeq.current++;
                  setLevel(c.go as Level);
                }}>
                {c.text}
              </button>
            ) : (
              <span className="font-medium">{c.text}</span>
            )}
          </span>
        ))}
      </nav>

      {level.kind === "species" ? (
        species === null ? (
          <p className="text-sm text-text-secondary">{t("stats.loading")}</p>
        ) : species.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("stats.region.empty")}</p>
        ) : (
          <ul className="flex max-w-3xl flex-col gap-1">
            {species.map((s) => {
              const info = infos.get(s.classId);
              return (
                <li key={s.classId}>
                  <button
                    type="button"
                    onClick={() => onSpecies(s.classId)}
                    className="flex w-full items-center gap-3 rounded-lg bg-bg-secondary p-1.5 pr-3 text-left transition-colors hover:bg-card-active"
                  >
                    <BirdThumb id={s.bestPhotoId} className="h-10 w-14 shrink-0 rounded" />
                    <span className="min-w-0 flex-1 truncate text-sm">{info ? speciesName(info, lang) : "…"}</span>
                    <span className="text-sm text-text-secondary tabular-nums">{t("stats.photoCount", { count: s.photos })}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )
      ) : rows === null ? (
        <p className="text-sm text-text-secondary">{t("stats.loading")}</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("stats.region.empty")}</p>
      ) : (
        <ul className="flex max-w-3xl flex-col gap-1">
          {rows.map((r) => (
            <li key={r.code ?? "unknown"}>
              <button
                type="button"
                onClick={() => pick(r)}
                className="flex w-full items-center gap-3 rounded-lg bg-bg-secondary px-3 py-2 text-left text-sm transition-colors hover:bg-card-active"
              >
                <span className="min-w-0 flex-1 truncate font-medium">{label(r.code)}</span>
                <span className="text-text-secondary tabular-nums">{t("stats.region.speciesCount", { count: r.species })}</span>
                <span className="w-24 text-right text-text-secondary tabular-nums">{t("stats.photoCount", { count: r.photos })}</span>
                <span className="w-24 text-right text-accent tabular-nums">
                  {r.lifeNew > 0 ? t("stats.region.lifeNew", { count: r.lifeNew }) : ""}
                </span>
                <ChevronRight size={ICON.sm} className="text-text-tertiary" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
