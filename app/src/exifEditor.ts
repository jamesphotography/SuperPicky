import type {
  EditorPatch,
  ExifField,
  ExifGroup,
  KeywordsPatch,
  MetaPatchItem,
  SpeciesRefInfo,
  SuperPickyRecord,
} from "./api";

export type KeywordEditMode = "append" | "remove" | "replace";

export interface SuperPickySyncOptions {
  writeTitle: boolean;
  titleFormat: "cnEn" | "cnOnly" | "enOnly";
  writeCaptionToDescription: boolean;
  includeCnKeyword: boolean;
  includeEnKeyword: boolean;
  includeFlightKeyword: boolean;
  includePickedKeyword: boolean;
  flightTag: string;
  pickedTag: string;
}

export const DEFAULT_SP_SYNC_OPTIONS: SuperPickySyncOptions = {
  writeTitle: true,
  titleFormat: "cnEn",
  writeCaptionToDescription: false,
  includeCnKeyword: true,
  includeEnKeyword: true,
  includeFlightKeyword: true,
  includePickedKeyword: false,
  flightTag: "Flight",
  pickedTag: "SuperPicky",
};

/** Parses comma / Chinese comma / semicolon / newline separated keywords into unique trimmed tags. */
export function parseKeywordsInput(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,，;；\n]+/)) {
    const t = part.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/** Formats keywords array as a clean editable string. */
export function formatKeywordsInput(items: string[]): string {
  return items.join(", ");
}

/** Returns deduplicated bird species tags (local Chinese, English, scientific name). */
export function speciesToKeywords(sp: SpeciesRefInfo, preferTraditional = false): string[] {
  const zh = preferTraditional ? (sp.zhTw ?? sp.zh) : (sp.zh ?? sp.zhTw);
  const raw = [zh, sp.en, sp.sci];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const t = item?.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/** Formats a display title from a bird species reference row. */
export function speciesToTitle(sp: SpeciesRefInfo, preferTraditional = false): string {
  const zh = (preferTraditional ? (sp.zhTw ?? sp.zh) : (sp.zh ?? sp.zhTw))?.trim();
  const en = sp.en?.trim();
  if (zh && en && zh !== en) return `${zh} (${en})`;
  return zh || en || sp.sci?.trim() || "";
}

/** Builds a per-photo EditorPatch from a SuperPickyRecord according to `opts`. */
export function buildSuperPickyPatch(
  rec: SuperPickyRecord | null | undefined,
  opts: SuperPickySyncOptions,
): EditorPatch | null {
  if (!rec) return null;
  const cn = rec.speciesCn?.trim() || "";
  const en = rec.speciesEn?.trim() || "";
  const caption = rec.caption?.trim() || "";

  let title: string | undefined;
  if (opts.writeTitle && (cn || en)) {
    if (opts.titleFormat === "cnOnly") {
      title = cn || en;
    } else if (opts.titleFormat === "enOnly") {
      title = en || cn;
    } else {
      title = cn && en && cn !== en ? `${cn} (${en})` : cn || en;
    }
  }

  let description: string | undefined;
  if (opts.writeCaptionToDescription && caption) {
    description = caption;
  }

  const kws: string[] = [];
  const pushKw = (v: string) => {
    const t = v.trim();
    if (t && !kws.includes(t)) kws.push(t);
  };
  if (opts.includeCnKeyword && cn) pushKw(cn);
  if (opts.includeEnKeyword && en) pushKw(en);
  if (opts.includeFlightKeyword && rec.isFlying && opts.flightTag.trim()) pushKw(opts.flightTag);
  if (opts.includePickedKeyword && rec.picked && opts.pickedTag.trim()) pushKw(opts.pickedTag);

  if (!title && !description && kws.length === 0) return null;

  const patch: EditorPatch = {};
  if (title) patch.title = title;
  if (description) patch.description = description;
  if (kws.length > 0) patch.keywords = { mode: "append", items: kws };
  return patch;
}

function mergeKeywords(a: KeywordsPatch | null | undefined, b: KeywordsPatch | null | undefined): KeywordsPatch | undefined {
  if (!a) return b ?? undefined;
  if (!b) return a;
  if (a.mode === "append" && b.mode === "append") {
    const merged = [...a.items];
    for (const kw of b.items) {
      if (!merged.includes(kw)) merged.push(kw);
    }
    return { mode: "append", items: merged };
  }
  return b;
}

/** Merges a shared base patch with an optional per-photo overlay patch. */
export function mergeEditorPatches(
  base: EditorPatch | null | undefined,
  overlay: EditorPatch | null | undefined,
): EditorPatch | null {
  if (!base && !overlay) return null;
  if (!base) return overlay ?? null;
  if (!overlay) return base;
  return {
    title: overlay.title !== undefined ? overlay.title : base.title,
    description: overlay.description !== undefined ? overlay.description : base.description,
    keywords: mergeKeywords(base.keywords, overlay.keywords),
    preset: overlay.preset !== undefined ? overlay.preset : base.preset,
    overwritePreset: overlay.overwritePreset ?? base.overwritePreset,
    place: overlay.place ?? base.place,
  };
}

/** Builds per-photo MetaPatchItems for SuperPicky species sync. */
export function buildSuperPickyPerItemPatches(
  indices: number[],
  spRecords: (SuperPickyRecord | null)[] | null | undefined,
  opts: SuperPickySyncOptions,
  basePatch?: EditorPatch | null,
): MetaPatchItem[] {
  const items: MetaPatchItem[] = [];
  for (const index of indices) {
    const rec = spRecords?.[index] ?? null;
    const spPatch = buildSuperPickyPatch(rec, opts);
    const merged = mergeEditorPatches(basePatch, spPatch);
    if (merged && !isPatchEmpty(merged)) {
      items.push({ index, patch: merged });
    }
  }
  return items;
}

/** Returns true when `patch` would make no changes to any field. */
export function isPatchEmpty(patch: EditorPatch | null | undefined): boolean {
  if (!patch) return true;
  if (patch.title !== undefined && patch.title !== null) return false;
  if (patch.description !== undefined && patch.description !== null) return false;
  if (patch.keywords && (patch.keywords.mode === "replace" || patch.keywords.items.length > 0)) {
    return false;
  }
  if (patch.preset) return false;
  if (patch.place && patch.place.mode !== "keep") return false;
  return true;
}

/** Counts how many selected indices have a SuperPicky record with species or caption info. */
export function countSyncableSuperPicky(
  indices: number[],
  spRecords: (SuperPickyRecord | null)[] | null | undefined,
): number {
  if (!spRecords) return 0;
  let n = 0;
  for (const idx of indices) {
    const r = spRecords[idx];
    if (r && (r.speciesCn?.trim() || r.speciesEn?.trim() || r.caption?.trim() || r.isFlying || r.picked)) {
      n++;
    }
  }
  return n;
}

/** Filters ExifTool grouped fields by selected group ("ALL" or group name) and search query. */
export function filterInspectFields(
  groups: ExifGroup[],
  activeGroup: string,
  rawQuery: string,
): ExifField[] {
  const q = rawQuery.trim().toLowerCase();
  const out: ExifField[] = [];
  for (const g of groups) {
    if (activeGroup !== "ALL" && g.name !== activeGroup) continue;
    for (const f of g.fields) {
      if (
        !q ||
        f.tag.toLowerCase().includes(q) ||
        f.value.toLowerCase().includes(q) ||
        f.group.toLowerCase().includes(q)
      ) {
        out.push(f);
      }
    }
  }
  return out;
}
