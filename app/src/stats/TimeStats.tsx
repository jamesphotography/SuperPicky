import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import { ErrorBanner } from "../ui";
import type { Language } from "../i18n";
import {
  formatShotDate,
  speciesName,
  statsLifeList,
  statsYear,
  statsYears,
  type LifeEntry,
  type YearStats,
  statsErrorText,
} from "./statsApi";
import { lifeNewInMonth, monthBars } from "./statsView";
import { BirdThumb, useSpeciesInfos, useThumbsWanted } from "./statsShared";

const BAR_W = 36;
const BAR_GAP = 14;
const CHART_H = 140;
const LABEL_H = 20;

/** 时间: pick a year, see new species per month, click a month for its life-new species. */
export function TimeStats({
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
  const [years, setYears] = useState<number[] | null>(null);
  const [year, setYear] = useState<number | null>(null);
  const [stats, setStats] = useState<YearStats | null>(null);
  const [life, setLife] = useState<LifeEntry[]>([]);
  const [month, setMonth] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    Promise.all([statsYears(), statsLifeList()])
      .then(([ys, l]) => {
        if (stale) return;
        const sorted = [...ys].sort((a, b) => b - a);
        setYears(sorted);
        // Keep the selected year unless it vanished.
        setYear((y) => (y !== null && sorted.includes(y) ? y : (sorted[0] ?? null)));
        setLife(l);
      })
      .catch((e) => !stale && setError(statsErrorText(e, t)));
    return () => {
      stale = true;
    };
  }, [dataVersion]);

  // Picking another year clears the stats and the open month; a data reload keeps both.
  useEffect(() => {
    setStats(null);
    setMonth(null);
  }, [year]);

  useEffect(() => {
    if (year === null) return;
    let stale = false;
    statsYear(year)
      .then((r) => !stale && setStats(r))
      .catch((e) => !stale && setError(statsErrorText(e, t)));
    return () => {
      stale = true;
    };
  }, [year, dataVersion]);

  const bars = useMemo(() => monthBars(stats?.months ?? []), [stats]);
  const monthSpecies = useMemo(
    () => (year !== null && month !== null ? lifeNewInMonth(life, year, month) : []),
    [life, year, month],
  );
  const monthIds = useMemo(() => monthSpecies.map((e) => e.classId), [monthSpecies]);
  const infos = useSpeciesInfos(monthIds, (e) => setError(statsErrorText(e, t)));
  useThumbsWanted(monthSpecies.map((e) => e.bestPhotoId), active);

  const monthName = (m: number) =>
    new Date(2000, m - 1, 1).toLocaleDateString(i18n.language, { month: lang === "en" ? "short" : "long" });
  const width = 12 * (BAR_W + BAR_GAP) + BAR_GAP;

  if (years === null) {
    return error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : <p className="text-sm text-text-secondary">{t("stats.loading")}</p>;
  }
  if (years.length === 0) return <p className="text-sm text-text-secondary">{t("stats.time.empty")}</p>;

  return (
    <div className="flex flex-col gap-4">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={year ?? ""}
          onChange={(e) => setYear(Number(e.target.value))}
          className="h-8 rounded-md bg-bg-secondary px-2 text-sm outline-none"
          aria-label={t("stats.time.year")}
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        {stats && (
          <span className="text-sm text-text-secondary">
            {t("stats.time.summary", { species: stats.species, lifeNew: stats.lifeNew })}
          </span>
        )}
        <div className="flex-1" />
        <span className="flex items-center gap-3 text-xs text-text-secondary">
          <span className="flex items-center gap-1">
            <i className="inline-block size-2.5 rounded-sm bg-accent" />
            {t("stats.time.lifeNew")}
          </span>
          <span className="flex items-center gap-1">
            <i className="inline-block size-2.5 rounded-sm bg-accent/30" />
            {t("stats.time.yearNew")}
          </span>
        </span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${CHART_H + LABEL_H}`}
        className="w-full max-w-3xl"
        role="img"
        aria-label={t("stats.time.chart")}
      >
        {bars.map((b, i) => {
          const x = BAR_GAP + i * (BAR_W + BAR_GAP);
          const yh = b.year * CHART_H;
          const lh = b.life * CHART_H;
          return (
            <g key={b.month} className="cursor-pointer" onClick={() => setMonth(b.month === month ? null : b.month)}>
              <rect x={x - BAR_GAP / 2} y={0} width={BAR_W + BAR_GAP} height={CHART_H + LABEL_H} fill="transparent" />
              {yh > 0 && <rect x={x} y={CHART_H - yh} width={BAR_W} height={yh} rx={3} className="fill-accent/30" />}
              {lh > 0 && <rect x={x} y={CHART_H - lh} width={BAR_W} height={lh} rx={3} className="fill-accent" />}
              {b.yearNew > 0 && (
                <text x={x + BAR_W / 2} y={CHART_H - yh - 4} textAnchor="middle" className="fill-text-secondary text-[10px]">
                  {b.yearNew}
                </text>
              )}
              <text
                x={x + BAR_W / 2}
                y={CHART_H + 14}
                textAnchor="middle"
                className={clsx("text-[10px]", b.month === month ? "fill-text-primary font-semibold" : "fill-text-tertiary")}
              >
                {b.month}
              </text>
            </g>
          );
        })}
        <line x1={0} x2={width} y1={CHART_H} y2={CHART_H} className="stroke-border-color" />
      </svg>

      <ul className="flex max-w-3xl flex-col gap-1">
        {bars.map((b) => (
          <li key={b.month} className="flex flex-col gap-1">
            <button
              type="button"
              onClick={() => setMonth(b.month === month ? null : b.month)}
              className={clsx(
                "flex items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm transition-colors hover:bg-card-active",
                b.month === month ? "bg-card-active" : "bg-bg-secondary",
              )}
            >
              <span className="w-20">{monthName(b.month)}</span>
              <span className="flex-1 text-text-secondary tabular-nums">
                {t("stats.time.monthRow", { lifeNew: b.lifeNew, yearNew: b.yearNew })}
              </span>
              <span className="text-text-secondary tabular-nums">{t("stats.photoCount", { count: b.photos })}</span>
            </button>
            {b.month === month && (
              <div className="flex flex-col gap-1 pb-2 pl-3">
                {monthSpecies.length === 0 ? (
                  <p className="py-1 text-xs text-text-secondary">{t("stats.time.noLifeNew")}</p>
                ) : (
                  <>
                    <p className="text-xs text-text-tertiary">{t("stats.time.lifeNewNote")}</p>
                    {monthSpecies.map((e) => {
                      const info = infos.get(e.classId);
                      return (
                        <button
                          key={e.classId}
                          type="button"
                          onClick={() => onSpecies(e.classId)}
                          className="flex items-center gap-3 rounded-lg bg-bg-secondary p-1.5 pr-3 text-left transition-colors hover:bg-card-active"
                        >
                          <BirdThumb id={e.bestPhotoId} className="h-10 w-14 shrink-0 rounded" />
                          <span className="text-[11px] text-text-tertiary tabular-nums">No.{e.number}</span>
                          <span className="min-w-0 flex-1 truncate text-sm">{info ? speciesName(info, lang) : "…"}</span>
                          <span className="text-xs text-text-secondary">{formatShotDate(e.firstShotAt, lang)}</span>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
