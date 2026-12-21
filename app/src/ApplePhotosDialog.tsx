import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, CheckCircle2, ExternalLink, ImagePlus, Loader2, RefreshCw, XCircle } from "lucide-react";
import {
  applePhotosCancel,
  applePhotosImport,
  applePhotosOpenAutomationSettings,
  applePhotosRetryMetadata,
  type ApplePhotosProgress,
  type ApplePhotosResult,
} from "./api";
import {
  buildPhotosCandidate,
  defaultAlbumName,
  sanitizeAlbumName,
  type PhotoMetadataInput,
} from "./applePhotos";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { Button, ErrorBanner, SegmentedControl, Switch, ICON } from "./ui";

export type ApplePhotosScope = "selected" | "filtered";

interface Props {
  rootDir: string;
  selectedPhotos: PhotoMetadataInput[];
  filteredPhotos: PhotoMetadataInput[];
  defaultScope: ApplePhotosScope;
  onClose: () => void;
}

/**
 * 导入到 Apple Photos 对话框（仅 macOS）：支持切换「已选照片」或「当前筛选全部」，
 * 自定义相册名（归入 SuperPicky Imports）、可选写入鸟种/星级元数据与跳重、
 * 实时分批进度、5 秒宽限取消、元数据失败重试与系统自动化权限引导。
 *
 * macOS-only Apple Photos import dialog: toggle between selected photos or all
 * currently filtered photos, custom album name under `SuperPicky Imports`,
 * optional metadata & duplicate skipping, live progress, cancellation, metadata
 * retry, and macOS Automation permission guidance.
 */
