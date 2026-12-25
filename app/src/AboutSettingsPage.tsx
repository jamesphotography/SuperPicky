import { openThirdPartyNotices } from "./api";
import { errorText } from "./errorText";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import { NO_TAPS, UNLOCK_TAPS, nextUnlockTap } from "./advancedFeatures";
import { getSettings, updateSettings, useSettings } from "./settings";
import { Code2, ExternalLink, Globe, Heart, RefreshCw, Scale, Users } from "lucide-react";
import { openExternalUrl, superpickyTelemetry } from "./api";
import appIcon from "./assets/app-icon.png";
import { EngineDoctorPanel } from "./EngineDoctorPanel";
import { engineConfigJobs } from "./engineConfigSaver";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, ICON, Switch } from "./ui";

interface Contributor {
  name: string;
  handle?: string;
  url?: string;
  roleKey?: string;
}

/**
 * 仓库全量 Git 历史与 GitHub Contributors API 汇总的真实人类贡献者名单（已按账号去重并排除自动机器人）。
 * Complete deduplicated list of human contributors from Git history and GitHub Contributors API.
 */
const CREATOR: Contributor = {
  name: "James Zhen Yu / 詹姆斯于震",
  handle: "@jamesphotography",
  url: "https://github.com/jamesphotography",
  roleKey: "about.roleCreator",
};

const CONTRIBUTORS: readonly Contributor[] = [
  {
    name: "Jordan Yu",
    handle: "@triple333sR9",
    url: "https://github.com/triple333sR9",
    roleKey: "about.roleModelTraining",
  },
  { name: "yblpoi", handle: "@yblpoi", url: "https://github.com/yblpoi" },
  { name: "Oscar Chen", handle: "@OscarKing888", url: "https://github.com/OscarKing888" },
  { name: "Leon", handle: "@xxxxxdfg", url: "https://github.com/xxxxxdfg" },
  { name: "thp2024", handle: "@thp2024", url: "https://github.com/thp2024" },
  { name: "orientaldollarbird", handle: "@orientaldollarbird", url: "https://github.com/orientaldollarbird" },
  { name: "Jianwen Chen (JCChan)", handle: "@jcchan23", url: "https://github.com/jcchan23" },
  { name: "Arunav Sanyal", handle: "@Khalian", url: "https://github.com/Khalian" },
  { name: "Christian Emilsson", handle: "@ChristianEmilsson", url: "https://github.com/ChristianEmilsson" },
  { name: "Bensonson", handle: "@Bensonson", url: "https://github.com/Bensonson" },
  { name: "Sun Jiao", handle: "@sun-jiao", url: "https://github.com/sun-jiao" },
  { name: "alkali", handle: "@alkalimc", url: "https://github.com/alkalimc" },
  { name: "lhy1024", handle: "@lhy1024", url: "https://github.com/lhy1024" },
  {
    name: "Al Caughey",
    handle: "@al-caughey",
    url: "https://github.com/al-caughey",
    roleKey: "about.roleCommunityQa",
  },
  { name: "lincleejun", handle: "@lincleejun", url: "https://github.com/lincleejun" },
];

