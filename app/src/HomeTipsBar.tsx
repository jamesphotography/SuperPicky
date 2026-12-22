import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, HelpCircle, Lightbulb, X } from "lucide-react";
import { panoramaOn, tipKeys } from "./advancedFeatures";
import { IS_MAC } from "./platform";
import { useSettings } from "./settings";
import { ICON } from "./ui";

const TIP_INDEX_KEY = "sp.tipIndex";

function initialTipIndex(count: number): number {
  if (typeof localStorage === "undefined") return 0;
  try {
    const raw = Number(localStorage.getItem(TIP_INDEX_KEY) ?? "0");
    const idx = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) % count : 0;
    localStorage.setItem(TIP_INDEX_KEY, String((idx + 1) % count));
    return idx;
  } catch {
    return 0;
  }
}

interface Props {
  onOpenHelp: () => void;
  onDismiss: () => void;
}

/**
 * 首页极简单行功能小贴士条：每次启动轮换一条实用技巧，可点击下一条、
 * 打开完整使用指南，或一键关闭（可在设置中重新开启）。
 *
 * Subtle single-line rotating feature tip strip for Home views.
 */
export function HomeTipsBar({ onOpenHelp, onDismiss }: Props) {
  const { t } = useTranslation();
  const keys = tipKeys({ panorama: IS_MAC && panoramaOn(useSettings()), videoSkim: IS_MAC });
  const [index, setIndex] = useState<number>(() => initialTipIndex(keys.length));

  const nextTip = () => setIndex((i) => (i + 1) % keys.length);

  return (
    <div
      data-tour="tips-bar"
      className="flex items-center gap-2 rounded-md border border-border-color/70 bg-bg-secondary/60 px-3 py-1.5 text-xs text-text-secondary"
    >
      <Lightbulb size={ICON.xs} className="shrink-0 text-accent" />
      <button
        type="button"
        onClick={nextTip}
        title={t("tips.nextTip")}
        className="min-w-0 flex-1 truncate text-left transition-colors hover:text-text-primary"
      >
        {t(keys[index % keys.length])}
      </button>
      <button
        type="button"
        onClick={nextTip}
        aria-label={t("tips.nextTip")}
        title={t("tips.nextTip")}
        className="shrink-0 rounded-sm p-0.5 text-text-tertiary hover:bg-surface hover:text-text-primary"
      >
        <ChevronRight size={ICON.xs} />
      </button>
      <button
        type="button"
        onClick={onOpenHelp}
        className="flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-0.5 text-2xs text-text-tertiary hover:bg-surface hover:text-text-primary"
      >
        <HelpCircle size={ICON.xs} />
        <span>{t("tips.moreGuide")}</span>
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t("tips.dismiss")}
        title={t("tips.dismiss")}
        className="shrink-0 rounded-sm p-0.5 text-text-tertiary hover:bg-surface hover:text-text-primary"
      >
        <X size={ICON.xs} />
      </button>
    </div>
  );
}
