import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getVersion } from "@tauri-apps/api/app";
import clsx from "clsx";
import appIcon from "./assets/app-icon.png";
import saltLakeImg from "./assets/splash/salt-lake.webp";
import starsImg from "./assets/splash/stars.webp";
import auroraImg from "./assets/splash/aurora.webp";
import senjaImg from "./assets/splash/senja.webp";

interface SplashPhoto {
  src: string;
  titleKey: string;
  categoryKey: string;
}

const SPLASH_PHOTOS: readonly SplashPhoto[] = [
  { src: saltLakeImg, titleKey: "splash.photoSaltLake", categoryKey: "splash.catAerial" },
  { src: starsImg, titleKey: "splash.photoStars", categoryKey: "splash.catAstro" },
  { src: auroraImg, titleKey: "splash.photoAurora", categoryKey: "splash.catAurora" },
  { src: senjaImg, titleKey: "splash.photoSenja", categoryKey: "splash.catLandscape" },
];

const SPLASH_INDEX_KEY = "sp.splashIndex";

/**
 * 读取并递增启动图轮播索引，保证每次启动展示不同的摄影作品。
 *
 * Reads and advances the persisted splash photo index so each launch
 * rotates cleanly through the curated photography showcase.
 */
function nextSplashPhoto(): SplashPhoto {
  if (typeof localStorage === "undefined") return SPLASH_PHOTOS[0];
  try {
    const raw = Number(localStorage.getItem(SPLASH_INDEX_KEY) ?? "0");
    const idx = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) % SPLASH_PHOTOS.length : 0;
    localStorage.setItem(SPLASH_INDEX_KEY, String((idx + 1) % SPLASH_PHOTOS.length));
    return SPLASH_PHOTOS[idx];
  } catch {
    return SPLASH_PHOTOS[0];
  }
}

interface Props {
  /** Called once the splash fade-out finishes or the user dismisses it. */
  onDone: () => void;
  /** Visible duration in milliseconds before starting the fade-out. */
  durationMs?: number;
}

/**
 * PS / Lightroom 风格的启动画面浮层：
 * - 不阻塞主程序后台初始化（目录树、数据库、索引并行加载）；
 * - 默认约 1.9 秒后平滑淡出，点击任意处或按 Esc/Enter/Space 立即跳过；
 * - 展示航拍、星空、极光与风光作品，传递「全题材极速看图 + 智能选鸟」定位。
 *
 * Non-blocking PS/LR-style startup splash card overlay. Rotates across curated
 * aerial, astrophotography, aurora, and landscape works; auto-fades after ~1.9s
 * and dismisses immediately on click or Escape/Enter/Space.
 */
export function SplashScreen({ onDone, durationMs = 2600 }: Props) {
  const { t } = useTranslation();
  const [photo] = useState<SplashPhoto>(() => nextSplashPhoto());
  const [version, setVersion] = useState<string>("");
  const [fading, setFading] = useState(false);
  const [fastDismiss, setFastDismiss] = useState(false);

  useEffect(() => {
    void getVersion()
      .then((v) => setVersion(v))
      .catch(() => {});
  }, []);

  useEffect(() => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      onDone();
    };
    const fadeTimer = window.setTimeout(() => {
      setFading(true);
    }, durationMs);
    const doneTimer = window.setTimeout(finish, durationMs + 1020);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " " || e.key === "Enter") {
        e.preventDefault();
        setFastDismiss(true);
        setFading(true);
        window.setTimeout(finish, 320);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(doneTimer);
      window.removeEventListener("keydown", onKey);
    };
  }, [durationMs, onDone]);

  const dismissNow = () => {
    setFastDismiss(true);
    setFading(true);
    window.setTimeout(onDone, 320);
  };

  return (
    <div
      role="dialog"
      aria-label={t("app.brandTitle")}
      onClick={dismissNow}
      className={clsx(
        "fixed inset-0 z-50 flex cursor-pointer items-center justify-center bg-black/55 backdrop-blur-xs transition-opacity ease-out",
        fastDismiss ? "duration-300" : "duration-1000",
        fading ? "pointer-events-none opacity-0" : "opacity-100",
      )}
    >
      <div className="relative w-[min(45rem,90vw)] overflow-hidden rounded-xl border border-white/15 bg-bg-secondary shadow-2xl">
        <div className="relative aspect-[16/10] w-full overflow-hidden bg-bg-primary">
          <img
            src={photo.src}
            alt={t(photo.titleKey)}
            className="h-full w-full object-cover select-none"
            draggable={false}
          />
          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-black/10" />

          {/* Top-right subtle category badge */}
          <div className="pointer-events-none absolute top-3.5 right-4 rounded-full border border-white/15 bg-black/45 px-2.5 py-0.5 text-2xs tracking-wide text-white/85 backdrop-blur-xs">
            {t(photo.categoryKey)}
          </div>

          {/* Bottom brand & photo credit bar */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 px-6 pb-5 pt-10">
            <div className="flex items-center gap-3.5">
              <img
                src={appIcon}
                alt=""
                className="h-12 w-12 rounded-xl border border-white/15 shadow-lg"
                draggable={false}
              />
              <div className="flex flex-col gap-0.5">
                <div className="flex items-baseline gap-2">
                  <span className="text-xl font-semibold tracking-tight text-white">
                    {t("app.brandTitle")}
                  </span>
                  {version && (
                    <span className="text-xs font-medium text-white/65">v{version}</span>
                  )}
                </div>
                <span className="text-xs text-white/80">{t("splash.tagline")}</span>
                <span className="text-2xs text-white/55">{t("splash.author")}</span>
              </div>
            </div>

            <div className="flex flex-col items-end gap-0.5 text-right">
              <span className="text-xs font-medium text-white/90">{t(photo.titleKey)}</span>
              <span className="text-2xs text-white/55">{t("splash.dismissHint")}</span>
            </div>
          </div>
        </div>

        {/* Subtle bottom progress bar */}
        <div className="h-0.5 w-full bg-white/10">
          <div className="h-full w-full origin-left animate-pulse bg-accent/80" />
        </div>
      </div>
    </div>
  );
}
