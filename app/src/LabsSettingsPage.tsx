import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BarChart3, Film } from "lucide-react";
import { AdvancedLabs } from "./AdvancedLabs";
import { superpickyProbe, type SuperPickyProbeStatus } from "./api";
import { updateSettings, useSettings } from "./settings";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, Switch } from "./ui";

/**
 * 实验室设置页：集中管理默认关闭的实验功能开关，并探测内置引擎是否具备对应能力。
 * Labs settings page: holds experimental feature toggles (off by default) and probes engine capabilities.
 */
export function LabsSettingsPage({
  onOpenVideoAnalysis,
  onOpenStats,
  aestheticsRunning = false,
}: {
  onOpenVideoAnalysis?: () => void;
  onOpenStats?: () => void;
  aestheticsRunning?: boolean;
}) {
  const { t } = useTranslation();
  const settings = useSettings();
  const [probe, setProbe] = useState<SuperPickyProbeStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    void superpickyProbe(getSuperPickyConfig())
      .then((res) => {
        if (!cancelled) setProbe(res);
      })
      .catch(() => {
        if (!cancelled) setProbe(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const reportUnsupported = probe?.status === "ready" && !probe.capabilities.includes("report");
  const ebirdUnsupported = probe?.status === "ready" && !probe.capabilities.includes("export-ebird");

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-xs text-text-tertiary">{t("settings.labsIntro")}</p>

      <div className="flex flex-col gap-3 rounded-md border border-border-color bg-bg-primary/40 p-3">
        <div className="flex flex-col gap-1 border-b border-border-color pb-3">
          <Switch
            checked={settings.labGridBirdCrop}
            onChange={(v) => updateSettings({ labGridBirdCrop: v })}
            label={t("settings.labGridBirdCrop")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("settings.labGridBirdCropDesc")}</span>
          <span className="pl-9 text-xs text-warning">{t("settings.labGridBirdCropSpeed")}</span>
        </div>

        <div className="flex flex-col gap-1">
          <Switch
            checked={settings.labReportExport}
            onChange={(v) => updateSettings({ labReportExport: v })}
            label={t("settings.labReportExport")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("settings.labReportExportDesc")}</span>
          {reportUnsupported && (
            <span className="pl-9 text-xs text-warning">{t("settings.labsEngineTooOld")}</span>
          )}
        </div>

        <div className="flex flex-col gap-1">
          <Switch
            checked={settings.labEbirdExport}
            onChange={(v) => updateSettings({ labEbirdExport: v })}
            label={t("settings.labEbirdExport")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("settings.labEbirdExportDesc")}</span>
          {ebirdUnsupported && (
            <span className="pl-9 text-xs text-warning">{t("settings.labsEngineTooOld")}</span>
          )}
        </div>

        <div className="flex flex-col gap-1.5 border-t border-border-color pt-3">
          <div className="flex items-center justify-between gap-2">
            <Switch
              checked={settings.labVideoAnalysis}
              onChange={(v) => updateSettings({ labVideoAnalysis: v })}
              label={t("settings.labVideoAnalysis")}
            />
            {settings.labVideoAnalysis && onOpenVideoAnalysis && (
              <Button size="sm" variant="secondary" icon={Film} onClick={onOpenVideoAnalysis}>
                {t("videoLab.openBtn")}
              </Button>
            )}
          </div>
          <span className="pl-9 text-xs text-text-tertiary">{t("settings.labVideoAnalysisDesc")}</span>
        </div>

        <div className="flex flex-col gap-1.5 border-t border-border-color pt-3">
          <div className="flex items-center justify-between gap-2">
            <Switch
              checked={settings.labBirdStats}
              onChange={(v) => updateSettings({ labBirdStats: v })}
              label={t("settings.labBirdStats")}
            />
            {settings.labBirdStats && onOpenStats && (
              <Button size="sm" variant="secondary" icon={BarChart3} onClick={onOpenStats}>
                {t("settings.labBirdStatsOpen")}
              </Button>
            )}
          </div>
          <span className="pl-9 text-xs text-text-tertiary">{t("settings.labBirdStatsDesc")}</span>
        </div>
      </div>

      {settings.advancedUnlocked && <AdvancedLabs aestheticsRunning={aestheticsRunning} />}
    </div>
  );
}
