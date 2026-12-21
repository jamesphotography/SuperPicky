import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, Download, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { checkForUpdates, openExternalUrl, type UpdateCheckResult } from "./api";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { Button, ErrorBanner, ICON } from "./ui";

interface Props {
  onClose: () => void;
}

/**
 * 官网版本检查弹窗（只读查询 `downloads_github.json`，引导前往官网下载）。
 * Read-only release version check dialog (queries `downloads_github.json` and links to the site).
 */
export function UpdateCheckDialog({ onClose }: Props) {
  const { t } = useTranslation();
  const [checking, setChecking] = useState(true);
  const [result, setResult] = useState<UpdateCheckResult | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const runCheck = useCallback(async () => {
    setChecking(true);
    setOpenError(null);
    try {
      const res = await checkForUpdates();
      setResult(res);
    } catch (e) {
      setResult({
        currentVersion: "",
        latestVersion: null,
        hasUpdate: false,
        downloadUrl: "https://superpicky.app/#download",
        error: String(e),
      });
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void runCheck();
  }, [runCheck]);

  const handleOpenDownload = async () => {
    if (!result?.downloadUrl) return;
    setOpenError(null);
    try {
      await openExternalUrl(result.downloadUrl);
    } catch (e) {
      setOpenError(String(e));
    }
  };

  return (
    <DialogShell
      title={t("update.title")}
      onClose={onClose}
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
              <div className="space-y-1">
                <div className="font-semibold">
                  {t("update.availableTitle", { version: `v${result.latestVersion}` })}
                </div>
                <div className="text-xs text-text-secondary tabular">
                  {t("update.currentVersion", { version: `v${result.currentVersion}` })}
                </div>
              </div>
            </div>
            <p className="m-0 text-xs leading-relaxed text-text-tertiary">
              {t("update.downloadHint")}
            </p>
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

        <div className="flex items-center justify-end gap-2 pt-1">
          {!checking && (result?.error || !result?.hasUpdate) && (
            <Button variant="ghost" icon={RefreshCw} onClick={() => void runCheck()}>
              {t("update.recheck")}
            </Button>
          )}
          {!checking && result?.error && (
            <Button variant="secondary" icon={ExternalLink} onClick={() => void handleOpenDownload()}>
              {t("update.openSite")}
            </Button>
          )}
          {!checking && result?.hasUpdate && (
            <Button variant="primary" icon={ExternalLink} onClick={() => void handleOpenDownload()}>
              {t("update.downloadBtn")}
            </Button>
          )}
          <Button variant={result?.hasUpdate ? "ghost" : "secondary"} onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
