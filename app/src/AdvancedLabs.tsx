import { errorText } from "./errorText";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { aestheticsProbe, aestheticsUnloadModel, panoProbe, type PanoProbeStatus } from "./api";
import { HUGIN_INSTALL_CMD } from "./PanoramaDialog";
import { IS_MAC } from "./platform";
import { getSettings, updateSettings, useSettings } from "./settings";
import { Button, Switch } from "./ui";

/**
 * 实验室底部的「高级」一栏：接片与风光美学，解锁后才显示。打开时检查所需组件是否就绪。
 *
 * The "Advanced" block at the bottom of Labs (panorama, landscape aesthetics), shown once
 * unlocked. Turning a feature on checks that the components it needs are there.
 *
 * @param aestheticsRunning - 正在打分，此时不能关闭 / Scoring is running, so it cannot be turned off.
 */
export function AdvancedLabs({ aestheticsRunning }: { aestheticsRunning: boolean }) {
  const { t } = useTranslation();
  const { labPanorama, labAesthetics } = useSettings();

  return (
    <div className="flex flex-col gap-3 rounded-md border border-border-color bg-bg-primary/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-text-secondary">{t("settings.advancedLabs")}</span>
        <Button
          size="sm"
          variant="ghost"
          disabled={aestheticsRunning}
          onClick={() => updateSettings({ advancedUnlocked: false, labPanorama: false, labAesthetics: false })}
        >
          {t("settings.advancedHide")}
        </Button>
      </div>

      {IS_MAC && (
        <div className="flex flex-col gap-1">
          <Switch
            checked={labPanorama}
            onChange={(v) => updateSettings({ labPanorama: v })}
            label={t("settings.labPanorama")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("settings.labPanoramaDesc")}</span>
          {labPanorama && <HuginStatus />}
        </div>
      )}

      <div className="flex flex-col gap-1">
        <Switch
          checked={labAesthetics}
          disabled={aestheticsRunning}
          onChange={(v) => updateSettings({ labAesthetics: v })}
          label={t("settings.labAesthetics")}
        />
        <span className="pl-9 text-xs text-text-tertiary">{t("settings.labAestheticsDesc")}</span>
        {aestheticsRunning && (
          <span className="pl-9 text-xs text-warning">{t("settings.labAestheticsRunning")}</span>
        )}
        {labAesthetics && <OmlxSettings />}
      </div>
    </div>
  );
}

/** Hugin 没装好时说明怎么装 / How to install Hugin, when it is missing. */
function HuginStatus() {
  const { t } = useTranslation();
  const [probe, setProbe] = useState<PanoProbeStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    panoProbe()
      .then((p) => live && setProbe(p))
      .catch((e) => live && setError(errorText(e)));
    return () => {
      live = false;
    };
  }, []);

  if (error) return <span className="break-all pl-9 text-xs text-warning">{error}</span>;
  if (!probe || probe.missing.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 pl-9 text-xs text-warning">
      <span>{t("pano.toolchain.body")}</span>
      <code className="select-text rounded bg-bg-primary px-2 py-1 font-mono text-text-primary">{HUGIN_INSTALL_CMD}</code>
    </div>
  );
}

/** oMLX 的地址、模型和连接状态 / oMLX address, model and connection state. */
function OmlxSettings() {
  const { t } = useTranslation();
  const settings = useSettings();
  const [problem, setProblem] = useState<string | null>(null);
  const [unloading, setUnloading] = useState(false);
  const [unloadMsg, setUnloadMsg] = useState<string | null>(null);

  const check = useCallback(() => {
    const { omlxBaseUrl: baseUrl, aestheticsModelId: modelId } = getSettings();
    // 空目录：只问服务和模型，不扫照片 / Empty folder: asks about the service only, scans no photos.
    aestheticsProbe("", false, { baseUrl, modelId })
      .then((r) => {
        if (!r.ok) setProblem([t("aesthetics.omlxOffline"), r.error].filter(Boolean).join(" "));
        else setProblem(r.modelAvailable ? null : t("aesthetics.modelMissing", { model: modelId }));
      })
      .catch((e) => setProblem(errorText(e)));
  }, [t]);
  useEffect(check, [check]);

  const unload = () => {
    setUnloading(true);
    setUnloadMsg(null);
    void aestheticsUnloadModel({ baseUrl: settings.omlxBaseUrl, modelId: settings.aestheticsModelId })
      .then(() => setUnloadMsg(t("aesthetics.unloadNowOk")))
      .catch((e) => setUnloadMsg(errorText(e)))
      .finally(() => setUnloading(false));
  };

  return (
    <div className="flex flex-col gap-1.5 pl-9">
      {problem && <span className="break-all text-xs text-warning">{problem}</span>}
      <label className="flex flex-col gap-0.5 text-xs text-text-tertiary">
        <span>{t("aesthetics.settingsUrl")}</span>
        <input
          type="text"
          value={settings.omlxBaseUrl}
          onChange={(e) => updateSettings({ omlxBaseUrl: e.target.value })}
          onBlur={check}
          className="rounded bg-bg-primary/60 px-2 py-1 font-mono text-xs text-text-primary outline-none focus:ring-1 focus:ring-accent"
        />
      </label>
      <label className="flex flex-col gap-0.5 text-xs text-text-tertiary">
        <span>{t("aesthetics.settingsModel")}</span>
        <input
          type="text"
          value={settings.aestheticsModelId}
          onChange={(e) => updateSettings({ aestheticsModelId: e.target.value })}
          onBlur={check}
          className="rounded bg-bg-primary/60 px-2 py-1 font-mono text-xs text-text-primary outline-none focus:ring-1 focus:ring-accent"
        />
      </label>
      <Switch
        checked={settings.aestheticsAutoUnloadOther}
        onChange={(v) => updateSettings({ aestheticsAutoUnloadOther: v })}
        label={t("aesthetics.settingsAutoUnload")}
      />
      <div className="flex items-center gap-2">
        <Button size="sm" variant="ghost" disabled={unloading} onClick={unload}>
          {unloading ? t("aesthetics.unloadingNow") : t("aesthetics.unloadNow")}
        </Button>
        {unloadMsg && <span className="break-all text-xs text-text-secondary">{unloadMsg}</span>}
      </div>
    </div>
  );
}
