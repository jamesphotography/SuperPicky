import { expect, test } from "vitest";
import engineEn from "../../locales/en_US.json";
import engineZhCN from "../../locales/zh_CN.json";
import engineZhTW from "../../locales/zh_TW.json";
import { labExports } from "./advancedFeatures";
import { MAX_COMPARE } from "./compareMath";
import en from "./i18n/locales/en.json";
import zhCN from "./i18n/locales/zh-CN.json";
import zhTW from "./i18n/locales/zh-TW.json";

const LOCALES = [
  ["en", en, engineEn],
  ["zh-CN", zhCN, engineZhCN],
  ["zh-TW", zhTW, engineZhTW],
] as const;

test.each(LOCALES)("%s: the home page names the rating levels as the settings do", (_name, app, engine) => {
  const w = app.workbench;
  const s = engine.skill_level;
  expect([w.skillBeginner, w.skillIntermediate, w.skillMaster, w.skillCustom]).toEqual([
    s.beginner,
    s.intermediate,
    s.master,
    s.custom,
  ]);
});

test.each(LOCALES)("%s: texts give the real number of photos to compare", (_name, app) => {
  const lines = JSON.stringify(app).match(/2–\d+/g);
  expect(lines?.length).toBeGreaterThanOrEqual(2);
  expect(new Set(lines)).toEqual(new Set([`2–${MAX_COMPARE}`]));
});

test("each export needs its own Labs switch and engine support", () => {
  const caps = new Set(["report", "export-ebird"]);
  const off = { labReportExport: false, labEbirdExport: false };
  expect(labExports(off, caps)).toEqual({ report: false, ebird: false });
  expect(labExports({ ...off, labReportExport: true }, caps)).toEqual({ report: true, ebird: false });
  expect(labExports({ ...off, labEbirdExport: true }, caps)).toEqual({ report: false, ebird: true });
  expect(labExports({ labReportExport: true, labEbirdExport: true }, new Set())).toEqual({ report: false, ebird: false });
});
