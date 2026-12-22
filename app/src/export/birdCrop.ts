import { IDENTITY_CROP, isIdentityCrop, type CropSpec } from "./cropMath";

/**
 * 快速导出里「按鸟裁剪」与手动裁剪的合并规则：手动的优先（包括手动重置成整图）。
 * How bird crops and hand-made crops combine: the user's own wins, a reset to the whole frame included.
 */
export type Crops = Readonly<Record<number, CropSpec>>;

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
