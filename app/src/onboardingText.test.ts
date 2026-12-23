import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";
import { STEPS, tourStepText } from "./OnboardingDialog";
import en from "./i18n/locales/en.json";
import zhCN from "./i18n/locales/zh-CN.json";
import zhTW from "./i18n/locales/zh-TW.json";

// 5.0 RC1：引导最后一页标题直接显示「默认模式：{{mode}}」。
// RC1 showed a literal "{{mode}}" in the title of the last tour step.
describe.each([["en", en], ["zh-CN", zhCN], ["zh-TW", zhTW]] as const)("tour text %s", (lng, translation) => {
  it.each(["cull", "browse"] as const)("has no unfilled placeholder (%s)", async (mode) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } }, interpolation: { escapeValue: false } });
    for (const step of STEPS) {
      const { title, body } = tourStepText(step, mode, i18n.t);
      expect(title + body, step.id).not.toContain("{{");
    }
    const modeName = i18n.t(mode === "browse" ? "workbench.modeBrowse" : "workbench.modeCull");
    expect(tourStepText(STEPS[STEPS.length - 1], mode, i18n.t).title).toContain(modeName);
  });
});
