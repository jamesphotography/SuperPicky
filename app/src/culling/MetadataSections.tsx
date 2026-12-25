/**
 * 元数据编辑窗口里的选鸟内容：搜鸟种打标、按选片结果填写。
 * The culling parts of the metadata editor: tag with a species, fill in from culling results.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Search, Sparkles } from "lucide-react";
import { searchSpeciesRef, type SpeciesRefInfo, type SuperPickyRecord } from "../api";
import {
  buildSuperPickyPatch,
  countSyncableSuperPicky,
  DEFAULT_SP_SYNC_OPTIONS,
  speciesToKeywords,
  speciesToTitle,
  type SuperPickySyncOptions,
} from "../exifEditor";
import { ICON } from "../ui";

export interface CullingMetadata {
  /** 保存时要按选片结果填写的内容；null = 没打开 / What to fill in from culling results on save; null = off. */
  syncOptions: SuperPickySyncOptions | null;
  /** 放在「通用」页里的两块界面 / The two blocks shown on the General tab. */
  section: ReactNode;
}

/**
 * 搜鸟种打标，以及按识别出的鸟种填写标题、说明和关键词（没有识别结果时不显示）。
 * 状态放在这个 hook 里而不是组件里，切换标签页时不会丢。
 *
 * Tagging with a species, and filling title, description and keywords from the identified species
 * (hidden without any). The state lives in this hook, not in the blocks, so it survives tab changes.
 */
export function useCullingMetadata({
  indices,
  entryNames,
  spRecords,
  onPickSpecies,
}: {
  indices: number[];
  entryNames: string[];
  spRecords: (SuperPickyRecord | null)[] | null;
  /** `title` 为 null 表示不改标题 / `title` is null when the title stays as it is. */
  onPickSpecies: (species: { title: string | null; keywords: string[] }) => void;
}): CullingMetadata {
  const { t, i18n } = useTranslation();
  const preferTw = i18n.language === "zh-TW";
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SpeciesRefInfo[]>([]);
  const [searching, setSearching] = useState(false);
  const [fillTitle, setFillTitle] = useState(true);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits([]);
      setSearching(false);
      return;
    }
    let live = true;
    setSearching(true);
    const show = (rows: SpeciesRefInfo[]) => {
      if (!live) return;
      setHits(rows);
      setSearching(false);
    };
    const timer = window.setTimeout(() => {
      searchSpeciesRef(q).then(
        (rows) => show(rows.slice(0, 12)),
        () => show([]),
      );
    }, 160);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  const pick = (sp: SpeciesRefInfo) => {
    onPickSpecies({ title: fillTitle ? speciesToTitle(sp, preferTw) : null, keywords: speciesToKeywords(sp, preferTw) });
    setQuery("");
    setHits([]);
  };

  const [enabled, setEnabled] = useState(false);
  const [options, setOptions] = useState<SuperPickySyncOptions>(DEFAULT_SP_SYNC_OPTIONS);
  const count = useMemo(() => countSyncableSuperPicky(indices, spRecords), [indices, spRecords]);

  const set = (patch: Partial<SuperPickySyncOptions>) => setOptions((o) => ({ ...o, ...patch }));

  const preview = useMemo(() => {
    if (!enabled || !spRecords) return [];
    const rows: { name: string; title?: string | null; keywords: string[] }[] = [];
    for (let i = 0; i < indices.length && rows.length < 3; i++) {
      const idx = indices[i];
      const patch = buildSuperPickyPatch(spRecords[idx], options);
      if (patch) {
        rows.push({
          name: entryNames[i] ?? `#${idx + 1}`,
          title: patch.title,
          keywords: patch.keywords?.items ?? [],
        });
      }
    }
    return rows;
  }, [enabled, spRecords, indices, entryNames, options]);

  const tagger = (
    <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <Bird size={ICON.md} className="text-success" />
          <span>{t("exifEditor.speciesSearchTitle")}</span>
        </div>
        <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={fillTitle}
            onChange={(e) => setFillTitle(e.target.checked)}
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
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("exifEditor.speciesSearchPlaceholder")}
          className="w-full rounded-lg border border-border-color bg-bg-primary py-2 pr-3 pl-9 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none"
        />
      </div>
      {searching && (
        <div className="text-xs text-text-tertiary">{t("exifEditor.searching")}</div>
      )}
      {hits.length > 0 && (
        <div className="max-h-48 overflow-y-auto rounded-lg border border-border-color bg-bg-secondary divide-y divide-border-color">
          {hits.map((sp) => {
            const zh = preferTw ? (sp.zhTw ?? sp.zh) : (sp.zh ?? sp.zhTw);
            return (
              <button
                key={sp.classId}
                type="button"
                onClick={() => pick(sp)}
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
  );

  const sync = (
    <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 space-y-3">
      <label className="flex items-center justify-between gap-3 cursor-pointer select-none">
        <span className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <Sparkles size={ICON.md} className="text-warning" />
          {t("exifEditor.spSyncTitle", { count })}
        </span>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
      </label>
      {enabled && (
        <div className="space-y-3 border-t border-border-color pt-3">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-text-secondary">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={options.writeTitle}
                onChange={(e) => set({ writeTitle: e.target.checked })}
              />
              {t("exifEditor.spWriteTitle")}
            </label>
            {options.writeTitle && (
              <select
                value={options.titleFormat}
                onChange={(e) => set({ titleFormat: e.target.value as SuperPickySyncOptions["titleFormat"] })}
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
                checked={options.writeCaptionToDescription}
                onChange={(e) => set({ writeCaptionToDescription: e.target.checked })}
              />
              {t("exifEditor.spWriteCaption")}
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-text-secondary">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={options.includeCnKeyword}
                onChange={(e) => set({ includeCnKeyword: e.target.checked })}
              />
              {t("exifEditor.spKwCn")}
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={options.includeEnKeyword}
                onChange={(e) => set({ includeEnKeyword: e.target.checked })}
              />
              {t("exifEditor.spKwEn")}
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={options.includeFlightKeyword}
                onChange={(e) => set({ includeFlightKeyword: e.target.checked })}
              />
              {t("exifEditor.spKwFlight")}
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={options.includePickedKeyword}
                onChange={(e) => set({ includePickedKeyword: e.target.checked })}
              />
              {t("exifEditor.spKwPicked")}
            </label>
          </div>
          {preview.length > 0 && (
            <div className="rounded-lg bg-bg-secondary p-3 space-y-1.5 text-xs">
              <div className="font-medium text-text-tertiary">
                {t("exifEditor.spPreviewHeading")}
              </div>
              {preview.map((r) => (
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
  );

  return {
    syncOptions: enabled && count > 0 ? options : null,
    section: (
      <>
        {tagger}
        {count > 0 && sync}
      </>
    ),
  };
}
