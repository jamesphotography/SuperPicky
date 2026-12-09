import { useTranslation } from "react-i18next";
import type { Overview } from "./statsApi";

/** Placeholder: raw numbers. Task 11 replaces it with the cards and lists. */
export function OverviewTab({ overview }: { overview: Overview | null }) {
  const { t } = useTranslation();
  if (!overview) return <p className="text-sm text-text-secondary">{t("stats.loading")}</p>;
  const cards: [string, number][] = [
    [t("stats.overview.photos"), overview.photos],
    [t("stats.overview.species"), overview.species],
    [t("stats.overview.countries"), overview.countries],
    [t("stats.overview.thisYear"), overview.thisYearSpecies],
    [t("stats.overview.pending"), overview.pending],
  ];
  return (
    <div className="flex flex-wrap gap-3">
      {cards.map(([label, n]) => (
        <div key={label} className="min-w-32 rounded-lg bg-bg-secondary px-4 py-3">
          <div className="text-2xl font-semibold tabular-nums">{n.toLocaleString()}</div>
          <div className="text-sm text-text-secondary">{label}</div>
        </div>
      ))}
    </div>
  );
}
