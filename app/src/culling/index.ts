/**
 * 选鸟部分对外的唯一入口。`App.tsx` 只能从这里导入选鸟功能。
 * The only way into the culling part: `App.tsx` imports culling features from here and nowhere else.
 */
export { useCulling } from "./useCulling";
/** 调用引擎用的配置（批量改名撤销时同步选片记录）/ Engine settings, for keeping records in step with renames. */
export { getSuperPickyConfig as engineConfig } from "../superpickyRunner";
export type { Culling, CullingHost, CullingState } from "./types";
