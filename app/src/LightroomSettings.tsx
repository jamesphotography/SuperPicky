import { errorText } from "./errorText";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { lightroomInstallPlugin, lightroomPluginStatus, type LightroomPluginStatus } from "./api";
import { Button } from "./ui";

/**
 * 「外部应用」页的 Lightroom 插件一栏：显示是否已安装，可安装或重装。
 * The Lightroom plug-in section of the Apps settings page: shows whether it is installed
 * and installs or reinstalls it.
 */
export function LightroomSettings() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<LightroomPluginStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    void lightroomPluginStatus()
      .then((s) => live && setStatus(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const install = async () => {
    setBusy(true);
    setMessage(null);
    try {
      setStatus(await lightroomInstallPlugin());
      setMessage({ ok: true, text: t("lightroom.done") });
    } catch (e) {
      setMessage({ ok: false, text: t("lightroom.failed", { error: errorText(e) }) });
    } finally {
      setBusy(false);
    }
  };

  const state = status?.installed ? "installed" : status?.lightroomFound === false ? "notFound" : "notInstalled";
  return (
    <div className="flex flex-col gap-1.5 border-t border-border-color pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-text-secondary">{t("lightroom.title")}</span>
        <Button size="sm" variant="secondary" disabled={busy || !status} onClick={() => void install()}>
          {t(status?.installed ? "lightroom.reinstall" : "lightroom.install")}
        </Button>
      </div>
      {status && <span className="text-xs text-text-secondary">{t(`lightroom.${state}`)}</span>}
      <span className="text-xs text-text-tertiary">{t("lightroom.desc")}</span>
      {message && (
        <span className={message.ok ? "text-xs text-success" : "break-all text-xs text-danger"}>{message.text}</span>
      )}
    </div>
  );
}
