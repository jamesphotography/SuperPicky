import { useTranslation } from "react-i18next";

/** 缩放档位里的「适合鸟」/ "Fit bird" among the zoom levels. */
export function FitBirdButton({ className, onClick }: { className: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className={className} onClick={onClick}>
      {t("birdLift.fitBird")}
    </button>
  );
}
