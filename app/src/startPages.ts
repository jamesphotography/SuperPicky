import type { TFunction } from "i18next";
import { Bird, Images, TreePine, type LucideIcon } from "lucide-react";
import type { StartupMode } from "./settings";

const PAGES: readonly { id: StartupMode; icon: LucideIcon; key: string }[] = [
  { id: "atlas", icon: TreePine, key: "workbench.modeAtlas" },
  { id: "cull", icon: Bird, key: "workbench.modeCull" },
  { id: "browse", icon: Images, key: "workbench.modeBrowse" },
];

/** 三个首页；顶部切换、设置、引导和图鉴里的提示都用这一份。
 *  The three start pages, shared by the toolbar, Settings, the guide and the note in the atlas. */
export const startPageOptions = (withAtlas: boolean, t: TFunction) =>
  PAGES.filter((p) => withAtlas || p.id !== "atlas").map(({ id, icon, key }) => ({ id, icon, label: t(key) }));

export const startPageName = (mode: StartupMode, t: TFunction) => t(PAGES.find((p) => p.id === mode)!.key);
