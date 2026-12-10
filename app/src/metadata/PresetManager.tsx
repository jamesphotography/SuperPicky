import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Copy, Plus } from "lucide-react";
import clsx from "clsx";
import { DialogShell } from "../FileOpsDialogs";
import { Button } from "../ui";
import { PresetEditor } from "./PresetEditor";
import {
  deleteMetaPreset,
  duplicateMetaPreset,
  newMetaPreset,
  saveMetaPreset,
  useMetaPresets,
  type MetaPreset,
} from "./presets";
import { ConfirmDeleteButton, useAutosave, useEscape } from "./shared";

export function PresetManager({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  useEscape(onClose);
  const presets = useMetaPresets();
  const [selectedId, setSelectedId] = useState<string | null>(presets[0]?.id ?? null);
  const [draft, setDraft] = useState<MetaPreset | null>(presets[0] ?? null);
  const nameRef = useRef<HTMLInputElement>(null);
  const focusName = useRef(false);
  const { touch, flush, cancel } = useAutosave<MetaPreset>(saveMetaPreset, (p) => p.name.trim() !== "");

  useEffect(() => {
    if (focusName.current && draft) {
      focusName.current = false;
      nameRef.current?.focus();
      nameRef.current?.select();
    }
  }, [draft?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (p: MetaPreset | null) => {
    flush();
    setSelectedId(p?.id ?? null);
    setDraft(p);
  };
  const create = (p: MetaPreset) => {
    flush();
    saveMetaPreset(p);
    focusName.current = true;
    setSelectedId(p.id);
    setDraft(p);
  };
  const remove = () => {
    if (!draft) return;
    const id = draft.id;
    const rest = presets.filter((p) => p.id !== id);
    cancel();
    deleteMetaPreset(id);
    setSelectedId(rest[0]?.id ?? null);
    setDraft(rest[0] ?? null);
  };

  return (
    <DialogShell title={t("ingest.meta.presetsTitle")} onClose={onClose} widthClass="max-w-3xl">
      <div className="flex h-[60vh] gap-3 text-sm">
        <div className="flex w-52 shrink-0 flex-col gap-2">
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" icon={Plus} onClick={() => create(newMetaPreset(t("ingest.meta.newPresetName")))}>
              {t("ingest.meta.new")}
            </Button>
            <Button
              size="sm"
              icon={Copy}
              disabled={!draft}
              onClick={() => draft && create(duplicateMetaPreset(draft, t("ingest.meta.copySuffix")))}
            >
              {t("ingest.meta.duplicate")}
            </Button>
            <ConfirmDeleteButton key={selectedId ?? "none"} disabled={!draft} onConfirm={remove} />
          </div>
          <div className="flex-1 overflow-y-auto rounded-md border border-border-color bg-bg-primary/60 p-1">
            {presets.length === 0 && (
              <div className="px-2 py-3 text-xs text-text-tertiary">{t("ingest.meta.emptyList")}</div>
            )}
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => select(p)}
                className={clsx(
                  "block w-full truncate rounded px-2 py-1.5 text-left text-xs transition-colors",
                  p.id === selectedId
                    ? "bg-card-active text-text-primary"
                    : "text-text-secondary hover:bg-bg-secondary hover:text-text-primary",
                )}
              >
                {p.name}
              </button>
            ))}
          </div>
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto pr-1">
          {draft && (
            <PresetEditor
              key={draft.id}
              preset={draft}
              nameRef={nameRef}
              onChange={(p) => {
                setDraft(p);
                touch(p);
              }}
              onBlur={flush}
            />
          )}
        </div>
      </div>
      <div className="flex justify-end">
        <Button variant="primary" onClick={onClose}>
          {t("ingest.meta.close")}
        </Button>
      </div>
    </DialogShell>
  );
}
