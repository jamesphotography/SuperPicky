/**
 * 看图版专用检查，用 `pnpm test:viewer` 运行；普通的 `pnpm test` 不跑它。
 * Checks for the viewer edition, run by `pnpm test:viewer`; the ordinary `pnpm test` skips them.
 */
import { describe, expect, it } from "vitest";
import * as culling from "@culling";
import tauriConf from "../src-tauri/tauri.viewer.conf.json";
import plist from "../src-tauri/Info.viewer.plist?raw";
import scanner from "../src-tauri/src/scanner.rs?raw";
import hooks from "../packaging/windows/viewer-hooks.nsh?raw";
import { tipKeys, videoCopyKeys } from "./advancedFeatures";
import { BUILTIN_RENAME_PRESETS, DEFAULT_RENAME_OPTIONS, RENAME_TOKENS } from "./batchRename";
import type { CullingHost, CullingState } from "./culling/types";
import { EDITION, HAS_APPLE_PHOTOS, HAS_CULLING, TOOLBAR } from "./edition";
import { getSettings } from "./settings";
import { WATERMARK_TOKENS } from "./export/watermarks";
import { buildResources } from "./i18n/resources";
import { ALL_FILTER_DIMENSIONS } from "./metadataFilter";

const LANGS = ["en", "zh-CN", "zh-TW"] as const;
const BIRD_WORDS = /鸟|鳥|物种|物種|SuperPicky|Birdsville|eBird|YOLO|\bbirds?\b|species/i;
/** 本软件自己的名字，检查时先去掉 / This app's own name, removed before checking. */
const OWN_NAMES = { en: "SuperPicky Photo", "zh-CN": "SuperPicky 摄影版", "zh-TW": "SuperPicky 攝影版" };
/** 只有这一处要说出完整版：请用户去那里改名 / The only text that names the full edition. */
const MAY_NAME_SUPERPICKY = ["batchRename.managedBySuperpicky"];

function leaves(node: object, prefix = ""): [string, string][] {
  return Object.entries(node).flatMap(([k, v]) =>
    typeof v === "string" ? [[`${prefix}${k}`, v] as [string, string]] : leaves(v as object, `${prefix}${k}.`),
  );
}

describe("viewer edition", () => {
  it("is built without culling", () => {
    expect(EDITION).toBe("viewer");
    expect(HAS_CULLING).toBe(false);
    expect(HAS_APPLE_PHOTOS).toBe(false);
  });

  it("is an edition of SuperPicky: own name and identifier, same version", () => {
    expect(tauriConf.productName).toBe(OWN_NAMES.en);
    expect(tauriConf.app.windows[0].title).toBe(OWN_NAMES.en);
    expect(tauriConf.identifier).toBe("com.jamesphotography.superpicky.photo");
    // 版本号只写在 tauri.conf.json 一处 / The version lives in tauri.conf.json only.
    expect(tauriConf).not.toHaveProperty("version");
    for (const lang of LANGS) {
      const text = new Map(leaves(buildResources()[lang]));
      expect([text.get("app.name"), text.get("app.brandTitle")]).toEqual([OWN_NAMES[lang], OWN_NAMES[lang]]);
    }
  });

  it.each(LANGS)("the update texts in %s promise no models or light package", (lang) => {
    const found = leaves(buildResources()[lang]).filter(([k, text]) => /^(update|help)\./.test(k) && /模型|轻量|輕量|lightweight|\bmodels?\b/i.test(text));
    expect(found).toEqual([]);
  });

  it("the empty culling part changes nothing", () => {
    const homes: boolean[] = [];
    const host = { current: { setHome: (on: boolean) => homes.push(on) } as unknown as CullingHost };
    const c = culling.useCulling({} as CullingState, host);
    expect(c.records).toBeNull();
    expect(c.matches(0)).toBe(true);
    expect(c.compare).toBeNull();
    expect(c.filterActive).toBe(false);
    expect(c.filterReady(1)).toBe(true);
    expect(c.groupBursts([0], [], () => ({}) as never, null, 5)).toEqual([]);
    expect(c.renderHome(null, null)).toBeNull();
    expect(c.renderPage(false)).toBeNull();
    expect([c.toolbarModes, c.toolbarPhoto, c.toolbarStatus, c.banner]).toEqual([null, null, null, null]);
    expect(Object.values(c.dialogs)).toEqual([null, null, null, null, null, null]);
    expect([c.marksLocked, c.keysBlocked, c.dialogOpen, c.statsOpen]).toEqual([false, false, false, false]);
    expect(c.onMenu("birdid")).toBe(false);
    c.helpProps.onSwitchToBrowse();
    expect(homes).toEqual([true]);
    expect(culling.cullingSettingsPages).toEqual([]);
    expect(culling.engineConfig()).toBeUndefined();
  });

  it("the toolbar holds only browsing, rating and filtering", () => {
    expect(TOOLBAR).toEqual(["openFolder", "views", "rating", "filter", "sort", "panels", "fullscreen"]);
  });

  it("starts in the browser, without splash, guide or bird crops", () => {
    expect(getSettings()).toMatchObject({ startupMode: "browse", showSplash: false, onboardingCompleted: true, labsIntroSeen: true, labBirdStats: false, gridBirdCrop: false });
  });

  it.each(LANGS)("no text in %s mentions birds", (lang) => {
    const found = leaves(buildResources()[lang]).filter(([, text]) => BIRD_WORDS.test(text.split(OWN_NAMES[lang]).join("")));
    expect(found.filter(([key]) => !MAY_NAME_SUPERPICKY.includes(key))).toEqual([]);
  });

  it.each(LANGS)("no text in %s offers the import to Apple Photos", (lang) => {
    const found = leaves(buildResources()[lang]).filter(([, text]) => /Apple Photos|Apple (照片|相片)|osascript/i.test(text));
    expect(found).toEqual([]);
  });

  it("the three languages have the same keys", () => {
    const keys = LANGS.map((l) => [...new Set(leaves(buildResources()[l]).map(([k]) => k.replace(/_(one|other)$/, "")))].sort());
    expect(keys[1]).toEqual(keys[0]);
    expect(keys[2]).toEqual(keys[0]);
  });

  it("offers no species in file names, watermarks and tips", () => {
    const tokens = [...RENAME_TOKENS, ...WATERMARK_TOKENS, DEFAULT_RENAME_OPTIONS.template, ...BUILTIN_RENAME_PRESETS.map((p) => p.template)];
    expect(tokens.filter((t) => /species/i.test(t))).toEqual([]);
    expect(tipKeys({ panorama: false, videoSkim: true })).not.toContain("tips.speciesLock");
  });
});

