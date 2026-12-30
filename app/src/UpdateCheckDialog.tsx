import { errorText } from "./errorText";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { listenSafe } from "./tauriListen";
import { CheckCircle2, Download, ExternalLink, FolderOpen, Loader2, RefreshCw, X } from "lucide-react";
import {
  cancelUpdateDownload,
  checkForUpdates,
  downloadUpdatePackage,
  openDefault,
  openExternalUrl,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
} from "./api";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { Button, ErrorBanner, ICON } from "./ui";

interface Props {
  onClose: () => void;
}

function formatSize(bytes: number | null | undefined): string {
  if (bytes == null || bytes <= 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

/**
 * 官网版本检查 + 轻量更新包在线下载弹窗（支持 GitHub 直连 / Cloudflare 反代自动回退 + 失败引导官网手动下载）。
 * Release version check + multi-source lightweight update package downloader dialog.
 */
export function UpdateCheckDialog({ onClose }: Props) {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(true);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const runCheck = useCallback(async () => {
    setChecking(true);
    setOpenError(null);
    setDownloadError(null);
    setDownloadedPath(null);
    setProgress(null);
    try {
      const res = await checkForUpdates();
      setResult(res);
    } catch (e) {
      setResult({
        currentVersion: "",
        latestVersion: null,
        hasUpdate: false,
        downloadUrl: "https://superpicky.app/#download",
        releaseNotes: null,
        updatePackage: null,
        error: errorText(e),
      });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  useEffect(() => {
    return listenSafe<UpdateDownloadProgress>("update-download-progress", ({ payload }) => {
      setProgress(payload);
    });
  }, []);

  const handleClose = () => {
    if (downloading) {
      void cancelUpdateDownload().catch(() => {});
    }
    onClose();
  };

  // 盖在设置上面时，Esc 只关这一层；正在下载就不理，免得误按取消了下载。
  // Above Settings, Esc closes this one only; ignored while downloading, which closing cancels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (!downloading) onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [downloading, onClose]);

  const handleStartDownload = async () => {
    if (!result?.updatePackage || downloading) return;
    setDownloading(true);
    setDownloadError(null);
    setOpenError(null);
    setDownloadedPath(null);
    setProgress({
      downloaded: 0,
      total: result.updatePackage.size,
      source: "",
      phase: "downloading",
    });
    try {
      const path = await downloadUpdatePackage(result.updatePackage);
      setDownloadedPath(path);
    } catch (e) {
      const msg = String(e);
      if (msg !== "cancelled") {
        setDownloadError(errorText(e));
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleOpenInstaller = async () => {
    if (!downloadedPath) return;
    setOpenError(null);
    try {
      await openDefault(downloadedPath);
    } catch (e) {
      setOpenError(errorText(e));
    }
  };

  const handleOpenWebsite = async () => {
    const url = result?.downloadUrl || "https://superpicky.app/#download";
    setOpenError(null);
    try {
      await openExternalUrl(url);
    } catch (e) {
      setOpenError(errorText(e));
    }
  };

  const pct =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  return (
    <DialogShell
      title={t("update.title")}
      onClose={handleClose}
      widthClass={DIALOG_WIDTH.confirm}
    >
      <div className="space-y-4 text-sm text-text-secondary">
        {checking ? (
          <div className="flex items-center gap-2.5 py-4 text-text-primary">
            <Loader2 size={ICON.md} className="animate-spin text-select" />
            <span>{t("update.checking")}</span>
          </div>
        ) : result?.error ? (
          <div className="space-y-3">
            <ErrorBanner message={t("update.failed", { detail: result.error })} />
            {result.currentVersion && (
              <div className="text-xs text-text-tertiary tabular">
                {t("update.currentVersion", { version: `v${result.currentVersion}` })}
              </div>
            )}
          </div>
        ) : result?.hasUpdate ? (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-lg border border-select/40 bg-select/10 p-3 text-text-primary">
              <Download size={ICON.md} className="mt-0.5 shrink-0 text-select" />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="font-semibold">
                  {t("update.availableTitle", { version: `v${result.latestVersion}` })}
                </div>
                <div className="text-xs text-text-secondary tabular">
                  {t("update.currentVersion", { version: `v${result.currentVersion}` })}
                  {result.updatePackage?.size
                    ? ` · ${t("update.packageSize", { size: formatSize(result.updatePackage.size) })}`
                    : ""}
                </div>
              </div>
            </div>

            {result.releaseNotes && (
              <div className="max-h-28 overflow-y-auto rounded-md border border-border-color bg-bg-primary/60 p-2.5 text-xs leading-relaxed text-text-secondary whitespace-pre-wrap">
                {result.releaseNotes}
              </div>
            )}

            {downloading && progress && (
              <div className="space-y-1.5 rounded-md border border-border-color bg-bg-primary/60 p-3">
                <div className="flex items-center justify-between gap-2 text-xs text-text-primary">
                  <span className="truncate">
                    {progress.phase === "verifying"
                      ? t("update.verifying")
                      : progress.source
                        ? t("update.downloadingFrom", { source: progress.source })
                        : t("update.downloading")}
                  </span>
                  <span className="shrink-0 tabular text-text-secondary">
                    {pct !== null ? `${pct}%` : formatSize(progress.downloaded)}
                    {progress.total
                      ? ` (${formatSize(progress.downloaded)} / ${formatSize(progress.total)})`
                      : ""}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-tertiary">
                  <div
                    className="h-full rounded-full bg-select transition-all duration-150"
                    style={{ width: `${pct ?? 100}%` }}
                  />
                </div>
              </div>
            )}

            {downloadedPath && !downloading && (
              <div className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 p-3 text-xs text-text-primary">
                <CheckCircle2 size={ICON.sm} className="mt-0.5 shrink-0 text-success" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-medium">{t("update.downloadReady")}</div>
                  <div className="truncate text-text-tertiary" title={downloadedPath}>
                    {downloadedPath}
                  </div>
                </div>
              </div>
            )}

            {downloadError && !downloading && (
              <div className="space-y-2">
                <ErrorBanner message={t("update.downloadFailed", { detail: downloadError })} />
                <p className="m-0 text-xs leading-relaxed text-text-tertiary">
                  {t("update.manualFallbackHint")}
                </p>
              </div>
            )}

            {!downloading && !downloadedPath && !downloadError && (
              <p className="m-0 text-xs leading-relaxed text-text-tertiary">
                {result.updatePackage ? t("update.lightweightHint") : t("update.downloadHint")}
              </p>
            )}
          </div>
        ) : (
          <div className="flex items-start gap-2.5 rounded-lg border border-border-color bg-bg-primary/60 p-3 text-text-primary">
            <CheckCircle2 size={ICON.md} className="mt-0.5 shrink-0 text-success" />
            <div className="space-y-1">
              <div className="font-semibold">{t("update.upToDate")}</div>
              <div className="text-xs text-text-tertiary tabular">
                {t("update.currentVersion", { version: `v${result?.currentVersion ?? ""}` })}
                {result?.latestVersion && result.latestVersion !== result.currentVersion
                  ? ` · ${t("update.latestVersion", { version: `v${result.latestVersion}` })}`
                  : ""}
              </div>
            </div>
          </div>
        )}

        {openError && <ErrorBanner message={openError} onDismiss={() => setOpenError(null)} />}

        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          {downloading && (
            <Button
              variant="secondary"
              icon={X}
              onClick={() => void cancelUpdateDownload().catch(() => {})}
            >
              {t("common.cancel")}
            </Button>
          )}
          {!checking && !downloading && (result?.error || !result?.hasUpdate) && (
            <Button variant="ghost" icon={RefreshCw} onClick={() => void runCheck()}>
              {t("update.recheck")}
            </Button>
          )}
          {!checking && !downloading && result?.error && (
            <Button variant="secondary" icon={ExternalLink} onClick={() => void handleOpenWebsite()}>
              {t("update.openSite")}
            </Button>
          )}
          {!checking && !downloading && result?.hasUpdate && downloadedPath && (
            <Button variant="primary" icon={FolderOpen} onClick={() => void handleOpenInstaller()}>
              {t("update.openInstaller")}
            </Button>
          )}
          {!checking && !downloading && result?.hasUpdate && !downloadedPath && result.updatePackage && (
            <>
              <Button variant="ghost" icon={ExternalLink} onClick={() => void handleOpenWebsite()}>
                {t("update.openSite")}
              </Button>
              <Button variant="primary" icon={Download} onClick={() => void handleStartDownload()}>
                {downloadError ? t("update.retryDownload") : t("update.downloadUpdatePkg")}
              </Button>
            </>
          )}
          {!checking && !downloading && result?.hasUpdate && !result.updatePackage && (
            <Button variant="primary" icon={ExternalLink} onClick={() => void handleOpenWebsite()}>
              {t("update.downloadBtn")}
            </Button>
          )}
          {!downloading && (
            <Button variant={result?.hasUpdate ? "ghost" : "secondary"} onClick={handleClose}>
              {t("common.close")}
            </Button>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
