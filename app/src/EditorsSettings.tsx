import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, CheckCircle2, FolderOpen, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import {
  aestheticsUnloadModel,
  editorName,
  existingDirs,
  superpickyDefaultConfig,
  superpickyProbe,
  superpickyWritebackForget,
  type Editor,
  type SuperPickyProbeStatus,
} from "./api";
import { refreshBatches, resolveStagingDir } from "./sendto";
import { updateSettings, useSettings, type StagingMode } from "./settings";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, IconButton, SegmentedControl, Switch, ICON } from "./ui";

/** Undo macOS smart-dash substitution: "--" typed in a text field arrives as "—" or "–". */
export function normalizeDashes(s: string): string {
  return s.replace(/[\u2014\u2013]/g, "--");
}

export function EditorsSettings({ pendingBatches }: { pendingBatches: number }) {
  const { t } = useTranslation();
  const settings = useSettings();
  const editors = settings.editors ?? [];
  const [avail, setAvail] = useState<boolean[]>([]);
  const [resolvedDir, setResolvedDir] = useState<string>(settings.stagingDir ?? "");
  const [spDefaultProg, setSpDefaultProg] = useState<string>("");
  const [spProbe, setSpProbe] = useState<SuperPickyProbeStatus | null>(null);
  const [spProbeErr, setSpProbeErr] = useState<string | null>(null);
  const [spTesting, setSpTesting] = useState(false);
  const [aeUnloading, setAeUnloading] = useState(false);
  const [aeUnloadMsg, setAeUnloadMsg] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void superpickyDefaultConfig()
      .then((c) => live && setSpDefaultProg(c.program))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const pickSuperPicky = async () => {
    const picked = await open({
      multiple: false,
      defaultPath: settings.superpickyProgram || "/Applications",
    });
    if (typeof picked === "string" && picked) {
      updateSettings({ superpickyProgram: picked });
      setSpProbe(null);
      setSpProbeErr(null);
    }
  };

  const testSuperPicky = async () => {
    setSpTesting(true);
    setSpProbeErr(null);
    try {
      // A re-check may follow an upgrade: let the rating write-back probe again too.
      void superpickyWritebackForget();
      const res = await superpickyProbe(getSuperPickyConfig(settings));
      setSpProbe(res);
    } catch (e) {
      setSpProbe(null);
      setSpProbeErr(String(e));
    } finally {
      setSpTesting(false);
    }
  };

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
      defaultPath: "/Applications",
      filters: [{ name: "App", extensions: ["app"] }],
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
            <Sparkles size={ICON.sm} className="text-select" />
            {t("settings.superpicky")}
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={RefreshCw}
            disabled={spTesting}
            onClick={() => void testSuperPicky()}
          >
            {spTesting ? t("spRun.probing") : t("settings.superpickyTest")}
          </Button>
        </div>
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={settings.superpickyProgram ?? ""}
            placeholder={spDefaultProg || "/Applications/SuperPicky.app/Contents/MacOS/SuperPicky"}
            onChange={(e) => {
              const v = e.target.value;
              updateSettings({ superpickyProgram: v.trim() ? v : null });
              setSpProbe(null);
              setSpProbeErr(null);
            }}
            className="min-w-0 flex-1 rounded bg-bg-primary/60 px-2 py-1 text-xs text-text-primary outline-none focus:ring-1 focus:ring-accent"
          />
          <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void pickSuperPicky()}>
            {t("settings.change")}
          </Button>
        </div>
        <input
          type="text"
          value={settings.superpickyPrefixArgs ? settings.superpickyPrefixArgs.join(" ") : ""}
          placeholder="--cli"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          onChange={(e) => {
            // macOS smart dashes turn a typed "--" into an em/en dash; restore it.
            const raw = normalizeDashes(e.target.value).trim();
            updateSettings({ superpickyPrefixArgs: raw ? raw.split(/\s+/) : null });
            setSpProbe(null);
            setSpProbeErr(null);
          }}
          className="rounded bg-bg-primary/60 px-2 py-1 font-mono text-xs text-text-secondary outline-none focus:ring-1 focus:ring-accent"
          title={t("settings.superpickyArgsHint")}
        />
        {spProbe?.status === "ready" && (
          <span className="flex items-center gap-1 text-xs text-success">
            <CheckCircle2 size={ICON.sm} />
            SuperPicky {spProbe.version} (API v{spProbe.api})
          </span>
        )}
        {spProbe?.status === "notInstalled" && (
          <span className="break-all text-xs text-reject">{t("spRun.notInstalledTitle")}</span>
        )}
        {spProbe?.status === "needsUpgrade" && (
          <span className="break-all text-xs text-warning">{t("spRun.needsUpgradeTitle")}</span>
        )}
        {spProbeErr && (
          <span className="break-all text-xs text-reject">{spProbeErr}</span>
        )}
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
