/**
 * 选鸟部分对外的唯一入口。`App.tsx` 只能从这里导入选鸟功能。
 * The only way into the culling part: `App.tsx` imports culling features from here and nowhere else.
 */
export { useCulling } from "./useCulling";
export type { Culling, CullingHost, CullingState } from "./types";
