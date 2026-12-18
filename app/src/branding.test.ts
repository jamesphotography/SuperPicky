import { describe, expect, it } from "vitest";
import tauriConf from "../src-tauri/tauri.conf.json";
import en from "./i18n/locales/en.json";
import zhCN from "./i18n/locales/zh-CN.json";
import zhTW from "./i18n/locales/zh-TW.json";

function collectStringValues(obj: unknown, prefix = ""): [string, string][] {
  if (typeof obj === "string") return [[prefix, obj]];
  if (!obj || typeof obj !== "object") return [];
  const out: [string, string][] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    out.push(...collectStringValues(v, path));
  }
  return out;
}

describe("SuperPicky branding", () => {
  it("configures SuperPicky productName, bundle identifier, and window title", () => {
    expect(tauriConf.productName).toBe("SuperPicky");
    expect(tauriConf.identifier).toBe("com.jamesphotography.superpicky");
    expect(tauriConf.app.windows[0].title).toBe("SuperPicky");
  });

  const locales = [
    ["en", en],
    ["zh-CN", zhCN],
    ["zh-TW", zhTW],
  ] as const;

  for (const [name, locale] of locales) {
    it(`sets app.name to SuperPicky and has no Birdsville/.birdsville in ${name}`, () => {
      expect(locale.app.name).toBe("SuperPicky");
      for (const [path, val] of collectStringValues(locale)) {
        expect(val, `${name}.${path}`).not.toContain("Birdsville");
        expect(val, `${name}.${path}`).not.toContain(".birdsville");
      }
    });
  }
});
