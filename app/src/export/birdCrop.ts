import { IDENTITY_CROP, isIdentityCrop, type CropSpec } from "./cropMath";

/**
 * 快速导出里「按鸟裁剪」与手动裁剪的合并规则：手动的优先（包括手动重置成整图）。
 * How bird crops and hand-made crops combine: the user's own wins, a reset to the whole frame included.
 */
export type Crops = Readonly<Record<number, CropSpec>>;

/** 批量按鸟裁剪的比例预设 / Batch aspect-ratio presets for Quick Export bird crops. */
export type BirdCropRatioId = "original" | "3:2" | "4:3" | "16:9" | "1:1" | "4:5" | "3:4" | "9:16";

export interface BirdCropRatioPreset {
  id: BirdCropRatioId;
  /** 目标像素宽高比（null 表示跟随每张照片原图比例）/ Target pixel w/h ratio (null = photo's own aspect). */
  aspect: number | null;
}

export const BIRD_CROP_RATIOS: readonly BirdCropRatioPreset[] = [
  { id: "original", aspect: null },
  { id: "3:2", aspect: 3 / 2 },
  { id: "4:3", aspect: 4 / 3 },
  { id: "16:9", aspect: 16 / 9 },
  { id: "1:1", aspect: 1 },
  { id: "4:5", aspect: 4 / 5 },
  { id: "3:4", aspect: 3 / 4 },
  { id: "9:16", aspect: 9 / 16 },
];

export function resolveBirdCropAspect(id: BirdCropRatioId): number | null {
  return BIRD_CROP_RATIOS.find((p) => p.id === id)?.aspect ?? null;
}

/** 批量按鸟裁剪的四周留白松紧度 / Margin tightness presets around the bird. */
export type BirdCropFramingId = "tight" | "standard" | "loose";

export interface BirdCropFramingPreset {
  id: BirdCropFramingId;
  /** 四周留白占鸟体长边的比例（0.35 与网格保头裁剪一致）/ Margin share of bird long side (0.35 = grid default). */
  room: number;
}

export const BIRD_CROP_FRAMINGS: readonly BirdCropFramingPreset[] = [
  { id: "tight", room: 0.2 },
  { id: "standard", room: 0.35 },
  { id: "loose", room: 0.55 },
];

export function resolveBirdCropRoom(id: BirdCropFramingId): number {
  return BIRD_CROP_FRAMINGS.find((p) => p.id === id)?.room ?? 0.35;
}

/** The crop photo `idx` is exported with. `birds`: null while bird crops are off. */
export function cropFor(idx: number, manual: Crops, birds: Crops | null): CropSpec {
  return manual[idx] ?? birds?.[idx] ?? IDENTITY_CROP;
}

/** Crops to send with the export; photos exported whole are left out. */
export function cropsToExport(indices: readonly number[], manual: Crops, birds: Crops | null): Record<number, CropSpec> {
  const out: Record<number, CropSpec> = {};
  for (const idx of indices) {
    const c = cropFor(idx, manual, birds);
    if (!isIdentityCrop(c)) out[idx] = c;
  }
  return out;
}

/** Manual crops without the "whole frame" ones, so bird crops apply to those photos again. */
export function dropResets(manual: Crops): Record<number, CropSpec> {
  return Object.fromEntries(Object.entries(manual).filter(([, c]) => !isIdentityCrop(c)));
}
