/**
 * 当前打包的是哪个版本：默认是 SuperPicky，`vite --mode viewer` 打出看图版。
 * Which edition this build is: SuperPicky by default, the viewer with `vite --mode viewer`.
 */
import { IS_MAC } from "./platform";

export type Edition = "superpicky" | "viewer";

export const EDITION: Edition = import.meta.env.MODE === "viewer" ? "viewer" : "superpicky";

/** 是否带选鸟功能 / Whether bird culling is part of this build. */
export const HAS_CULLING: boolean = EDITION === "superpicky";

/** 官网 / Website. */
export const WEBSITE_URL = "https://superpicky.app";

/**
 * 能不能导入到 Apple 照片。看图版不提供：它要向系统申请控制「照片」App 的权限。
 * Whether photos can be imported into Apple Photos. Not in the viewer: it needs permission to control that app.
 */
export const HAS_APPLE_PHOTOS: boolean = HAS_CULLING && IS_MAC;

/** 顶栏上的一项或一组按钮 / One button or group of the top bar. */
export type ToolbarItem =
  | "openFolder" | "home" | "views" | "rating" | "filter" | "sort" | "panels" | "fullscreen"
  /** 对焦点、溢出警告、参数浮层、鹰眼 / Focus point, clipping, info overlay, navigator. */
  | "overlays"
  | "slideshow" | "secondScreen" | "rotate" | "export" | "metadata" | "send" | "reload" | "recent" | "ingest" | "settings";

/**
 * 顶栏放哪些按钮。看图版只放浏览、打星和筛选，其余在菜单和右键里。
 * What the top bar holds. The viewer keeps browsing, rating and filtering; the rest is in the menus.
 */
export const TOOLBAR: readonly ToolbarItem[] = HAS_CULLING
  ? ["home", "views", "overlays", "fullscreen", "slideshow", "secondScreen", "rotate", "filter", "export", "metadata", "send", "reload", "recent", "ingest", "settings"]
  : ["openFolder", "views", "rating", "filter", "sort", "panels", "fullscreen"];
