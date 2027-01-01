import type { ApplePhotosCandidate, StoredMark, SuperPickyRecord } from "./api";

/**
 * Apple Photos 导入纯逻辑（无 React 依赖）：相册名清洗与默认名生成、
 * 照片标题/说明/关键词元数据构造（与 4.x 口径一致）。
 *
 * Pure helpers for Apple Photos import: album-name sanitization/defaulting and
 * metadata assembly matching 4.x conventions.
 */

export function sanitizeAlbumName(value: string): string {
  return value
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function defaultAlbumName(sourceDir: string, today: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  const trimmed = sourceDir.replace(/[\\/]+$/, "");
  const folderName = sanitizeAlbumName(trimmed.split(/[\\/]/).pop() ?? "");
  return folderName ? `${stamp} ${folderName}` : `SuperPicky ${stamp}`;
}

function deduplicateKeywords(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const text = (raw ?? "").trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

export interface PhotoMetadataInput {
  path: string;
  sp: SuperPickyRecord | null;
  mark: StoredMark | null;
}

/**
 * 为单张照片构造写入 Apple Photos 的标题、说明与关键词。
 * 标题优先鸟种名（随界面语言主次）；关键词含中英文鸟名、星级与精选标记；
 * 关闭 `includeMetadata` 时返回空元数据，仅导入原图。
 *
 * Build title, description, and searchable keywords for one photo.
 */
export function buildPhotosCandidate(
  input: PhotoMetadataInput,
  opts: { includeMetadata: boolean; isEnglish: boolean },
): ApplePhotosCandidate {
  if (!opts.includeMetadata) {
    return { path: input.path, title: null, description: null, keywords: [] };
  }
  const sp = input.sp;
  const mark = input.mark;
  const cn = sp?.speciesCn?.trim() || null;
  const en = sp?.speciesEn?.trim() || null;
  const title = opts.isEnglish ? (en || cn) : (cn || en);

  const descParts: string[] = [];
  if (sp?.caption?.trim()) {
    descParts.push(sp.caption.trim());
  } else {
    const speciesLine = [cn, en].filter(Boolean).join(" / ");
    if (speciesLine && speciesLine !== title) descParts.push(speciesLine);
    const metrics: string[] = [];
    if (sp?.adjSharpness != null) metrics.push(`Sharpness ${sp.adjSharpness.toFixed(1)}`);
    if (sp?.nimaScore != null) metrics.push(`Aesthetics ${sp.nimaScore.toFixed(2)}`);
    if (sp?.isFlying) metrics.push("Flying");
    if (metrics.length > 0) descParts.push(metrics.join(" · "));
  }
  const description = descParts.length > 0 ? descParts.join("\n") : null;

  const rating = mark && !mark.noRating ? mark.rating : (sp?.rating ?? null);
  const picked = mark?.flag === "pick" || (mark?.flag !== "reject" && sp?.picked === true);
  const rejected = mark?.flag === "reject" || rating === -1;

  const keywords: Array<string | null> = [cn, en];
  if (rejected) {
    keywords.push("SuperPicky Rejected");
  } else if (rating !== null && rating >= 0) {
    keywords.push(`SuperPicky Rating ${rating}★`);
  }
  if (picked) {
    keywords.push("SuperPicky Picked");
  }

  return {
    path: input.path,
    title,
    description,
    keywords: deduplicateKeywords(keywords),
  };
}
