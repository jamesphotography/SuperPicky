import { describe, expect, it } from "vitest";
import tauriConf from "../src-tauri/tauri.conf.json";
import { buildResources } from "./i18n/resources";

const { en, "zh-CN": zhCN, "zh-TW": zhTW } = buildResources();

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

  const SUPERPICKY_WHITELIST = new Set([
    "app.name",
    "app.brandTitle",
    "spRun.notInstalledBody",
    "spRun.needsUpgradeBody",
    "exifEditor.spKwPicked",
    "spWriteback.unsupported",
    "spSpecies.unsupported",
    "engineSettings.unsupported",
    "doctor.unsupported",
    "applePhotos.folderHint",
    "applePhotos.permBody",
    "lightroom.desc",
    "atlas.video.credit",
    "about.telemetryDesc",
    "onboarding.telemetryNotice",
    "error.exiftoolUnavailable",
    "exifEditor.exiftoolMissingDesc",
  ]);

  for (const [name, locale] of locales) {
    it(`sets app.name to SuperPicky and has no Birdsville/.birdsville in ${name}`, () => {
      expect(locale.app.name).toBe("SuperPicky");
      for (const [path, val] of collectStringValues(locale)) {
        expect(val, `${name}.${path}`).not.toContain("Birdsville");
        expect(val, `${name}.${path}`).not.toContain(".birdsville");
      }
    });

    it(`only mentions SuperPicky in whitelisted keys in ${name}`, () => {
      const found = collectStringValues(locale)
        .filter(([, val]) => val.includes("SuperPicky"))
        .map(([path]) => path);
      for (const path of found) {
        expect(SUPERPICKY_WHITELIST.has(path), `unexpected SuperPicky mention in ${name}.${path}`).toBe(true);
      }
    });
  }
});
