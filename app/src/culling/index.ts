/**
 * 选鸟部分对外的唯一入口，用 `@culling` 导入；看图版把它换成空实现。
 * The only way into the culling part, imported as `@culling`; the viewer edition replaces it with an empty one.
 */
export { useCulling } from "./useCulling";
export { ApplePhotosDialog } from "../ApplePhotosDialog";
export { CullingFilters, CullingMoreFilters, CullingSortSelect, BirdCropButton, RunCullingButton } from "./FilterControls";
export { BirdCropOption, useBirdCrops } from "./BirdCropOption";
export { CullingFolderBadges, CullingFolderMenu } from "./FolderActions";
export { useCullingHelp } from "./HelpSections";
export { BirdTools, CullingMonitor, LabTools } from "./HomeSections";
export { CullingInfo, FillFromRecordButton, KeywordSuggestions } from "./InfoSections";
export { useCullingMetadata } from "./MetadataSections";
export { FitBirdButton } from "./FitBirdButton";
export { useBirdFrames, type BirdRectOf, type BirdTokenOf } from "./useBirdFrames";
export { useAutoCull } from "./AutoCull";
export { useBirdLift } from "./useBirdLift";
export { AnimationButton, AnimationDialog, AnimationMenuItem, useAnimationAvailable } from "./AnimationDialog";
export { ShareButtons } from "./ShareButtons";
export { CullingPhotoMenu, SpeciesMenuItems } from "./PhotoMenu";
export {
  BirdCropSetting,
  CullingAboutSections,
  cullingAcknowledgments,
  CullingAppSettings,
  cullingSettingsPages,
  StartupModeSetting,
  type CullingSettingsPageId,
} from "./SettingsPages";
export type { Culling, CullingHost, CullingState } from "./types";

import type { SuperPickyConfig } from "../api";
import { getSuperPickyConfig } from "../superpickyRunner";

/** 改名时让选片结果跟着改用的引擎设置；看图版没有 / Engine settings for keeping culling results in step with renames; the viewer has none. */
export const engineConfig = (): SuperPickyConfig | undefined => getSuperPickyConfig();
