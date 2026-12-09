import { useTranslation } from "react-i18next";

/** Placeholder; Task 11 fills it in. */
export function LifeTab() {
  const { t } = useTranslation();
  return <p className="text-sm text-text-secondary">{t("stats.soon", { tab: t("stats.tabs.life") })}</p>;
}
