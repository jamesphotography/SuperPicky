import { useTranslation } from "react-i18next";

/** Placeholder; Task 10 fills it in. */
export function PendingTab() {
  const { t } = useTranslation();
  return <p className="text-sm text-text-secondary">{t("stats.soon", { tab: t("stats.tabs.pending") })}</p>;
}
