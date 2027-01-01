/**
 * 星级会不会写进照片。没写进去时 SuperPicky 自己照样显示星级（来自选片数据库），
 * 用户要到 Lightroom / Bridge 里筛不出来才发现，所以开始选片前就要说。
 *
 * Whether stars reach the photos. When they do not, SuperPicky still shows them (from its
 * own database), so people only notice in Lightroom or Bridge: say it before culling.
 */
export type MetadataOutputState = "written" | "noRating" | "none";

/** `values`: the engine's settings by key; one an older engine lacks counts as writing. */
export function metadataOutputState(values: Record<string, unknown>): MetadataOutputState {
  if (values.metadata_write_mode === "none") return "none";
  return values.metadata_write_rating === false ? "noRating" : "written";
}

/** The warning to show, null when the stars are written. */
export function metadataNoteKey(state: MetadataOutputState): string | null {
  return state === "written" ? null : `workbench.metadata_${state}`;
}
