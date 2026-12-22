import { errorText } from "./errorText";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Check, FileSearch, MapPin, Search, ShieldAlert, Sparkles, Tag, Trash2 } from "lucide-react";
import clsx from "clsx";
import {
  metaApplyXmp,
  metaReadBatch,
  searchSpeciesRef,
  type BatchMetaSummary,
  type EditorPatch,
  type MetaApplyResult,
  type PlacePatch,
  type SpeciesRefInfo,
  type SuperPickyRecord,
} from "./api";
import { useCustomTags } from "./customTags";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { ExifInspectorTab } from "./ExifInspectorTab";
import { PlaceEditor, hasCoords, type PlaceDraft } from "./metadata/PlaceEditor";
import { PresetManager } from "./metadata/PresetManager";
import {
  toMetaUpdate,
  toPlaceUpdate,
  useMetaPresets,
  usePlaces,
  type Place,
} from "./metadata/presets";
import { useEscape } from "./metadata/shared";
import { Button, ICON } from "./ui";
import {
  DEFAULT_SP_SYNC_OPTIONS,
  buildSuperPickyPatch,
  buildSuperPickyPerItemPatches,
  countSyncableSuperPicky,
  formatKeywordsInput,
  isPatchEmpty,
  parseKeywordsInput,
  speciesToKeywords,
  speciesToTitle,
  type KeywordEditMode,
  type SuperPickySyncOptions,
} from "./exifEditor";

export interface ExifEditorDialogProps {
  generation: number;
  indices: number[];
  entryNames: string[];
  spRecords: (SuperPickyRecord | null)[] | null;
  onClose: () => void;
  onApplied: (result: MetaApplyResult) => void;
  /** Throws when the photos may not be changed now (shown in the dialog). */
  beforeApply: () => void;
}

type TabId = "general" | "place" | "inspect";
type PlaceMode = "keep" | "set" | "clear";

const EMPTY_PLACE: PlaceDraft = {
  id: "editor-one-off",
  name: "",
  lat: null,
  lon: null,
};

function placeToDraft(p: Place): PlaceDraft {
  return {
    id: p.id,
    name: p.name,
    lat: p.lat,
    lon: p.lon,
    alt: p.alt,
    countryCode: p.countryCode,
    country: p.country,
    state: p.state,
    city: p.city,
  };
}

const FIELD_CLS =
  "w-full rounded-lg border border-border-color bg-bg-primary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none";

