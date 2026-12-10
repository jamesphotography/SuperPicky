import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorBanner } from "../ui";
import type { Language } from "../i18n";
import { formatShotDate, speciesName, type Overview as OverviewData, statsErrorText } from "./statsApi";
import { BirdThumb, useSpeciesInfos, useThumbsWanted } from "./statsShared";

interface Props {
  overview: OverviewData | null;
  onSpecies: (classId: number) => void;
  onNewSpecies: () => void;
  /** False while the tab is hidden behind the species detail. */
  active?: boolean;
}

/** 总览: five number cards, the newest life species and the most photographed species. */
export function Overview({ overview, onSpecies, onNewSpecies, active = true }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const recent = overview?.recentLife ?? [];
  const top = overview?.topSpecies ?? [];
  const [error, setError] = useState<string | null>(null);
  const ids = useMemo(() => [...recent.map((e) => e.classId), ...top.map((s) => s.classId)], [recent, top]);
  const infos = useSpeciesInfos(ids, (e) => setError(statsErrorText(e, t)));
  useThumbsWanted([...recent.map((e) => e.bestPhotoId), ...top.map((s) => s.bestPhotoId)], active);

  if (!overview) return <p className="text-sm text-text-secondary">{t("stats.loading")}</p>;
  const cards: { label: string; n: number; onClick?: () => void }[] = [
    { label: t("stats.overview.photos"), n: overview.photos },
    { label: t("stats.overview.species"), n: overview.species },
    { label: t("stats.overview.countries"), n: overview.countries },
    { label: t("stats.overview.thisYear"), n: overview.thisYearSpecies },
    { label: t("stats.overview.newSpecies"), n: overview.newSpecies, onClick: onNewSpecies },
  ];
  const nameOf = (id: number) => {
    const i = infos.get(id);
    return i ? speciesName(i, lang) : "…";
  };

  return (
    <div className="flex flex-col gap-5">
      {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {cards.map((c) => {
          const body = (
            <>
              <div className="text-2xl font-semibold tabular-nums">{c.n.toLocaleString()}</div>
              <div className="text-sm text-text-secondary">{c.label}</div>
            </>
          );
          return c.onClick ? (
            <button
              key={c.label}
              type="button"
              onClick={c.onClick}
              className="rounded-lg bg-bg-secondary px-4 py-3 text-left transition-colors hover:bg-card-active"
            >
              {body}
            </button>
          ) : (
            <div key={c.label} className="rounded-lg bg-bg-secondary px-4 py-3">
              {body}
            </div>
          );
        })}
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t("stats.overview.recent")}</h2>
        {recent.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("stats.overview.empty")}</p>
        ) : (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {recent.map((e) => (
              <button
                key={e.classId}
                type="button"
                onClick={() => onSpecies(e.classId)}
                className="flex flex-col overflow-hidden rounded-lg bg-bg-secondary text-left transition-colors hover:bg-card-active"
              >
                <BirdThumb id={e.bestPhotoId} className="aspect-[4/3] w-full" />
                <div className="flex flex-col gap-0.5 px-2.5 py-2">
                  <span className="text-[11px] text-text-tertiary tabular-nums">No.{e.number}</span>
                  <span className="truncate text-sm font-medium">{nameOf(e.classId)}</span>
                  <span className="text-xs text-text-secondary">{formatShotDate(e.firstShotAt, lang)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-medium">{t("stats.overview.top")}</h2>
        {top.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("stats.overview.empty")}</p>
        ) : (
          <ol className="flex flex-col gap-1">
            {top.map((s, i) => (
              <li key={s.classId}>
                <button
                  type="button"
                  onClick={() => onSpecies(s.classId)}
                  className="flex w-full items-center gap-3 rounded-lg bg-bg-secondary p-1.5 pr-3 text-left transition-colors hover:bg-card-active"
                >
                  <span className="w-5 text-center text-xs text-text-tertiary tabular-nums">{i + 1}</span>
                  <BirdThumb id={s.bestPhotoId} className="h-10 w-14 shrink-0 rounded" />
                  <span className="min-w-0 flex-1 truncate text-sm">{nameOf(s.classId)}</span>
                  <span className="text-sm text-text-secondary tabular-nums">
                    {t("stats.photoCount", { count: s.photos })}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
