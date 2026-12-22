import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, FolderOpen, Plus, Sparkles, Trash2 } from "lucide-react";
import {
  aestheticsUnloadModel,
  editorName,
  existingDirs,
  type Editor,
} from "./api";
import { IS_MAC } from "./platform";
import { refreshBatches, resolveStagingDir } from "./sendto";
import { updateSettings, useSettings, type StagingMode } from "./settings";
import { Button, IconButton, SegmentedControl, Switch, ICON } from "./ui";

export function EditorsSettings({ pendingBatches }: { pendingBatches: number }) {
  const { t } = useTranslation();
  const settings = useSettings();
  const editors = settings.editors ?? [];
  const [avail, setAvail] = useState<boolean[]>([]);
  const [resolvedDir, setResolvedDir] = useState<string>(settings.stagingDir ?? "");
  const [aeUnloading, setAeUnloading] = useState(false);
  const [aeUnloadMsg, setAeUnloadMsg] = useState<string | null>(null);

  const pathsKey = editors.map((e) => e.path).join("\0");
  useEffect(() => {
    if (editors.length === 0) {
      setAvail([]);
      return;
    }
    let live = true;
    void existingDirs(editors.map((e) => e.path))
      .then((res) => live && setAvail(res))
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathsKey]);

  useEffect(() => {
    let live = true;
    void resolveStagingDir().then((d) => live && setResolvedDir(d));
    return () => {
      live = false;
    };
  }, [settings.stagingDir]);

  const setEditors = (next: Editor[]) => updateSettings({ editors: next });

  const pickApp = async (replaceIndex?: number) => {
    const picked = await open({
      multiple: false,
      ...(IS_MAC ? { defaultPath: "/Applications" } : {}),
      filters: [{ name: "App", extensions: [IS_MAC ? "app" : "exe"] }],
    });
    if (typeof picked !== "string") return;
    const name = await editorName(picked);
    if (replaceIndex !== undefined) {
      const next = editors.map((ed, i) => (i === replaceIndex ? { ...ed, path: picked } : ed));
      setEditors(next);
    } else {
      setEditors([...editors, { name, path: picked }]);
    }
  };

  const move = (idx: number, dir: -1 | 1) => {
    const to = idx + dir;
    if (to < 0 || to >= editors.length) return;
    const next = [...editors];
    [next[idx], next[to]] = [next[to], next[idx]];
    setEditors(next);
  };

  const remove = (idx: number) => setEditors(editors.filter((_, i) => i !== idx));

  const rename = (idx: number, name: string) =>
    setEditors(editors.map((ed, i) => (i === idx ? { ...ed, name } : ed)));

  const pickStagingDir = async () => {
    const dir = await open({ directory: true, multiple: false, defaultPath: resolvedDir || undefined });
    if (typeof dir === "string") {
      updateSettings({ stagingDir: dir });
      void refreshBatches();
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-text-secondary">{t("settings.editors")}</span>
          <Button size="sm" variant="ghost" icon={Plus} onClick={() => void pickApp()}>
            {t("settings.addEditor")}
          </Button>
        </div>
        {editors.length === 0 ? (
          <div className="rounded-md bg-bg-primary/60 px-2.5 py-2 text-xs text-text-tertiary">
            {t("send.noEditors")}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {editors.map((ed, i) => {
              const missing = avail[i] === false;
              return (
                <div key={`${ed.path}-${i}`} className="flex flex-col gap-1 rounded-md bg-bg-primary/60 p-1.5">
                  <div className="flex items-center gap-1">
                    <input
                      type="text"
                      value={ed.name}
                      onChange={(e) => rename(i, e.target.value)}
                      className="min-w-0 flex-1 rounded bg-bg-secondary px-2 py-0.5 text-xs text-text-primary outline-none focus:ring-1 focus:ring-accent"
                    />
                    <IconButton
                      icon={ArrowUp}
                      label={t("settings.moveUp")}
                      size="sm"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    />
                    <IconButton
                      icon={ArrowDown}
                      label={t("settings.moveDown")}
                      size="sm"
                      disabled={i === editors.length - 1}
                      onClick={() => move(i, 1)}
                    />
                    <IconButton
                      icon={Trash2}
                      label={t("settings.removeEditor")}
                      size="sm"
                      onClick={() => remove(i)}
                    />
                  </div>
                  {missing ? (
                    <button
                      type="button"
                      onClick={() => void pickApp(i)}
                      className="text-left text-xs text-reject hover:underline"
                    >
                      {t("settings.editorMissingRepick")}
                    </button>
                  ) : (
                    <span className="truncate text-xs text-text-tertiary" title={ed.path}>
                      {ed.path}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-text-secondary">{t("settings.stagingDir")}</span>
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate rounded bg-bg-primary/60 px-2 py-1 text-xs text-text-secondary" title={resolvedDir}>
            {resolvedDir || "—"}
          </span>
          <Button
            size="sm"
            variant="secondary"
            icon={FolderOpen}
            disabled={pendingBatches > 0}
            title={pendingBatches > 0 ? t("settings.stagingDirLocked") : undefined}
            onClick={() => void pickStagingDir()}
          >
            {t("settings.change")}
          </Button>
        </div>
        {pendingBatches > 0 && (
          <span className="text-xs text-text-tertiary">{t("settings.stagingDirLocked")}</span>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-text-secondary">{t("settings.stagingMode")}</span>
        <SegmentedControl
          value={settings.stagingMode}
          onChange={(stagingMode: StagingMode) => updateSettings({ stagingMode })}
          options={[
            { id: "auto", label: t("settings.stagingAuto") },
            { id: "always", label: t("settings.stagingAlways") },
            { id: "never", label: t("settings.stagingNever") },
          ]}
        />
      </div>

      <div className="mt-1 flex flex-col gap-1.5 border-t border-border-color pt-3">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-xs font-medium text-text-secondary">
            <Sparkles size={ICON.sm} className="text-warning" />
            {t("aesthetics.settingsTitle")}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={aeUnloading}
            onClick={() => {
              setAeUnloading(true);
              setAeUnloadMsg(null);
              void aestheticsUnloadModel({
                baseUrl: settings.omlxBaseUrl,
                modelId: settings.aestheticsModelId,
              })
                .then(() => setAeUnloadMsg(t("aesthetics.unloadNowOk")))
                .catch((e) => setAeUnloadMsg(String(e)))
                .finally(() => setAeUnloading(false));
            }}
          >
            {aeUnloading ? t("aesthetics.unloadingNow") : t("aesthetics.unloadNow")}
          </Button>
        </div>
        <label className="flex flex-col gap-0.5 text-xs text-text-tertiary">
          <span>{t("aesthetics.settingsUrl")}</span>
          <input
            type="text"
            value={settings.omlxBaseUrl}
            onChange={(e) => updateSettings({ omlxBaseUrl: e.target.value })}
            className="rounded bg-bg-primary/60 px-2 py-1 font-mono text-xs text-text-primary outline-none focus:ring-1 focus:ring-accent"
          />
        </label>
        <label className="flex flex-col gap-0.5 text-xs text-text-tertiary">
          <span>{t("aesthetics.settingsModel")}</span>
          <input
            type="text"
            value={settings.aestheticsModelId}
            onChange={(e) => updateSettings({ aestheticsModelId: e.target.value })}
            className="rounded bg-bg-primary/60 px-2 py-1 font-mono text-xs text-text-primary outline-none focus:ring-1 focus:ring-accent"
          />
        </label>
        <Switch
          checked={settings.aestheticsAutoUnloadOther}
          onChange={(v) => updateSettings({ aestheticsAutoUnloadOther: v })}
          label={t("aesthetics.settingsAutoUnload")}
        />
        {aeUnloadMsg && <span className="break-all text-xs text-text-secondary">{aeUnloadMsg}</span>}
      </div>
    </div>
  );
}