const sources = import.meta.glob("./**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

/** 从入口出发，看图版会打包进去的源文件 / Source files the viewer bundles, walked from the entry. */
function reached(): Set<string> {
  const seen = new Set<string>();
  const todo = ["./main.tsx"];
  while (todo.length > 0) {
    const file = todo.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of sources[file].matchAll(/^(?:import|export)\b(?!\s+type\b)(?:[^;"]*?\bfrom\s+)?\s*"([^"]+)"|(?<!typeof )\bimport\("([^"]+)"\)/gm)) {
      const spec = m[1] ?? m[2];
      const base = spec === "@culling" ? "./culling/stub" : spec.startsWith(".") ? new URL(spec, `file:///${file.slice(2)}`).pathname.replace(/^\//, "./") : null;
      const hit = base && [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((f) => f in sources);
      if (hit) todo.push(hit);
    }
  }
  return seen;
}

describe("viewer bundle", () => {
  const files = reached();

  it("reaches the app but none of the culling code", () => {
    expect(files.size).toBeGreaterThan(80);
    expect([...files].filter((f) => f.startsWith("./culling/")).sort()).toEqual(["./culling/filter.ts", "./culling/stub.ts"]);
    expect([...files].filter((f) => /SuperPicky(Dialog|Workbench)|BirdId|\/stats\/|Aesthetics|Panorama|Onboarding|Lightroom|[aA]pplePhotos/.test(f))).toEqual([]);
  });

  it("has every text the screens use", () => {
    /** 只在有选片结果时才显示 / Shown only with culling results. */
    const cullingOnly = /^(sp|aesthetics|spRun|birdid)\./;
    const used = new Set<string>();
    for (const f of files) for (const m of sources[f].matchAll(/\bt\(\s*["']([\w.]+)["']/g)) used.add(m[1]);
    const dynamic = [
      ...tipKeys({ panorama: false, videoSkim: true }),
      ...tipKeys({ panorama: false, videoSkim: false }),
      videoCopyKeys(true).featBrowseDesc,
      videoCopyKeys(false).featBrowseDesc,
      ...BUILTIN_RENAME_PRESETS.map((p) => p.labelKey!),
      ...RENAME_TOKENS.map((tok) => `batchRename.tokenTip.${tok.replace(/[{}:0-9-]/g, "")}`),
      ...ALL_FILTER_DIMENSIONS.map((d) => `metaFilter.dim.${d}`),
    ];
    for (const lang of LANGS) {
      const have = new Set(leaves(buildResources()[lang]).map(([k]) => k));
      const missing = [...used, ...dynamic].filter((k) => !have.has(k) && !have.has(`${k}_other`) && !cullingOnly.test(k));
      expect(missing.filter((k) => !HIDDEN_IN_VIEWER.includes(k)), lang).toEqual([]);
    }
  });
});

/** 代码里有、但看图版走不到的文案 / Texts in shared code on paths the viewer never takes. */
const HIDDEN_IN_VIEWER = [
  "menu.applePhotos",
  "applePhotos.menuItem",
  "menu.birdCrop",
  "menu.tools",
  "menu.openWorkbench",
  "menu.openStats",
  "menu.openBest",
  "menu.birdid",
  "menu.speciesLookup",
  "menu.animation",
  "animation.selectAtLeastTwo",
  "menu.panoStitch",
  "menu.helpOnboarding",
  "menu.helpWebsite",
  "batchRename.recordsFailed",
  "batchRename.cullUnfinished",
  "burstStack.engineMixed",
  "burstStack.engineAll",
];

// 「打开方式」：格式表以 scanner.rs 为准，加了新格式这里会提醒 / "Open with": scanner.rs is the list of formats.
describe("open with", () => {
  const rustList = (name: string) =>
    [...(new RegExp(`const ${name}: &\\[&str\\] = &\\[([^\\]]*)\\]`).exec(scanner)?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]);
  const formats = rustList("EXTENSIONS");
  const heif = rustList("HEIF");

  it("reads the formats from the scanner", () => {
    expect(formats).toContain("nef");
    expect(heif.sort()).toEqual(["heic", "heif", "hif"]);
  });

  it("macOS: every picture format, as an alternate viewer", () => {
    expect(tauriConf.bundle.macOS.infoPlist).toBe("Info.viewer.plist");
    const listed = /<key>CFBundleTypeExtensions<\/key>\s*<array>([^]*?)<\/array>/.exec(plist)?.[1] ?? "";
    expect([...listed.matchAll(/<string>(\w+)<\/string>/g)].map((m) => m[1]).sort()).toEqual([...formats].sort());
    expect(plist).toMatch(/<key>CFBundleTypeRole<\/key>\s*<string>Viewer<\/string>/);
    expect(plist).toMatch(/<key>LSHandlerRank<\/key>\s*<string>Alternate<\/string>/);
    expect(plist.match(/<key>LSHandlerRank<\/key>/g)).toHaveLength(1);
  });

  it("Windows: every format it can show, without HEIF", () => {
    expect(tauriConf.bundle.windows.nsis.installerHooks).toBe("../packaging/windows/viewer-hooks.nsh");
    const listed = [...hooks.matchAll(/^\s*!insertmacro \$\{ACTION\} "(\w+)"/gm)].map((m) => m[1]);
    expect(listed.sort()).toEqual(formats.filter((f) => !heif.includes(f)).sort());
  });

  it("Windows: never touches the default program", () => {
    // Tauri's own associations overwrite each extension's default program.
    expect(tauriConf.bundle).not.toHaveProperty("fileAssociations");
    const writes = [...hooks.matchAll(/^\s*WriteReg\w+ SHCTX "([^"]+)" "([^"]*)"/gm)];
    expect(writes.length).toBeGreaterThan(0);
    for (const [, key, name] of writes) {
      if (/^Software\\Classes\\\./.test(key)) {
        expect(key).toBe("Software\\Classes\\.${EXT}\\OpenWithProgids");
        expect(name).toBe("${VIEWER_PROGID}");
      } else {
        expect(key).toMatch(/^Software\\Classes\\(\$\{VIEWER_PROGID\}|\$\{VIEWER_APPKEY\})(\\|$)/);
      }
    }
    expect(hooks).not.toMatch(/UserChoice|APP_ASSOCIATE/);
  });

  it("Windows: uninstalling removes its own entries and nothing else", () => {
    const deletes = [...hooks.matchAll(/^\s*(DeleteReg\w+) (.*)$/gm)].map((m) => `${m[1]} ${m[2].trim()}`);
    expect(deletes.sort()).toEqual([
      'DeleteRegKey SHCTX "Software\\Classes\\${VIEWER_APPKEY}"',
      'DeleteRegKey SHCTX "Software\\Classes\\${VIEWER_PROGID}"',
      'DeleteRegValue SHCTX "Software\\Classes\\.${EXT}\\OpenWithProgids" "${VIEWER_PROGID}"',
    ]);
    expect(hooks).toMatch(/!macro NSIS_HOOK_POSTINSTALL/);
    expect(hooks).toMatch(/!macro NSIS_HOOK_PREUNINSTALL/);
  });
});