export function ApplePhotosDialog({
  rootDir,
  selectedPhotos,
  filteredPhotos,
  defaultScope,
  onClose,
}: Props) {
  const { t, i18n } = useTranslation();
  const isEnglish = i18n.language.startsWith("en");

  const [scope, setScope] = useState<ApplePhotosScope>(
    defaultScope === "selected" && selectedPhotos.length === 0 ? "filtered" : defaultScope,
  );
  const [albumName, setAlbumName] = useState(() => defaultAlbumName(rootDir));
  const [includeMetadata, setIncludeMetadata] = useState(true);
  const [skipDuplicates, setSkipDuplicates] = useState(true);

  const [running, setRunning] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<ApplePhotosProgress | null>(null);
  const [result, setResult] = useState<ApplePhotosResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const activeInputs = scope === "selected" ? selectedPhotos : filteredPhotos;
  const cleanAlbum = useMemo(() => sanitizeAlbumName(albumName), [albumName]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<ApplePhotosProgress>("apple-photos-progress", ({ payload }) => {
      setProgress(payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, []);

  const handleStart = async () => {
    if (running || activeInputs.length === 0 || !cleanAlbum) return;
    setRunning(true);
    setCancelling(false);
    setProgress(null);
    setResult(null);
    setError(null);
    try {
      const candidates = activeInputs.map((item) =>
        buildPhotosCandidate(item, { includeMetadata, isEnglish }),
      );
      const res = await applePhotosImport(cleanAlbum, candidates, skipDuplicates);
      setResult(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
      setCancelling(false);
    }
  };

  const handleRetryMetadata = async () => {
    if (running || !result || result.retryableTargets.length === 0) return;
    setRunning(true);
    setCancelling(false);
    setError(null);
    try {
      const retryRes = await applePhotosRetryMetadata(result.albumName, result.retryableTargets);
      setResult((prev) =>
        prev
          ? {
              ...prev,
              metadataOk: prev.metadataOk + retryRes.metadataOk,
              metadataFailed: retryRes.metadataFailed,
              retryableTargets: retryRes.retryableTargets,
              permissionDenied: prev.permissionDenied || retryRes.permissionDenied,
              error: retryRes.error,
            }
          : retryRes,
      );
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
      setCancelling(false);
    }
  };

  const handleCancel = () => {
    setCancelling(true);
    void applePhotosCancel().catch(() => {});
  };

  const pct =
    progress && progress.batchTotal > 0
      ? Math.min(100, Math.round((progress.batchIndex / progress.batchTotal) * 100))
      : 0;

  return (
    <DialogShell
      title={t("applePhotos.title")}
      onClose={running ? () => {} : onClose}
      widthClass={DIALOG_WIDTH.lg}
    >
      <div className="flex flex-col gap-3">
        {!running && !result && (
          <>
            {/* 范围切换：已选照片 vs 当前筛选全部 / Scope toggle */}
            <div className="flex flex-col gap-1.5 text-xs">
              <span className="text-text-secondary">{t("applePhotos.scopeLabel")}</span>
              <SegmentedControl
                value={scope}
                onChange={setScope}
                options={[
                  {
                    id: "selected",
                    label: t("applePhotos.scopeSelected", { count: selectedPhotos.length }),
                  },
                  {
                    id: "filtered",
                    label: t("applePhotos.scopeFiltered", { count: filteredPhotos.length }),
                  },
                ]}
              />
            </div>

            {/* 相册名 / Album name */}
            <div className="flex flex-col gap-1 text-xs">
              <label className="text-text-secondary">{t("applePhotos.albumLabel")}</label>
              <input
                type="text"
                value={albumName}
                onChange={(e) => setAlbumName(e.target.value)}
                placeholder={t("applePhotos.albumPlaceholder")}
                className="w-full rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-sm text-text-primary focus:border-select focus:outline-none"
              />
              <span className="text-text-tertiary">{t("applePhotos.folderHint")}</span>
            </div>

            {/* 选项 / Options */}
            <div className="flex flex-col gap-2 rounded-md border border-border-color bg-bg-primary/40 p-3">
              <Switch
                checked={includeMetadata}
                onChange={setIncludeMetadata}
                label={t("applePhotos.optMetadata")}
              />
              <Switch
                checked={skipDuplicates}
                onChange={setSkipDuplicates}
                label={t("applePhotos.optSkipDuplicates")}
              />
            </div>

            {activeInputs.length === 0 && (
              <div className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                {t("applePhotos.noPhotos")}
              </div>
            )}

            {error && <ErrorBanner compact message={error} />}

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={onClose}>
                {t("batches.cancel")}
              </Button>
              <Button
                variant="primary"
                icon={ImagePlus}
                disabled={activeInputs.length === 0 || !cleanAlbum}
                onClick={() => void handleStart()}
              >
                {t("applePhotos.startBtn", { count: activeInputs.length })}
              </Button>
            </div>
          </>
        )}

        {running && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between text-xs text-text-secondary">
              <span className="flex items-center gap-1.5 font-medium text-text-primary">
                <Loader2 size={ICON.sm} className="animate-spin text-select" />
                {progress?.phase === "repairing"
                  ? t("applePhotos.phaseRepairing")
                  : t("applePhotos.phaseImporting")}
              </span>
              {progress && (
                <span className="tabular">
                  {t("applePhotos.batchProgress", {
                    i: progress.batchIndex,
                    n: progress.batchTotal,
                  })}
                </span>
              )}
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-primary">
              <div
                className="h-full rounded-full bg-select transition-[width] duration-150"
                style={{ width: `${Math.max(8, pct)}%` }}
              />
            </div>
            <p className="m-0 text-xs text-text-tertiary">{t("applePhotos.runningHint")}</p>
            <div className="flex justify-end pt-1">
              <Button variant="ghost" disabled={cancelling} onClick={handleCancel}>
                {cancelling ? t("spRun.cancelling") : t("batches.cancel")}
              </Button>
            </div>
          </div>
        )}

        {!running && result && (
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              {result.permissionDenied || (result.error && result.imported === 0) ? (
                <>
                  <XCircle size={ICON.md} className="text-reject" />
                  <span className="text-reject">{t("applePhotos.statusFailed")}</span>
                </>
              ) : result.cancelled ? (
                <>
                  <AlertTriangle size={ICON.md} className="text-warning" />
                  <span className="text-warning">{t("applePhotos.statusCancelled")}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={ICON.md} className="text-success" />
                  <span className="text-success">{t("applePhotos.statusDone")}</span>
                </>
              )}
            </div>

            <div className="grid grid-cols-4 gap-2 rounded-md border border-border-color bg-bg-primary/60 p-2.5 text-center text-xs">
              <div>
                <div className="text-text-tertiary">{t("applePhotos.sumImported")}</div>
                <div className="tabular text-sm font-semibold text-success">{result.imported}</div>
              </div>
              <div>
                <div className="text-text-tertiary">{t("applePhotos.sumSkipped")}</div>
                <div className="tabular text-sm font-semibold text-text-secondary">
                  {result.skipped}
                </div>
              </div>
              <div>
                <div className="text-text-tertiary">{t("applePhotos.sumFailed")}</div>
                <div className="tabular text-sm font-semibold text-reject">{result.failed}</div>
              </div>
              <div>
                <div className="text-text-tertiary">{t("applePhotos.sumMetaOk")}</div>
                <div className="tabular text-sm font-semibold text-text-primary">
                  {result.metadataOk}
                </div>
              </div>
            </div>

            {result.permissionDenied && (
              <div className="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
                <span className="font-medium text-warning">
                  {t("applePhotos.permTitle")}
                </span>
                <p className="m-0 text-text-secondary">{t("applePhotos.permBody")}</p>
                <div>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={ExternalLink}
                    onClick={() => void applePhotosOpenAutomationSettings().catch(() => {})}
                  >
                    {t("applePhotos.openSettings")}
                  </Button>
                </div>
              </div>
            )}

            {result.error && !result.permissionDenied && (
              <ErrorBanner compact message={result.error} />
            )}

            {result.retryableTargets.length > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
                <span>
                  {t("applePhotos.metaFailedNote", { count: result.retryableTargets.length })}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={RefreshCw}
                  onClick={() => void handleRetryMetadata()}
                >
                  {t("applePhotos.retryMetadata")}
                </Button>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <Button variant="primary" onClick={onClose}>
                {t("batches.close")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </DialogShell>
  );
}
