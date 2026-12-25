import { describe, expect, it } from "vitest";
import { buildResources } from "./i18n/resources";

const { en, "zh-CN": zhCN, "zh-TW": zhTW } = buildResources("superpicky");

const NEW_MENU_KEYS = [
  "quickExport",
  "batchRename",
  "editMetadata",
  "metadataFilter",
  "edit",
  "undo",
  "redo",
  "cut",
  "copy",
  "paste",
  "selectAll",
  "window",
  "minimize",
  "zoom",
  "maximize",
  "closeWindow",
  "about",
  "services",
  "hide",
  "hideOthers",
  "showAll",
  "quit",
] as const;

const APP_INTERPOLATED_KEYS = ["about", "hide", "quit"] as const;

describe("menu i18n keys", () => {
  const locales = [
    ["en", en.menu as Record<string, string>],
    ["zh-CN", zhCN.menu as Record<string, string>],
    ["zh-TW", zhTW.menu as Record<string, string>],
  ] as const;

  for (const [name, menu] of locales) {
    it(`has all 22 new menu keys non-empty in ${name}`, () => {
      for (const key of NEW_MENU_KEYS) {
        expect(typeof menu[key], `${name}.menu.${key}`).toBe("string");
        expect(menu[key].trim().length, `${name}.menu.${key} non-empty`).toBeGreaterThan(0);
      }
    });

    it(`includes {{app}} interpolation in about/hide/quit for ${name}`, () => {
      for (const key of APP_INTERPOLATED_KEYS) {
        expect(menu[key], `${name}.menu.${key}`).toContain("{{app}}");
      }
    });
  }
});
