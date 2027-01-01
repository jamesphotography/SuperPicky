import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { open as pickDialog } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Trash2, X } from "lucide-react";
import { formatBytes } from "../ingest";
import { updateSettings, useSettings } from "../settings";
import { Button, ErrorBanner, IconButton, SegmentedControl, Switch } from "../ui";
import {
  atlasClearThumbCache,
  atlasErrorText,
  atlasRefMeta,
  atlasSetConfig,
  attributionEntries,
  type AtlasConfig,
  type FolderTemplate,
  type IngestMode,
  type MetaEntry,
} from "./atlasApi";
import { useEscape } from "./escLayers";

interface Props {
  open: boolean;
  config: AtlasConfig;
  onSaved: (cfg: AtlasConfig) => void;
  onClose: () => void;
}

export function AtlasSettingsModal({ open, config, onSaved, onClose }: Props) {
  const { t } = useTranslation();
  const { atlasOpening, atlasOpeningDemo } = useSettings();
  const [draft, setDraft] = useState<AtlasConfig>(config);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cacheMsg, setCacheMsg] = useState<string | null>(null);
  const [sources, setSources] = useState<MetaEntry[] | null>(null);
  const [showSources, setShowSources] = useState(false);

  useEffect(() => {
    if (open) {
      setDraft(config);
      setError(null);
      setCacheMsg(null);
    }
  }, [open, config]);

  useEscape(open, onClose);

  if (!open) return null;

  const chooseDir = async (field: "archiveRoot" | "inboxDir") => {
    const picked = await pickDialog({ directory: true, multiple: false });
    if (typeof picked === "string") {
      setDraft((d) => ({ ...d, [field]: picked }));
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const saved = await atlasSetConfig(draft);
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setSaving(false);
    }
  };

  const clearCache = async () => {
    try {
      const freed = await atlasClearThumbCache();
      setCacheMsg(t("atlas.settings.cacheCleared", { size: formatBytes(freed) }));
    } catch (e) {
      setError(atlasErrorText(e, t));
    }
  };

  const toggleSources = () => {
    setShowSources((v) => !v);
    if (sources === null) {
      atlasRefMeta()
        .then((m) => setSources(attributionEntries(m)))
        .catch(() => setSources([]));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-label={t("atlas.settings.title")}
        className="flex max-h-[86vh] w-[38rem] max-w-full flex-col gap-4 overflow-y-auto rounded-xl border border-border-color bg-bg-secondary p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-text-primary">{t("atlas.settings.title")}</h2>
          <IconButton icon={X} label={t("atlas.close")} onClick={onClose} />
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-text-primary">{t("atlas.settings.archiveRoot")}</label>
          <p className="text-xs text-text-tertiary">{t("atlas.settings.archiveRootDesc")}</p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={draft.archiveRoot ?? ""}
              placeholder={t("atlas.settings.notSelected")}
              className="h-9 flex-1 truncate rounded-md border border-border-color bg-bg-primary px-3 text-sm text-text-primary"
            />
            <Button size="sm" icon={FolderOpen} onClick={() => void chooseDir("archiveRoot")}>
              {t("atlas.settings.browse")}
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-text-primary">{t("atlas.settings.inboxDir")}</label>
          <p className="text-xs text-text-tertiary">{t("atlas.settings.inboxDirDesc")}</p>
          <div className="flex items-center gap-2">
            <input
              readOnly
              value={draft.inboxDir ?? ""}
              placeholder={t("atlas.settings.notSelected")}
              className="h-9 flex-1 truncate rounded-md border border-border-color bg-bg-primary px-3 text-sm text-text-primary"
            />
            <Button size="sm" icon={FolderOpen} onClick={() => void chooseDir("inboxDir")}>
              {t("atlas.settings.browse")}
            </Button>
            {draft.inboxDir && (
              <IconButton
                icon={X}
                size="sm"
                label={t("atlas.settings.clear")}
                onClick={() => setDraft((d) => ({ ...d, inboxDir: null }))}
              />
            )}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-text-primary">{t("atlas.settings.folderTemplate")}</label>
          <SegmentedControl<FolderTemplate>
            value={draft.folderTemplate}
            onChange={(v) => setDraft((d) => ({ ...d, folderTemplate: v }))}
            options={[
              { id: "species", label: t("atlas.settings.tplSpecies") },
              { id: "family_species", label: t("atlas.settings.tplFamilySpecies") },
              { id: "year_species", label: t("atlas.settings.tplYearSpecies") },
            ]}
          />
          <p className="text-xs text-text-tertiary">{t("atlas.settings.tplHint")}</p>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-sm font-medium text-text-primary">{t("atlas.settings.ingestMode")}</label>
          <SegmentedControl<IngestMode>
            value={draft.ingestMode}
            onChange={(v) => setDraft((d) => ({ ...d, ingestMode: v }))}
            options={[
              { id: "copy", label: t("atlas.settings.modeCopy") },
              { id: "move", label: t("atlas.settings.modeMove") },
            ]}
          />
          <p className="text-xs text-text-tertiary">
            {draft.ingestMode === "copy" ? t("atlas.settings.modeCopyDesc") : t("atlas.settings.modeMoveDesc")}
          </p>
        </div>

        <div className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-primary/40 p-3">
          <Switch
            checked={draft.writeXmp}
            onChange={(v) => setDraft((d) => ({ ...d, writeXmp: v }))}
            label={t("atlas.settings.writeXmp")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("atlas.settings.writeXmpDesc")}</span>
        </div>

        {/* 立即生效：没设归档目录时也能关 / Takes effect at once, so it works without an archive folder too */}
        <div className="flex flex-col gap-1 rounded-md border border-border-color bg-bg-primary/40 p-3">
          <Switch
            checked={atlasOpening}
            onChange={(v) => updateSettings({ atlasOpening: v })}
            label={t("atlas.opening.setting")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("atlas.opening.settingDesc")}</span>
          <Switch
            checked={atlasOpeningDemo}
            onChange={(v) => updateSettings({ atlasOpeningDemo: v })}
            label={t("atlas.opening.demoSetting")}
          />
          <span className="pl-9 text-xs text-text-tertiary">{t("atlas.opening.demoSettingDesc")}</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-color pt-3">
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" icon={Trash2} onClick={() => void clearCache()}>
              {t("atlas.settings.clearCache")}
            </Button>
            {cacheMsg && <span className="text-xs text-text-secondary">{cacheMsg}</span>}
          </div>
          <button
            type="button"
            onClick={toggleSources}
            className="text-xs text-text-secondary underline-offset-2 hover:underline"
          >
            {t("atlas.settings.sources")}
          </button>
        </div>

        {showSources && (
          <div className="rounded-md bg-bg-primary p-3 text-xs text-text-secondary">
            {sources === null ? (
              <p>{t("atlas.loading")}</p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {sources.map((m) => (
                  <li key={m.key}>{m.value}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            {t("atlas.cancel")}
          </Button>
          <Button variant="primary" disabled={saving || !draft.archiveRoot} onClick={() => void save()}>
            {t("atlas.save")}
          </Button>
        </div>
      </div>
    </div>
  );
}
