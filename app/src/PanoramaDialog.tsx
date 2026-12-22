import { errorText } from "./errorText";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Eye, Play, RefreshCw } from "lucide-react";
import clsx from "clsx";
import {
  onPanoProgress,
  panoCancel,
  panoDefaultOptions,
  panoProbe,
  panoRun,
  thumbUrl,
  type PanoFormat,
  type PanoLayout,
  type PanoOptions,
  type PanoPreset,
  type PanoProbeStatus,
  type PanoProgress,
  type PanoProjection,
  type PanoResolution,
} from "./api";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { Button, ErrorBanner, SegmentedControl, Switch } from "./ui";

const PRESETS: PanoPreset[] = ["landscapeOrDrone", "djiSphere360", "djiTinyPlanet", "milkyWayAstro", "architecture"];
const PROJECTIONS: PanoProjection[] = ["auto", "equirectangular", "cylindrical", "rectilinear", "stereographic"];
const ERROR_KEYS = ["toolchain", "busy", "cancelled", "overlap", "noMatch", "needTwo", "video", "stale"];
export const HUGIN_INSTALL_CMD = "brew install hugin";

type Toggle = "multiRow" | "fullScale" | "ignoreClouds" | "photometric" | "straighten" | "autoCrop";
const TOGGLES: Toggle[] = ["multiRow", "fullScale", "ignoreClouds", "photometric", "straighten", "autoCrop"];

interface Preview {
  url: string;
  layout: PanoLayout;
  crop: [number, number, number, number];
}

/** Backend errors are either `pano.error.<key>` or a raw message; null = show nothing. */
export function panoErrorText(raw: string, t: (k: string) => string): string | null {
  const key = raw.startsWith("pano.error.") ? raw.slice("pano.error.".length).trim() : null;
  if (key !== null && ERROR_KEYS.includes(key)) return key === "cancelled" ? null : t(`pano.error.${key}`);
  return raw;
}

interface Props {
  generation: number;
  indices: number[];
  onClose: () => void;
  onSaved: (path: string) => void;
  /** Dev only (BV_PANO=preview): run a quick preview as soon as the dialog opens. */
  autoPreview?: boolean;
}

