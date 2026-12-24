/**
 * 当前打包的是哪个版本：默认是 SuperPicky，`vite --mode viewer` 打出看图版。
 * Which edition this build is: SuperPicky by default, the viewer with `vite --mode viewer`.
 */
export type Edition = "superpicky" | "viewer";

export const EDITION: Edition = import.meta.env.MODE === "viewer" ? "viewer" : "superpicky";

/** 是否带选鸟功能 / Whether bird culling is part of this build. */
export const HAS_CULLING: boolean = EDITION === "superpicky";

/** 菜单和窗口标题里的应用名 / App name for menus and window titles. */
export const APP_NAME = "SuperPicky";
