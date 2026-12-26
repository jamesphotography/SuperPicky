/**
 * 设置窗口里的选鸟内容：「选片」「实验室」两页、常规页里的两项、关于页里的统计开关和引擎检查。
 * The culling parts of the settings window: two pages, two general settings, and the About sections.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bird, FlaskConical, type LucideIcon } from "lucide-react";
import { superpickyTelemetry } from "../api";
import { engineConfigJobs } from "../engineConfigSaver";
import { EngineDoctorPanel } from "../EngineDoctorPanel";
import { EngineSettingsPage } from "../EngineSettingsPage";
import { errorText } from "../errorText";
import { LabsSettingsPage } from "../LabsSettingsPage";
import { LightroomSettings } from "../LightroomSettings";
import { SettingRow } from "../SettingRow";
import { updateSettings, useSettings, type Settings } from "../settings";
import { getSuperPickyConfig } from "../superpickyRunner";
import { SegmentedControl, Switch } from "../ui";
import { CustomRaritySetting } from "./Rarity";
import type { CullingSettingsProps } from "./types";

export type CullingSettingsPageId = "superpicky" | "labs";

/** 设置窗口里属于选鸟的页，按显示顺序 / The culling pages of the settings window, in display order. */
export const cullingSettingsPages: {
  id: CullingSettingsPageId;
  icon: LucideIcon;
  render: (props: CullingSettingsProps) => ReactNode;
}[] = [
  {
    id: "superpicky",
    icon: Bird,
    render: () => (
      <div className="flex flex-col gap-4">
        <EngineSettingsPage />
        <CustomRaritySetting />
      </div>
    ),
  },
  { id: "labs", icon: FlaskConical, render: (props) => <LabsSettingsPage {...props} /> },
];

/** 启动时先显示选鸟首页还是看图首页 / Which home page to start with. */
export function StartupModeSetting({ onChange }: { onChange: (mode: Settings["startupMode"]) => void }) {
  const { t } = useTranslation();
  const settings = useSettings();
  return (
    <SettingRow label={t("settings.startupMode")}>
      <SegmentedControl
        options={[
          { id: "cull", label: t("workbench.modeCull") },
          { id: "browse", label: t("workbench.modeBrowse") },
        ]}
        value={settings.startupMode}
        onChange={(startupMode) => {
          updateSettings({ startupMode });
          onChange(startupMode);
        }}
      />
    </SettingRow>
  );
}

/** 网格缩略图按鸟裁剪 / Crop grid thumbnails to the bird. */
export function BirdCropSetting() {
  const { t } = useTranslation();
  const settings = useSettings();
  return (
    <div className="flex flex-col gap-1">
      <Switch
        checked={settings.gridBirdCrop}
        onChange={(gridBirdCrop) => updateSettings({ gridBirdCrop })}
        label={t("settings.gridBirdCrop")}
      />
      <span className="pl-9 text-xs text-text-tertiary">{t("settings.gridBirdCropDesc")}</span>
      <span className="pl-9 text-xs text-text-tertiary">{t("settings.gridBirdCropSpeed")}</span>
      <Switch
        checked={settings.birdLiftAuto}
        onChange={(birdLiftAuto) => updateSettings({ birdLiftAuto })}
        label={t("settings.birdLiftAuto")}
      />
      <span className="pl-9 text-xs text-text-tertiary">{t("settings.birdLiftAutoDesc")}</span>
    </div>
  );
}

/** 「外部应用」页里的选鸟内容：Lightroom 识鸟插件 / On the Apps page: the Lightroom bird ID plug-in. */
export function CullingAppSettings() {
  return <LightroomSettings />;
}

/** 关于页致谢的模型和数据 / Models and data credited on the About page. */
export const cullingAcknowledgments: readonly { name: string; descKey: string; url: string }[] = [
  {
    name: "BirdTrace FastViT-MA36 (Warden)",
    descKey: "about.ackBirdTrace",
    url: "https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K",
  },
  {
    name: "AviList v2025",
    descKey: "about.ackAviList",
    url: "https://doi.org/10.2173/avilist.v2025",
  },
];

/** 关于页的匿名统计开关和引擎检查 / The usage-statistics switch and engine check on the About page. */
export function CullingAboutSections() {
  const { t } = useTranslation();
  // null: still reading, or the engine has no statistics (then the switch is not shown).
  const [telemetry, setTelemetry] = useState<boolean | null>(null);
  const [telemetryError, setTelemetryError] = useState<string | null>(null);
  useEffect(() => {
    void superpickyTelemetry("status", getSuperPickyConfig())
      .then(setTelemetry)
      .catch(() => setTelemetry(null));
  }, []);
  const switchTelemetry = (on: boolean) => {
    setTelemetry(on);
    setTelemetryError(null);
    void engineConfigJobs(() => superpickyTelemetry(on ? "on" : "off", getSuperPickyConfig()))
      .then(setTelemetry)
      .catch((e) => {
        setTelemetry(!on);
        setTelemetryError(errorText(e));
      });
  };

  return (
    <>
      {/* 4. Anonymous usage statistics */}
      {telemetry !== null && (
        <section className="flex flex-col gap-1.5">
          <Switch checked={telemetry} onChange={switchTelemetry} label={t("about.telemetryLabel")} />
          <p className="m-0 text-xs leading-relaxed text-text-tertiary">{t("about.telemetryDesc")}</p>
          {telemetryError && <p className="m-0 text-xs text-danger">{telemetryError}</p>}
        </section>
      )}

      {/* 5. Engine Health Diagnostics */}
      <section className="flex flex-col gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          {t("settingsWindow.engineHealth")}
        </span>
        <EngineDoctorPanel />
      </section>
    </>
  );
}