export function PanoramaDialog({ generation, indices, onClose, onSaved, autoPreview }: Props) {
  const { t } = useTranslation();
  const [probe, setProbe] = useState<PanoProbeStatus | null>(null);
  const [probeErr, setProbeErr] = useState<string | null>(null);
  const [options, setOptions] = useState<PanoOptions | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<PanoProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [copied, setCopied] = useState(false);
  const runningRef = useRef(false);
  const autoRan = useRef(false);

  const runProbe = useCallback(() => {
    setProbeErr(null);
    void panoProbe()
      .then(setProbe)
      .catch((e) => setProbeErr(errorText(e)));
  }, []);

  useEffect(() => {
    runProbe();
    void panoDefaultOptions("landscapeOrDrone")
      .then(setOptions)
      .catch((e) => setProbeErr(errorText(e)));
  }, [runProbe]);

  useEffect(() => {
    const un = onPanoProgress((p) => setProgress(p));
    return () => {
      void un.then((f) => f());
    };
  }, []);

  const run = useCallback(
    async (isPreview: boolean) => {
      if (!options || runningRef.current) return;
      runningRef.current = true;
      setRunning(true);
      setError(null);
      setProgress(null);
      try {
        const out = await panoRun(generation, indices, options, isPreview);
        if (out.kind === "preview") setPreview({ url: out.url, layout: out.layout, crop: out.crop });
        else onSaved(out.path);
      } catch (e) {
        setError(panoErrorText(String(e), t));
      } finally {
        runningRef.current = false;
        setRunning(false);
        setProgress(null);
      }
    },
    [options, generation, indices, onSaved, t],
  );

  useEffect(() => {
    if (autoPreview && !autoRan.current && options && probe && probe.missing.length === 0) {
      autoRan.current = true;
      void run(true);
    }
  }, [autoPreview, options, probe, run]);

  const close = () => {
    if (runningRef.current) void panoCancel();
    onClose();
  };

  const patch = (p: Partial<PanoOptions>) => setOptions((o) => (o ? { ...o, ...p } : o));
  const choosePreset = (preset: PanoPreset) => {
    if (running) return;
    void panoDefaultOptions(preset)
      .then(setOptions)
      .catch((e) => setError(errorText(e)));
  };
  const copyCmd = () => {
    void navigator.clipboard.writeText(HUGIN_INSTALL_CMD).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const toolchainMissing = probe !== null && probe.missing.length > 0;
  const ext = options?.format === "tiff" ? "tif" : "dng";

  return (
    <DialogShell title={t("pano.title")} onClose={close} widthClass={DIALOG_WIDTH.panel}>
      {probeErr && <ErrorBanner message={probeErr} />}
      {toolchainMissing && probe ? (
        <div className="flex flex-col gap-3 rounded border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
          <div className="font-medium">{t("pano.toolchain.title")}</div>
          <p className="m-0 text-xs text-warning/90">{t("pano.toolchain.body")}</p>
          <div className="text-xs text-warning/80">
            {t("pano.toolchain.missing")}: <span className="font-mono">{probe.missing.join(", ")}</span>
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 select-text rounded bg-bg-primary px-2.5 py-1.5 font-mono text-xs text-text-primary">{HUGIN_INSTALL_CMD}</code>
            <Button size="sm" variant="secondary" icon={copied ? Check : Copy} onClick={copyCmd}>
              {copied ? t("error.copied") : t("pano.toolchain.copy")}
            </Button>
          </div>
          <div className="text-xs text-warning/80">
            {t("pano.toolchain.site")} <span className="select-text font-mono underline">https://hugin.sourceforge.io</span>
          </div>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={runProbe}>
              {t("pano.toolchain.recheck")}
            </Button>
            <Button size="sm" variant="ghost" onClick={close}>
              {t("pano.close")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex min-h-0 gap-4">
            {/* Left: preview */}
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="relative flex h-[23.75rem] items-center justify-center overflow-hidden rounded-md bg-bg-primary">
                {preview ? (
                  <PreviewImage preview={preview} showCrop={!!options?.autoCrop} />
                ) : (
                  <div className="flex h-full w-full flex-col justify-center gap-2 p-3">
                    <div className="flex gap-1.5 overflow-x-auto pb-1">
                      {indices.map((idx) => (
                        <img
                          key={idx}
                          src={thumbUrl(generation, idx, 0)}
                          alt=""
                          draggable={false}
                          className="h-36 w-auto shrink-0 rounded object-cover"
                        />
                      ))}
                    </div>
                    <div className="text-center text-xs text-text-tertiary">
                      {t("pano.selectedCount", { count: indices.length })}
                    </div>
                  </div>
                )}
                {preview && (
                  <span className="absolute left-2 top-2 rounded bg-black/60 px-2 py-0.5 text-xs font-medium text-white">
                    {t(`pano.layout.${preview.layout}`)}
                  </span>
                )}
              </div>
              <div className="text-xs text-text-tertiary">{t(preview ? "pano.previewNote" : "pano.previewHint")}</div>
            </div>

            {/* Right: settings */}
            <div className="flex w-72 shrink-0 flex-col gap-3 overflow-y-auto text-xs">
              <Section label={t("pano.preset")}>
                <div className="flex flex-col gap-1">
                  {PRESETS.map((p) => (
                    <button
                      key={p}
                      type="button"
                      disabled={running}
                      onClick={() => choosePreset(p)}
                      className={clsx(
                        "rounded-md px-2.5 py-1.5 text-left text-xs transition-colors disabled:opacity-50",
                        options?.preset === p
                          ? "bg-card-active font-medium text-text-primary"
                          : "bg-bg-primary text-text-secondary hover:text-text-primary",
                      )}
                    >
                      {t(`pano.presets.${p}`)}
                    </button>
                  ))}
                </div>
              </Section>

              {options && (
                <>
                  <Section label={t("pano.projection")}>
                    <select
                      value={options.projection}
                      disabled={running}
                      onChange={(e) => patch({ projection: e.target.value as PanoProjection })}
                      className="h-7 w-full rounded-md border border-border-color bg-bg-primary px-2 text-xs text-text-primary"
                    >
                      {PROJECTIONS.map((p) => (
                        <option key={p} value={p}>
                          {t(`pano.projections.${p}`)}
                        </option>
                      ))}
                    </select>
                  </Section>

                  <div className="flex flex-col gap-1.5">
                    {TOGGLES.map((k) => {
                      const noCeleste = k === "ignoreClouds" && probe !== null && !probe.celeste;
                      return (
                        <span key={k} title={noCeleste ? t("pano.celesteMissing") : undefined}>
                          <Switch
                            checked={options[k]}
                            disabled={running || noCeleste}
                            onChange={(v) => patch({ [k]: v })}
                            label={t(`pano.toggles.${k}`)}
                          />
                        </span>
                      );
                    })}
                  </div>

                  <Section label={t("pano.resolution")}>
                    <SegmentedControl<PanoResolution>
                      value={options.resolution}
                      onChange={(resolution) => !running && patch({ resolution })}
                      options={[
                        { id: "fast4K", label: t("pano.resolutions.fast4K") },
                        { id: "balanced8K", label: t("pano.resolutions.balanced8K") },
                        { id: "full", label: t("pano.resolutions.full") },
                      ]}
                    />
                    <div className="mt-1 text-xs leading-snug text-text-tertiary">{t("pano.resolutionHint")}</div>
                  </Section>

                  <Section label={t("pano.format")}>
                    <SegmentedControl<PanoFormat>
                      value={options.format}
                      onChange={(format) => !running && patch({ format })}
                      options={[
                        { id: "dng", label: "DNG" },
                        { id: "tiff", label: "TIFF" },
                      ]}
                    />
                    <div className="mt-1 text-xs leading-snug text-text-tertiary">{t("pano.formatHint", { ext })}</div>
                  </Section>
                </>
              )}
            </div>
          </div>

          {running && (
            <div className="flex flex-col gap-1.5 text-xs">
              <div className="flex items-center justify-between text-text-secondary">
                <span>
                  {progress ? t(`pano.stage.${progress.stage}`, { defaultValue: progress.stage }) : t("pano.stage.copy")}
                  {progress?.detail ? ` · ${progress.detail}` : ""}
                </span>
                {progress && <span className="tabular text-text-primary">{Math.round(progress.fraction * 100)}%</span>}
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-bg-primary">
                <div
                  className="h-full bg-warning transition-all duration-150"
                  style={{ width: `${Math.min(100, Math.round((progress?.fraction ?? 0.03) * 100))}%` }}
                />
              </div>
            </div>
          )}

          {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

          <div className="flex justify-end gap-2">
            {running ? (
              <Button variant="ghost" className="text-reject" onClick={() => void panoCancel()}>
                {t("pano.cancel")}
              </Button>
            ) : (
              <Button variant="ghost" onClick={close}>
                {t("pano.cancel")}
              </Button>
            )}
            <Button variant="secondary" icon={Eye} disabled={running || !options} onClick={() => void run(true)}>
              {t("pano.quickPreview")}
            </Button>
            <Button variant="primary" icon={Play} disabled={running || !options} onClick={() => void run(false)}>
              {t("pano.stitchSave")}
            </Button>
          </div>
        </div>
      )}
    </DialogShell>
  );
}

function Section({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">{label}</div>
      {children}
    </div>
  );
}

/** Preview image with a dimmed mask outside the suggested crop rectangle. */
function PreviewImage({ preview, showCrop }: { preview: Preview; showCrop: boolean }) {
  const [x, y, w, h] = preview.crop;
  const pct = (v: number) => `${(v * 100).toFixed(3)}%`;
  return (
    <div className="relative inline-block max-h-full max-w-full">
      <img src={preview.url} alt="" draggable={false} className="block max-h-[23.75rem] max-w-full" />
      {showCrop && (
        <div
          className="pointer-events-none absolute border border-white/70"
          style={{
            left: pct(x),
            top: pct(y),
            width: pct(w),
            height: pct(h),
            boxShadow: "0 0 0 9999px rgba(0,0,0,0.55)",
          }}
        />
      )}
    </div>
  );
}
