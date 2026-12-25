/**
 * 当前打包的是哪个版本：默认是 SuperPicky，`vite --mode viewer` 打出看图版。
 * Which edition this build is: SuperPicky by default, the viewer with `vite --mode viewer`.
 */
import { IS_MAC } from "./platform";

export type Edition = "superpicky" | "viewer";

export const EDITION: Edition = import.meta.env.MODE === "viewer" ? "viewer" : "superpicky";

/** 是否带选鸟功能 / Whether bird culling is part of this build. */
export const HAS_CULLING: boolean = EDITION === "superpicky";

/** 菜单和窗口标题里的应用名 / App name for menus and window titles. */
export const APP_NAME: string = HAS_CULLING ? "SuperPicky" : "RawViewer";

/** 官网；看图版还没有 / Website; the viewer has none yet. */
export const WEBSITE_URL = HAS_CULLING ? "https://superpicky.app" : null;

/**
 * 能不能检查更新，要和后端 `brand::MANIFEST_URL` 一致。
 * Whether updates can be checked; must agree with `brand::MANIFEST_URL` in the back end.
 */
export const HAS_UPDATES: boolean = HAS_CULLING;

/**
 * 能不能导入到 Apple 照片。看图版不提供：它要向系统申请控制「照片」App 的权限。
 * Whether photos can be imported into Apple Photos. Not in the viewer: it needs permission to control that app.
 */
export const HAS_APPLE_PHOTOS: boolean = HAS_CULLING && IS_MAC;