export function ExifEditorDialog({
  generation,
  indices,
  entryNames,
  spRecords,
  beforeApply,
  onClose,
  onApplied,
}: ExifEditorDialogProps) {
  const { t, i18n } = useTranslation();
  const preferTw = i18n.language === "zh-TW";
  const presets = useMetaPresets();
  const savedPlaces = usePlaces();

  const [tab, setTab] = useState<TabId>("general");
  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<BatchMetaSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // General fields
  const [title, setTitle] = useState("");
  const [titleDirty, setTitleDirty] = useState(false);
  const [description, setDescription] = useState("");
  const [descDirty, setDescDirty] = useState(false);

  // Keywords
  const customTags = useCustomTags();
  const [kwMode, setKwMode] = useState<KeywordEditMode>("append");
  const [kwInput, setKwInput] = useState("");
  const [kwDirty, setKwDirty] = useState(false);

  // Preset
  const [presetId, setPresetId] = useState("");
  const [overwritePreset, setOverwritePreset] = useState(false);
  const [managePresetsOpen, setManagePresetsOpen] = useState(false);

  // Offline bird species search
  const [spQuery, setSpQuery] = useState("");
  const [spHits, setSpHits] = useState<SpeciesRefInfo[]>([]);
  const [spSearching, setSpSearching] = useState(false);
  const [spFillTitle, setSpFillTitle] = useState(true);
  const spSeq = useRef(0);

  // SuperPicky one-click sync
  const syncableSpCount = useMemo(
    () => countSyncableSuperPicky(indices, spRecords),
    [indices, spRecords],
  );
  const [spSyncEnabled, setSpSyncEnabled] = useState(false);
  const [spOpts, setSpOpts] = useState<SuperPickySyncOptions>(DEFAULT_SP_SYNC_OPTIONS);

  // Place / GPS
  const [placeMode, setPlaceMode] = useState<PlaceMode>("keep");
  const [selectedPlaceId, setSelectedPlaceId] = useState("");
  const [placeDraft, setPlaceDraft] = useState<PlaceDraft>(EMPTY_PLACE);
  const [overwriteGps, setOverwriteGps] = useState(false);

  // Apply state
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  useEscape(() => {
    if (!managePresetsOpen && !applying) onClose();
  });

  // Load current batch metadata from backend
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    metaReadBatch(generation, indices)
      .then((res) => {
        if (!alive) return;
        setSummary(res);
        setTitle(res.titleMixed ? "" : (res.title ?? ""));
        setTitleDirty(false);
        setDescription(res.descriptionMixed ? "" : (res.description ?? ""));
        setDescDirty(false);
        setKwInput("");
        setKwDirty(false);
        setLoading(false);
      })
      .catch((e) => {
        if (!alive) return;
        setLoadError(errorText(e));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [generation, indices]);

  // Debounced offline bird species search
  useEffect(() => {
    const q = spQuery.trim();
    if (!q) {
      setSpHits([]);
      setSpSearching(false);
      return;
    }
    const seq = ++spSeq.current;
    setSpSearching(true);
    const timer = window.setTimeout(() => {
      searchSpeciesRef(q)
        .then((rows) => {
          if (seq === spSeq.current) {
            setSpHits(rows.slice(0, 12));
            setSpSearching(false);
          }
        })
        .catch(() => {
          if (seq === spSeq.current) {
            setSpHits([]);
            setSpSearching(false);
          }
        });
    }, 160);
    return () => window.clearTimeout(timer);
  }, [spQuery]);

  const handlePickSpecies = (sp: SpeciesRefInfo) => {
    const kws = speciesToKeywords(sp, preferTw);
    const cur = parseKeywordsInput(kwInput);
    const merged = [...cur];
    for (const k of kws) {
      if (!merged.includes(k)) merged.push(k);
    }
    if (kwMode === "remove") setKwMode("append");
    setKwInput(formatKeywordsInput(merged));
    setKwDirty(true);
    if (spFillTitle) {
      setTitle(speciesToTitle(sp, preferTw));
      setTitleDirty(true);
    }
    setSpQuery("");
    setSpHits([]);
  };

  const handleClickExistingKeyword = (kw: string) => {
    const cur = parseKeywordsInput(kwInput);
    if (!cur.includes(kw)) {
      setKwInput(formatKeywordsInput([...cur, kw]));
      setKwDirty(true);
    }
  };

  const handleKwModeChange = (next: KeywordEditMode) => {
    setKwMode(next);
    if (next === "replace" && !kwDirty && summary) {
      setKwInput(formatKeywordsInput(summary.keywordsCommon));
    }
  };

  const handleSelectSavedPlace = (id: string) => {
    setSelectedPlaceId(id);
    const found = savedPlaces.find((p) => p.id === id);
    if (found) {
      setPlaceDraft(placeToDraft(found));
    }
  };

  // Build shared base patch from current form state
  const basePatch = useMemo<EditorPatch>(() => {
    const p: EditorPatch = {};
    if (titleDirty) p.title = title;
    if (descDirty) p.description = description;
    if (kwDirty) {
      const items = parseKeywordsInput(kwInput);
      if (kwMode === "replace" || items.length > 0) {
        p.keywords = { mode: kwMode, items };
      }
    }
    if (presetId) {
      const found = presets.find((x) => x.id === presetId);
      if (found) {
        p.preset = toMetaUpdate(found);
        p.overwritePreset = overwritePreset;
      }
    }
    if (placeMode === "clear") {
      p.place = { mode: "clear" };
    } else if (placeMode === "set" && hasCoords(placeDraft)) {
      const placePatch: PlacePatch = {
        mode: "set",
        place: toPlaceUpdate(placeDraft),
        overwrite: overwriteGps,
      };
      p.place = placePatch;
    }
    return p;
  }, [
    title,
    titleDirty,
    description,
    descDirty,
    kwMode,
    kwInput,
    kwDirty,
    presetId,
    presets,
    overwritePreset,
    placeMode,
    placeDraft,
    overwriteGps,
  ]);

  const spPreviewRows = useMemo(() => {
    if (!spSyncEnabled || !spRecords) return [];
    const rows: { name: string; title?: string | null; keywords: string[] }[] = [];
    for (let i = 0; i < indices.length && rows.length < 3; i++) {
      const idx = indices[i];
      const patch = buildSuperPickyPatch(spRecords[idx], spOpts);
      if (patch) {
        rows.push({
          name: entryNames[i] ?? `#${idx + 1}`,
          title: patch.title,
          keywords: patch.keywords?.items ?? [],
        });
      }
    }
    return rows;
  }, [spSyncEnabled, spRecords, indices, entryNames, spOpts]);

  const canApply = useMemo(() => {
    if (loading || applying) return false;
    if (summary && summary.editable === 0) return false;
    if (placeMode === "set" && !hasCoords(placeDraft)) return false;
    if (spSyncEnabled && syncableSpCount > 0) return true;
    return !isPatchEmpty(basePatch);
  }, [loading, applying, summary, placeMode, placeDraft, spSyncEnabled, syncableSpCount, basePatch]);

  const handleApply = async () => {
    if (!canApply) return;
    setApplying(true);
    setApplyError(null);
    try {
      beforeApply();
      let res: MetaApplyResult;
      if (spSyncEnabled && syncableSpCount > 0) {
        const perItem = buildSuperPickyPerItemPatches(
          indices,
          spRecords,
          spOpts,
          isPatchEmpty(basePatch) ? null : basePatch,
        );
        res = await metaApplyXmp({ generation, perItem });
      } else {
        res = await metaApplyXmp({ generation, indices, patch: basePatch });
      }
      onApplied(res);
      onClose();
    } catch (e) {
      setApplyError(errorText(e));
      setApplying(false);
    }
  };

  const countLabel =
    indices.length === 1
      ? entryNames[0] ?? t("exifEditor.onePhoto")
      : t("exifEditor.multiPhotos", { count: indices.length });

  return (
    <>
      <DialogShell
        title={t("exifEditor.title")}
        onClose={() => {
          if (!applying) onClose();
        }}
        widthClass={DIALOG_WIDTH.xl}
        expandable
      >
        <div className="flex min-h-0 flex-1 flex-col gap-5 text-sm text-text-primary">
          {/* Header bar: selection badge + spacious tab switcher */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-color pb-3.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="truncate text-base font-medium text-text-primary" title={countLabel}>
                {countLabel}
              </span>
              {summary && summary.total > summary.editable && (
                <span className="shrink-0 rounded-md bg-surface px-2 py-0.5 text-xs text-text-secondary">
                  {t("exifEditor.videosSkipped", { count: summary.total - summary.editable })}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 rounded-lg bg-bg-primary p-1 border border-border-color">
              <button
                type="button"
                onClick={() => setTab("general")}
                className={clsx(
                  "flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm transition-colors",
                  tab === "general"
                    ? "bg-select text-text-primary font-medium"
                    : "text-text-secondary hover:text-text-primary",
                )}
              >
                <Tag size={ICON.sm} />
                {t("exifEditor.tabGeneral")}
              </button>
              <button
                type="button"
                onClick={() => setTab("place")}
                className={clsx(
                  "flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm transition-colors",
                  tab === "place"
                    ? "bg-select text-text-primary font-medium"
                    : "text-text-secondary hover:text-text-primary",
                )}
              >
                <MapPin size={ICON.sm} />
                {t("exifEditor.tabPlace")}
                {summary && summary.hasGpsCount > 0 && (
                  <span className="rounded bg-surface px-1.5 py-0.5 text-xs text-text-secondary">
                    {summary.hasGpsCount}/{summary.editable}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setTab("inspect")}
                className={clsx(
                  "flex items-center gap-2 rounded-md px-3.5 py-1.5 text-sm transition-colors",
                  tab === "inspect"
                    ? "bg-select text-text-primary font-medium"
                    : "text-text-secondary hover:text-text-primary",
                )}
              >
                <FileSearch size={ICON.sm} />
                {t("exifEditor.tabInspect")}
              </button>
            </div>
          </div>

          {loadError && (
            <div className="rounded-lg border border-reject bg-surface px-4 py-3 text-sm text-reject">
              {loadError}
            </div>
          )}

          {tab === "inspect" ? (
            <div className="flex-1 overflow-y-auto pr-2">
              <ExifInspectorTab
                generation={generation}
                indices={indices}
                entryNames={entryNames}
              />
            </div>
          ) : loading ? (
            <div className="py-16 text-center text-sm text-text-tertiary">
              {t("exifEditor.loading")}
            </div>
          ) : summary && summary.editable === 0 ? (
            <div className="py-16 text-center text-sm text-text-tertiary">
              {t("exifEditor.noEditablePhotos")}
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto pr-2 space-y-5">
              {tab === "general" ? (
                <>
                  {/* Section 1: Core Text Fields (Title, Description, Keywords) */}
                  <div className="space-y-4">
                    <label className="block space-y-1.5">
                      <span className="flex items-center justify-between text-sm font-medium text-text-secondary">
                        <span>{t("exifEditor.fieldTitle")}</span>
                        {titleDirty && (
                          <span className="text-xs font-normal text-warning">
                            {t("exifEditor.modified")}
                          </span>
                        )}
                      </span>
                      <input
                        type="text"
                        value={title}
                        onChange={(e) => {
                          setTitle(e.target.value);
                          setTitleDirty(true);
                        }}
                        placeholder={
                          summary?.titleMixed
                            ? t("exifEditor.mixedPlaceholder")
                            : t("exifEditor.titlePlaceholder")
                        }
                        className={FIELD_CLS}
                      />
                    </label>

                    <label className="block space-y-1.5">
                      <span className="flex items-center justify-between text-sm font-medium text-text-secondary">
                        <span>{t("exifEditor.fieldDescription")}</span>
                        {descDirty && (
                          <span className="text-xs font-normal text-warning">
                            {t("exifEditor.modified")}
                          </span>
                        )}
                      </span>
                      <textarea
                        rows={3}
                        value={description}
                        onChange={(e) => {
                          setDescription(e.target.value);
                          setDescDirty(true);
                        }}
                        placeholder={
                          summary?.descriptionMixed
                            ? t("exifEditor.mixedPlaceholder")
                            : t("exifEditor.descriptionPlaceholder")
                        }
                        className={clsx(FIELD_CLS, "resize-y leading-relaxed")}
                      />
                    </label>

                    {/* Keywords */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-medium text-text-secondary">
                          {t("exifEditor.fieldKeywords")}
                        </span>
                        <div className="flex items-center gap-1 rounded-lg border border-border-color bg-bg-primary p-0.5">
                          {(["append", "remove", "replace"] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => handleKwModeChange(m)}
                              className={clsx(
                                "rounded-md px-2.5 py-1 text-xs transition-colors",
                                kwMode === m
                                  ? "bg-select text-text-primary font-medium"
                                  : "text-text-secondary hover:text-text-primary",
                              )}
                            >
                              {t(`exifEditor.kwMode.${m}`)}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        type="text"
                        value={kwInput}
                        onChange={(e) => {
                          setKwInput(e.target.value);
                          setKwDirty(true);
                        }}
                        placeholder={t(`exifEditor.kwPlaceholder.${kwMode}`)}
                        className={FIELD_CLS}
                      />
                      {summary && summary.keywordsAny.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-xs text-text-tertiary mr-1">
                            {t("exifEditor.existingKeywords")}:
                          </span>
                          {summary.keywordsAny.slice(0, 20).map((kw) => {
                            const isCommon = summary.keywordsCommon.includes(kw);
                            return (
                              <button
                                key={kw}
                                type="button"
                                onClick={() => handleClickExistingKeyword(kw)}
                                title={t("exifEditor.clickKeywordHint")}
                                className={clsx(
                                  "rounded-md border px-2.5 py-1 text-xs transition-colors hover:bg-surface",
                                  isCommon
                                    ? "border-border-color bg-bg-primary text-text-primary"
                                    : "border-dashed border-border-color bg-bg-primary text-text-tertiary",
                                )}
                              >
                                {kw}
                              </button>
                            );
                          })}
                        </div>
                      )}
                      {customTags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="text-xs text-text-tertiary mr-1">
                            {t("spSpecies.customTagCloud")}:
                          </span>
                          {customTags.slice(0, 20).map((tag) => (
                            <button
                              key={tag.label}
                              type="button"
                              onClick={() => handleClickExistingKeyword(tag.label)}
                              title={t("exifEditor.clickKeywordHint")}
                              className="rounded-full border border-accent/35 bg-accent/5 px-2.5 py-0.5 text-xs text-text-primary transition-colors hover:border-accent hover:bg-accent/15"
                            >
                              {tag.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Section 2: Offline Bird Species Quick Tagger */}
                  <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
                        <Bird size={ICON.md} className="text-success" />
                        <span>{t("exifEditor.speciesSearchTitle")}</span>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={spFillTitle}
                          onChange={(e) => setSpFillTitle(e.target.checked)}
                        />
                        {t("exifEditor.speciesAlsoFillTitle")}
                      </label>
                    </div>
                    <div className="relative">
                      <Search
                        size={ICON.sm}
                        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
                      />
                      <input
                        type="text"
                        value={spQuery}
                        onChange={(e) => setSpQuery(e.target.value)}
                        placeholder={t("exifEditor.speciesSearchPlaceholder")}
                        className={clsx(FIELD_CLS, "pl-9")}
                      />
                    </div>
                    {spSearching && (
                      <div className="text-xs text-text-tertiary">{t("exifEditor.searching")}</div>
                    )}
                    {spHits.length > 0 && (
                      <div className="max-h-48 overflow-y-auto rounded-lg border border-border-color bg-bg-secondary divide-y divide-border-color">
                        {spHits.map((sp) => {
                          const zh = preferTw ? (sp.zhTw ?? sp.zh) : (sp.zh ?? sp.zhTw);
                          return (
                            <button
                              key={sp.classId}
                              type="button"
                              onClick={() => handlePickSpecies(sp)}
                              className="flex w-full items-center justify-between gap-3 px-3.5 py-2 text-left text-sm hover:bg-surface transition-colors"
                            >
                              <div className="min-w-0 truncate">
                                <span className="font-medium text-text-primary">
                                  {zh || sp.en}
                                </span>
                                {zh && (
                                  <span className="ml-2 text-text-secondary">{sp.en}</span>
                                )}
                              </div>
                              {sp.sci && (
                                <span className="shrink-0 text-xs italic text-text-tertiary">
                                  {sp.sci}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Section 3: SuperPicky One-Click Sync */}
                  {syncableSpCount > 0 && (
                    <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 space-y-3">
                      <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
                        <span className="flex items-center gap-2 text-sm font-semibold text-text-primary">
                          <Sparkles size={ICON.md} className="text-warning" />
                          {t("exifEditor.spSyncTitle", { count: syncableSpCount })}
                        </span>
                        <input
                          type="checkbox"
                          checked={spSyncEnabled}
                          onChange={(e) => setSpSyncEnabled(e.target.checked)}
                        />
                      </label>
                      {spSyncEnabled && (
                        <div className="space-y-3 border-t border-border-color pt-3">
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-text-secondary">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={spOpts.writeTitle}
                                onChange={(e) =>
                                  setSpOpts((o) => ({ ...o, writeTitle: e.target.checked }))
                                }
                              />
                              {t("exifEditor.spWriteTitle")}
                            </label>
                            {spOpts.writeTitle && (
                              <select
                                value={spOpts.titleFormat}
                                onChange={(e) =>
                                  setSpOpts((o) => ({
                                    ...o,
                                    titleFormat: e.target.value as SuperPickySyncOptions["titleFormat"],
                                  }))
                                }
                                className="rounded-md border border-border-color bg-bg-secondary px-2.5 py-1 text-sm text-text-primary"
                              >
                                <option value="cnEn">{t("exifEditor.spFormatCnEn")}</option>
                                <option value="cnOnly">{t("exifEditor.spFormatCnOnly")}</option>
                                <option value="enOnly">{t("exifEditor.spFormatEnOnly")}</option>
                              </select>
                            )}
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={spOpts.writeCaptionToDescription}
                                onChange={(e) =>
                                  setSpOpts((o) => ({
                                    ...o,
                                    writeCaptionToDescription: e.target.checked,
                                  }))
                                }
                              />
                              {t("exifEditor.spWriteCaption")}
                            </label>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-text-secondary">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={spOpts.includeCnKeyword}
                                onChange={(e) =>
                                  setSpOpts((o) => ({ ...o, includeCnKeyword: e.target.checked }))
                                }
                              />
                              {t("exifEditor.spKwCn")}
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={spOpts.includeEnKeyword}
                                onChange={(e) =>
                                  setSpOpts((o) => ({ ...o, includeEnKeyword: e.target.checked }))
                                }
                              />
                              {t("exifEditor.spKwEn")}
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={spOpts.includeFlightKeyword}
                                onChange={(e) =>
                                  setSpOpts((o) => ({
                                    ...o,
                                    includeFlightKeyword: e.target.checked,
                                  }))
                                }
                              />
                              {t("exifEditor.spKwFlight")}
                            </label>
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={spOpts.includePickedKeyword}
                                onChange={(e) =>
                                  setSpOpts((o) => ({
                                    ...o,
                                    includePickedKeyword: e.target.checked,
                                  }))
                                }
                              />
                              {t("exifEditor.spKwPicked")}
                            </label>
                          </div>
                          {spPreviewRows.length > 0 && (
                            <div className="rounded-lg bg-bg-secondary p-3 space-y-1.5 text-xs">
                              <div className="font-medium text-text-tertiary">
                                {t("exifEditor.spPreviewHeading")}
                              </div>
                              {spPreviewRows.map((r) => (
                                <div
                                  key={r.name}
                                  className="flex items-baseline justify-between gap-3 text-text-secondary"
                                >
                                  <span className="truncate font-mono text-text-tertiary">
                                    {r.name}
                                  </span>
                                  <span className="truncate text-text-primary">
                                    {r.title ? `${r.title} · ` : ""}
                                    {r.keywords.join(", ")}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Section 4: Author / Copyright Preset */}
                  <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-text-primary">
                        {t("exifEditor.presetTitle")}
                      </span>
                      <button
                        type="button"
                        onClick={() => setManagePresetsOpen(true)}
                        className="text-xs text-text-secondary hover:text-text-primary underline"
                      >
                        {t("exifEditor.managePresets")}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <select
                        value={presetId}
                        onChange={(e) => setPresetId(e.target.value)}
                        className={clsx(FIELD_CLS, "flex-1 min-w-52")}
                      >
                        <option value="">{t("exifEditor.presetNone")}</option>
                        {presets.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                      {presetId && (
                        <label className="flex items-center gap-2 text-sm text-text-secondary cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={overwritePreset}
                            onChange={(e) => setOverwritePreset(e.target.checked)}
                          />
                          {t("exifEditor.overwritePreset")}
                        </label>
                      )}
                    </div>
                    {summary && (summary.creator || summary.rights) && (
                      <div className="text-xs text-text-tertiary">
                        {t("exifEditor.currentAuthor")}:{" "}
                        {[summary.creator, summary.rights].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                /* Tab 2: Place & GPS */
                <div className="space-y-4">
                  <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-sm text-text-secondary">
                      {t("exifEditor.gpsStatus", {
                        withGps: summary?.hasGpsCount ?? 0,
                        total: summary?.editable ?? 0,
                      })}
                      {summary?.location && (
                        <span className="ml-2 font-medium text-text-primary">
                          · {summary.location}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1 rounded-lg border border-border-color bg-bg-secondary p-1">
                      {(["keep", "set", "clear"] as const).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setPlaceMode(m)}
                          className={clsx(
                            "rounded-md px-3 py-1 text-xs transition-colors",
                            placeMode === m
                              ? m === "clear"
                                ? "bg-reject text-text-primary font-medium"
                                : "bg-select text-text-primary font-medium"
                              : "text-text-secondary hover:text-text-primary",
                          )}
                        >
                          {t(`exifEditor.placeMode.${m}`)}
                        </button>
                      ))}
                    </div>
                  </div>

                  {placeMode === "set" && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 flex-1 min-w-52">
                          <span className="shrink-0 text-sm text-text-secondary">
                            {t("exifEditor.savedPlace")}:
                          </span>
                          <select
                            value={selectedPlaceId}
                            onChange={(e) => handleSelectSavedPlace(e.target.value)}
                            className={clsx(FIELD_CLS, "flex-1")}
                          >
                            <option value="">{t("exifEditor.customPlace")}</option>
                            {savedPlaces.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <label className="flex items-center gap-2 text-sm text-text-secondary cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={overwriteGps}
                            onChange={(e) => setOverwriteGps(e.target.checked)}
                          />
                          {t("exifEditor.overwriteGps")}
                        </label>
                      </div>
                      <PlaceEditor
                        value={placeDraft}
                        onChange={(d) => {
                          setPlaceDraft(d);
                          setSelectedPlaceId("");
                        }}
                        nameOptional
                      />
                    </div>
                  )}

                  {placeMode === "clear" && (
                    <div className="flex items-start gap-3 rounded-xl border border-reject bg-bg-primary/60 p-4 text-sm text-text-secondary">
                      <Trash2 size={ICON.lg} className="shrink-0 text-reject mt-0.5" />
                      <div className="space-y-1.5">
                        <div className="font-semibold text-text-primary">
                          {t("exifEditor.clearGpsTitle")}
                        </div>
                        <div className="leading-relaxed">{t("exifEditor.clearGpsHint")}</div>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {applyError && (
            <div className="rounded-lg border border-reject bg-surface px-4 py-2.5 text-sm text-reject">
              {applyError}
            </div>
          )}

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-color pt-3.5">
            <div className="flex items-center gap-2 text-xs text-text-tertiary">
              <ShieldAlert size={ICON.sm} className="shrink-0" />
              <span>{t("exifEditor.safetyNote")}</span>
            </div>
            <div className="flex items-center gap-2.5">
              <Button variant="ghost" onClick={onClose} disabled={applying}>
                {tab === "inspect" ? t("exifEditor.close") : t("exifEditor.cancel")}
              </Button>
              {tab !== "inspect" && (
                <Button
                  variant="primary"
                  onClick={() => void handleApply()}
                  disabled={!canApply}
                >
                  <Check size={ICON.sm} />
                  {applying ? t("exifEditor.applying") : t("exifEditor.apply")}
                </Button>
              )}
            </div>
          </div>
        </div>
      </DialogShell>

      {managePresetsOpen && <PresetManager onClose={() => setManagePresetsOpen(false)} />}
    </>
  );
}
