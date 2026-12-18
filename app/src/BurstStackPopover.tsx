import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Layers, RotateCcw } from "lucide-react";
import clsx from "clsx";
import {
  burstControlMode,
  burstGapThresholdMs,
  DEFAULT_BURST_FPS,
  DEFAULT_BURST_MIN_COUNT,
  MAX_BURST_FPS,
  MAX_BURST_MIN_COUNT,
  MIN_BURST_FPS,
  MIN_BURST_MIN_COUNT,
} from "./burstStack";
import { ICON } from "./ui";

export interface BurstStackControlProps {
  enabled: boolean;
  fps: number;
  minCount: number;
  stackCount: number;
  stackedPhotoCount: number;
  culledCount: number;
  otherCount: number;
  loading: boolean;
  showLabel: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  onChangeFps: (fps: number) => void;
  onChangeMinCount: (minCount: number) => void;
  onExpandAll: () => void;
  onCollapseAll: () => void;
}

export function BurstStackButton(p: BurstStackControlProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const gapMs = burstGapThresholdMs(p.fps);
  const mode = burstControlMode(p.culledCount, p.otherCount);
  const slidersDisabled = mode === "engineOnly";

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        title={t("burstStack.tooltip")}
        aria-label={t("burstStack.tooltip")}
        aria-pressed={p.enabled}
        aria-expanded={open}
        onClick={() => {
          if (!p.enabled) {
            p.onToggleEnabled(true);
            setOpen(true);
          } else {
            setOpen((v) => !v);
          }
        }}
        className={clsx(
          "flex shrink-0 items-center justify-center rounded-md transition-colors",
          p.showLabel ? "flex-col gap-0.5 px-1.5 py-0.5" : "h-7 min-w-7 gap-1 px-1.5",
          p.enabled
            ? "bg-select/20 text-select hover:bg-select/30"
            : "text-text-secondary hover:bg-surface hover:text-text-primary",
        )}
      >
        <span className="flex items-center gap-1">
          <Layers size={ICON.sm} className={p.enabled ? "text-select" : undefined} />
          {p.enabled && p.stackCount > 0 && (
            <span className="tabular text-2xs font-medium leading-none">{p.stackCount}</span>
          )}
        </span>
        {p.showLabel && <span className="text-2xs leading-none">{t("burstStack.button")}</span>}
      </button>

      {open && (
        <div className="absolute left-0 top-full z-40 mt-1.5 w-72 whitespace-normal rounded-lg border border-border-color bg-bg-secondary p-3 text-xs text-text-primary shadow-xl">
          <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-border-color">
            <label className="flex cursor-pointer items-center gap-2 font-medium text-text-primary">
              <input
                type="checkbox"
                checked={p.enabled}
                onChange={(e) => p.onToggleEnabled(e.target.checked)}
                className="accent-select"
              />
              <span>{t("burstStack.enabled")}</span>
            </label>
            <button
              type="button"
              title={t("burstStack.reset")}
              disabled={slidersDisabled}
              onClick={() => {
                p.onChangeFps(DEFAULT_BURST_FPS);
                p.onChangeMinCount(DEFAULT_BURST_MIN_COUNT);
              }}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-text-secondary hover:bg-surface hover:text-text-primary disabled:pointer-events-none disabled:opacity-40"
            >
              <RotateCcw size={ICON.xs} />
              <span>{t("burstStack.reset")}</span>
            </button>
          </div>

          <div className="mt-2.5 space-y-3">
            {mode === "mixed" && (
              <p className="m-0 text-2xs text-text-tertiary">
                {t("burstStack.engineMixed", { culled: p.culledCount, others: p.otherCount })}
              </p>
            )}
            {mode === "engineOnly" && (
              <p className="m-0 text-2xs text-text-tertiary">
                {t("burstStack.engineAll")}
              </p>
            )}
            <div className={clsx("space-y-3", slidersDisabled && "opacity-40")}>
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-text-secondary">{t("burstStack.fpsLabel")}</span>
                  <span className="tabular font-medium text-text-primary">
                    {p.fps} {t("burstStack.fpsUnit")}{" "}
                    <span className="font-normal text-text-tertiary">({t("burstStack.gapHint", { ms: gapMs })})</span>
                  </span>
                </div>
                <input
                  type="range"
                  min={MIN_BURST_FPS}
                  max={MAX_BURST_FPS}
                  step={1}
                  value={p.fps}
                  disabled={slidersDisabled}
                  onChange={(e) => p.onChangeFps(Number(e.target.value))}
                  className="w-full accent-select"
                />
                <div className="mt-1 flex justify-between text-2xs text-text-tertiary">
                  {[5, 10, 15, 20, 30].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      disabled={slidersDisabled}
                      onClick={() => p.onChangeFps(preset)}
                      className={clsx(
                        "rounded px-1.5 py-0.5 transition-colors disabled:pointer-events-none",
                        p.fps === preset
                          ? "bg-select/20 font-medium text-select"
                          : "hover:bg-surface hover:text-text-primary",
                      )}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <span className="text-text-secondary">{t("burstStack.minCountLabel")}</span>
                  <span className="tabular font-medium text-text-primary">
                    {p.minCount} {t("burstStack.minCountUnit")}
                  </span>
                </div>
                <input
                  type="range"
                  min={MIN_BURST_MIN_COUNT}
                  max={MAX_BURST_MIN_COUNT}
                  step={1}
                  value={p.minCount}
                  disabled={slidersDisabled}
                  onChange={(e) => p.onChangeMinCount(Number(e.target.value))}
                  className="w-full accent-select"
                />
              </div>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between border-t border-border-color pt-2.5 text-2xs text-text-secondary">
            <span>
              {p.loading
                ? t("burstStack.loading")
                : p.stackCount > 0
                  ? t("burstStack.summary", { groups: p.stackCount, photos: p.stackedPhotoCount })
                  : t("burstStack.none")}
            </span>
          </div>

          {p.enabled && p.stackCount > 0 && (
            <div className="mt-2 flex items-center gap-1.5">
              <button
                type="button"
                onClick={p.onExpandAll}
                className="flex-1 rounded bg-surface px-2 py-1 text-center text-xs text-text-primary hover:bg-card-active"
              >
                {t("burstStack.expandAll")}
              </button>
              <button
                type="button"
                onClick={p.onCollapseAll}
                className="flex-1 rounded bg-surface px-2 py-1 text-center text-xs text-text-primary hover:bg-card-active"
              >
                {t("burstStack.collapseAll")}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
