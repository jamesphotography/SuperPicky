import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { clearThumbCache, purgeThumbCache, thumbCacheSize } from "./api";
import { updateSettings, useSettings } from "./settings";
import { Button } from "./ui/Button";

const AGES: { days: number | null; key: string }[] = [
  { days: 30, key: "settings.days30" },
  { days: 90, key: "settings.days90" },
  { days: 180, key: "settings.days180" },
  { days: 365, key: "settings.days365" },
  { days: null, key: "settings.never" },
];

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${Math.round(n / 1e6)} MB`;
}

/** Grid thumbnail disk cache: size, clear, and the not-viewed-for purge age. */
export function ThumbCacheSettings() {
  const { t } = useTranslation();
  const settings = useSettings();
  const [size, setSize] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void thumbCacheSize().then(setSize, () => setSize(null));
  }, []);

  const run = async (op: () => Promise<number>) => {
    setBusy(true);
    try {
      await op();
    } catch (e) {
      console.error("thumbnail cache:", e);
    }
    setSize(await thumbCacheSize().catch(() => null));
    setBusy(false);
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-text-secondary">
          {t("settings.thumbCache")} {size === null ? "—" : formatBytes(size)}
        </span>
        <Button size="sm" disabled={busy || !size} onClick={() => void run(clearThumbCache)}>
          {t("settings.thumbCacheClear")}
        </Button>
      </div>
      <span className="text-[11px] text-text-tertiary">{t("settings.thumbCacheHint")}</span>
      <label className="flex items-center justify-between gap-2 text-xs text-text-secondary">
        {t("settings.thumbCacheMaxAge")}
        <select
          value={settings.thumbCacheMaxDays ?? "never"}
          disabled={busy}
          onChange={(e) => {
            const days = e.target.value === "never" ? null : Number(e.target.value);
            updateSettings({ thumbCacheMaxDays: days });
            if (days !== null) void run(() => purgeThumbCache(days));
          }}
          className="h-6 rounded bg-bg-primary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent"
        >
          {AGES.map((a) => (
            <option key={a.key} value={a.days ?? "never"}>
              {t(a.key)}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}