const ACKNOWLEDGMENTS: readonly { name: string; descKey: string; url: string }[] = [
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

const WEBSITE_URL = "https://superpicky.app";
const REPO_URL = "https://github.com/jamesphotography/SuperPicky";
const SPONSORS_URL = "https://superpicky.app/sponsors.html";

/**
 * 「关于我们」设置页：展示品牌与版本、创始人、全部 GitHub/Git 贡献者名单、
 * 开源模型与数据致谢、官网/GitHub/赞助链接，以及内置引擎健康检查。
 *
 * Comprehensive About page listing brand & version, creator, all GitHub/Git
 * contributors, open-source model/data acknowledgments, project links, and
 * engine health diagnostics.
 */
export function AboutSettingsPage({ onCheckUpdates }: { onCheckUpdates?: () => void }) {
  const { t } = useTranslation();
  const [version, setVersion] = useState<string | null>(null);
  const [justUnlocked, setJustUnlocked] = useState(false);
  const taps = useRef(NO_TAPS);

  /** 连点版本号解锁隐藏功能 / Repeated taps on the version unlock the hidden features. */
  const tapVersion = () => {
    if (getSettings().advancedUnlocked) return;
    taps.current = nextUnlockTap(taps.current, Date.now());
    if (taps.current.count < UNLOCK_TAPS) return;
    taps.current = NO_TAPS;
    updateSettings({ advancedUnlocked: true });
    setJustUnlocked(true);
  };

  useEffect(() => {
    void getVersion()
      .then(setVersion)
      .catch(() => setVersion(null));
  }, []);

  const { autoCheckUpdates } = useSettings();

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
    <div className="flex flex-col gap-5 pb-2">
      {/* 1. Brand Hero */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border-color bg-bg-primary/50 p-4">
        <div className="flex items-center gap-3.5">
          <img
            src={appIcon}
            alt={t("app.brandTitle")}
            className="h-12 w-12 shrink-0 rounded-xl border border-border-color shadow-sm"
            draggable={false}
          />
          <div className="flex flex-col gap-0.5">
            <div className="flex items-baseline gap-2">
              <span className="text-base font-semibold text-text-primary">
                {t("app.brandTitle")}
              </span>
              {version && (
                <button
                  type="button"
                  onClick={tapVersion}
                  className="cursor-default rounded-full bg-accent/15 px-2 py-0.5 text-2xs font-medium text-accent"
                >
                  v{version}
                </button>
              )}
              {justUnlocked && <span className="text-2xs text-success">{t("about.advancedUnlocked")}</span>}
            </div>
            <span className="text-xs text-text-secondary">{t("about.tagline")}</span>
            <span className="text-2xs text-text-tertiary">{t("about.licenseLine")}</span>
          </div>
        </div>

        {onCheckUpdates && (
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={onCheckUpdates}>
            {t("update.checkBtn")}
          </Button>
        )}
      </section>

      <section className="flex flex-col gap-1.5">
        <Switch
          checked={autoCheckUpdates}
          onChange={(on) => updateSettings({ autoCheckUpdates: on })}
          label={t("update.autoLabel")}
        />
        <p className="m-0 text-xs leading-relaxed text-text-tertiary">{t("update.autoDesc")}</p>
      </section>

      {/* Quick external links */}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" icon={Globe} onClick={() => void openExternalUrl(WEBSITE_URL)}>
          {t("about.linkWebsite")}
        </Button>
        <Button size="sm" variant="secondary" icon={Code2} onClick={() => void openExternalUrl(REPO_URL)}>
          {t("about.linkGitHub")}
        </Button>
        <Button size="sm" variant="secondary" icon={Heart} onClick={() => void openExternalUrl(SPONSORS_URL)}>
          {t("about.linkSponsors")}
        </Button>
        <Button size="sm" variant="secondary" icon={Scale} onClick={() => void openThirdPartyNotices().catch(() => {})}>
          {t("about.thirdParty")}
        </Button>
      </div>

      {/* 2. Creator & All GitHub Contributors */}
      <section className="flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-text-tertiary">
            <Users size={ICON.xs} />
            {t("about.contributorsTitle", { count: CONTRIBUTORS.length + 1 })}
          </span>
          <span className="text-2xs text-text-tertiary">{t("about.contributorsHint")}</span>
        </div>

        {/* Creator highlight card */}
        <button
          type="button"
          onClick={() => CREATOR.url && void openExternalUrl(CREATOR.url)}
          className="flex items-center justify-between gap-3 rounded-lg border border-accent/35 bg-accent/5 px-3.5 py-2.5 text-left transition-colors hover:border-accent/60 hover:bg-accent/10"
        >
          <div className="flex flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-text-primary">{CREATOR.name}</span>
              <span className="rounded-sm bg-accent/15 px-1.5 py-0.5 text-2xs font-medium text-accent">
                {t("about.roleCreator")}
              </span>
            </div>
            <span className="text-xs text-text-tertiary">{CREATOR.handle}</span>
          </div>
          <ExternalLink size={ICON.xs} className="shrink-0 text-text-tertiary" />
        </button>

        {/* All GitHub / Git contributors grid */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {CONTRIBUTORS.map((c) => {
            const inner = (
              <>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-text-primary">{c.name}</span>
                    {c.roleKey && (
                      <span className="shrink-0 rounded-sm bg-accent/15 px-1.5 py-0.5 text-2xs font-medium text-accent">
                        {t(c.roleKey)}
                      </span>
                    )}
                  </div>
                  {c.handle && (
                    <span className="truncate text-2xs text-text-tertiary">{c.handle}</span>
                  )}
                </div>
                {c.url && <ExternalLink size={ICON.xs} className="shrink-0 text-text-tertiary" />}
              </>
            );
            return c.url ? (
              <button
                key={c.handle ?? c.name}
                type="button"
                onClick={() => void openExternalUrl(c.url!)}
                className="flex items-center justify-between gap-2 rounded-md border border-border-color bg-bg-primary/50 px-2.5 py-2 text-left transition-colors hover:border-accent/50 hover:bg-surface"
              >
                {inner}
              </button>
            ) : (
              <div
                key={c.name}
                className="flex items-center justify-between gap-2 rounded-md border border-border-color bg-bg-primary/40 px-2.5 py-2"
              >
                {inner}
              </div>
            );
          })}
        </div>

        <p className="m-0 text-2xs leading-relaxed text-text-tertiary">
          {t("about.communityThanks")}
        </p>
      </section>

      {/* 3. Open-Source Models, Data & Tech Stack */}
      <section className="flex flex-col gap-2">
        <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-text-tertiary">
          <Scale size={ICON.xs} />
          {t("about.creditsTitle")}
        </span>
        <div className="flex flex-col gap-1.5 rounded-lg border border-border-color bg-bg-primary/40 p-3">
          {ACKNOWLEDGMENTS.map((ack) => (
            <button
              key={ack.name}
              type="button"
              onClick={() => void openExternalUrl(ack.url)}
              className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface"
            >
              <div className="flex min-w-0 flex-col">
                <span className="text-xs font-medium text-text-primary">{ack.name}</span>
                <span className="text-2xs text-text-tertiary">{t(ack.descKey)}</span>
              </div>
              <ExternalLink size={ICON.xs} className="shrink-0 text-text-tertiary" />
            </button>
          ))}
          <div className="border-t border-border-color/60 px-2 pt-2 text-2xs text-text-tertiary">
            {t("about.techStack")}
          </div>
        </div>
      </section>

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
    </div>
  );
}
