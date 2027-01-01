import { errorText } from "./errorText";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { open as pickDialog } from "@tauri-apps/plugin-dialog";
import { Bird, CheckCircle2, Film, FolderOpen, Loader2, Play, XCircle } from "lucide-react";
import {
  superpickyAnalyzeVideo,
  type VideoAnalysisResponse,
  type VideoAnalysisRow,
} from "./api";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, ErrorBanner, Switch, ICON } from "./ui";

const VIDEO_EXTS = ["mp4", "mov", "mkv", "avi", "m4v", "mts", "m2ts", "webm"];

interface Props {
  onClose: () => void;
}

function baseName(p: string): string {
  return p.split(/[\\/]/).filter(Boolean).pop() ?? p;
}

function uniqueSpecies(row: VideoAnalysisRow, isEn: boolean): string[] {
  const segs = row.analysis?.segments ?? [];
  const names: string[] = [];
  for (const s of segs) {
    if (!s.has_bird) continue;
    const name = isEn ? (s.species_en || s.species_zh) : (s.species_zh || s.species_en);
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * 实验室功能：独立视频智能找鸟与分析对话框（调用内置引擎 `video <path> --json`）。
 * Labs feature: standalone AI video bird analysis dialog (`video <path> --json`).
 */
export function VideoAnalysisDialog({ onClose }: Props) {
  const { t, i18n } = useTranslation();
  const isEn = i18n.language.startsWith("en");
  const [targetPath, setTargetPath] = useState<string>("");
  const [species, setSpecies] = useState(true);
  const [flight, setFlight] = useState(false);
  const [organize, setOrganize] = useState(false);
  const [speciesMode, setSpeciesMode] = useState<"instant" | "fast" | "full">("fast");
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<VideoAnalysisResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pickVideoFile = async () => {
    const picked = await pickDialog({
      multiple: false,
      directory: false,
      filters: [{ name: "Video", extensions: VIDEO_EXTS }],
    });
    if (typeof picked === "string" && picked) {
      setTargetPath(picked);
      setResult(null);
      setError(null);
    }
  };

  const pickVideoFolder = async () => {
    const picked = await pickDialog({ multiple: false, directory: true });
    if (typeof picked === "string" && picked) {
      setTargetPath(picked);
      setResult(null);
      setError(null);
    }
  };

  const runAnalysis = async () => {
    if (!targetPath.trim() || running) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await superpickyAnalyzeVideo(
        targetPath.trim(),
        { species, flight, organize, speciesMode },
        getSuperPickyConfig(i18n.language),
      );
      setResult(res);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
    }
  };

  return (
    <DialogShell
      title={t("videoLab.title")}
      onClose={onClose}
      widthClass={DIALOG_WIDTH.panel}
    >
      <div className="flex h-[min(80vh,48rem)] min-h-0 flex-col gap-3">
        <p className="m-0 text-xs text-text-tertiary">{t("videoLab.intro")}</p>

        {/* Source picker */}
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-border-color bg-bg-primary/50 p-2.5">
          <div className="min-w-0 flex-1 truncate text-xs text-text-primary" title={targetPath || undefined}>
            {targetPath || <span className="text-text-tertiary">{t("videoLab.emptyPath")}</span>}
          </div>
          <Button size="sm" variant="secondary" icon={Film} disabled={running} onClick={() => void pickVideoFile()}>
            {t("videoLab.pickFile")}
          </Button>
          <Button size="sm" variant="secondary" icon={FolderOpen} disabled={running} onClick={() => void pickVideoFolder()}>
            {t("videoLab.pickFolder")}
          </Button>
        </div>

        {/* Options */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-md border border-border-color bg-bg-primary/40 px-3 py-2 text-xs">
          <Switch checked={species} onChange={setSpecies} label={t("videoLab.optSpecies")} />
          <Switch checked={flight} onChange={setFlight} label={t("videoLab.optFlight")} />
          <Switch checked={organize} onChange={setOrganize} label={t("videoLab.optOrganize")} />
          <label className="ml-auto flex items-center gap-1.5 text-text-secondary">
            <span>{t("videoLab.modeLabel")}</span>
            <select
              value={speciesMode}
              disabled={running || !species}
              onChange={(e) => setSpeciesMode(e.target.value as "instant" | "fast" | "full")}
              className="rounded border border-border-color bg-bg-primary px-2 py-1 text-xs text-text-primary outline-none focus:border-select disabled:opacity-50"
            >
              <option value="instant">{t("videoLab.modeInstant")}</option>
              <option value="fast">{t("videoLab.modeFast")}</option>
              <option value="full">{t("videoLab.modeFull")}</option>
            </select>
          </label>
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        {/* Results */}
        <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border-color bg-bg-primary/40 p-3">
          {running ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-text-secondary">
              <Loader2 size={ICON.lg} className="animate-spin text-select" />
              <span>{t("videoLab.running")}</span>
            </div>
          ) : !result ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-xs text-text-tertiary">
              <Film size={ICON.lg} />
              <span>{t("videoLab.idleHint")}</span>
            </div>
          ) : result.videos.length === 0 ? (
            <div className="flex h-full items-center justify-center text-xs text-text-tertiary">
              {t("videoLab.noResults")}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {result.videos.map((row) => {
                const names = uniqueSpecies(row, isEn);
                const hasBird = Boolean(row.analysis?.has_bird);
                const segCount = (row.analysis?.segments ?? []).filter((s) => s.has_bird).length;
                return (
                  <div
                    key={row.path}
                    className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-secondary/70 p-2.5 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-semibold text-text-primary" title={row.path}>
                        {baseName(row.path)}
                      </span>
                      {row.error ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-reject">
                          <XCircle size={ICON.xs} />
                          {t("videoLab.statusError")}
                        </span>
                      ) : hasBird ? (
                        <span className="inline-flex shrink-0 items-center gap-1 text-success">
                          <CheckCircle2 size={ICON.xs} />
                          {t("videoLab.statusHasBird")}
                        </span>
                      ) : (
                        <span className="shrink-0 text-text-tertiary">{t("videoLab.statusNoBird")}</span>
                      )}
                    </div>
                    {row.error ? (
                      <div className="text-reject">{row.error}</div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-text-secondary">
                        {names.length > 0 && (
                          <span className="inline-flex items-center gap-1 text-text-primary">
                            <Bird size={ICON.xs} className="text-select" />
                            {names.join("、")}
                          </span>
                        )}
                        {row.analysis && (
                          <span className="tabular text-text-tertiary">
                            {t("videoLab.summaryLine", {
                              frames: row.analysis.sampled_frames,
                              segments: segCount,
                            })}
                          </span>
                        )}
                        {row.target && (
                          <span className="truncate text-text-tertiary" title={row.target}>
                            → {row.target}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.close")}
          </Button>
          <Button
            variant="primary"
            icon={running ? Loader2 : Play}
            disabled={!targetPath || running}
            onClick={() => void runAnalysis()}
          >
            {running ? t("videoLab.runningBtn") : t("videoLab.startBtn")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
