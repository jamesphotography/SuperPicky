import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";
import { LABS_STEPS, STEPS, startupSteps, tourStepText } from "./OnboardingDialog";
import { buildResources } from "./i18n/resources";

const { en, "zh-CN": zhCN, "zh-TW": zhTW } = buildResources();

describe("which guide opens at startup", () => {
  it("is the whole guide for new users, the Labs page once after an update, then nothing", () => {
    expect(startupSteps({ onboardingCompleted: false, labsIntroSeen: false })).toBe(STEPS);
    expect(startupSteps({ onboardingCompleted: true, labsIntroSeen: false })).toBe(LABS_STEPS);
    expect(startupSteps({ onboardingCompleted: true, labsIntroSeen: true })).toBeNull();
    expect(LABS_STEPS.map((s) => s.id)).toEqual(["labs"]);
  });
});

// 5.0 RC1：引导最后一页标题直接显示「默认模式：{{mode}}」。
// RC1 showed a literal "{{mode}}" in the title of the last tour step.
describe.each([["en", en], ["zh-CN", zhCN], ["zh-TW", zhTW]] as const)("tour text %s", (lng, translation) => {
  it.each(["atlas", "cull", "browse"] as const)("has no unfilled placeholder (%s)", async (mode) => {
    const i18n = createInstance();
    await i18n.init({ lng, resources: { [lng]: { translation } }, interpolation: { escapeValue: false } });
    for (const step of STEPS) {
      const { title, body } = tourStepText(step, mode, i18n.t);
      expect(title + body, step.id).not.toContain("{{");
    }
    const modeName = i18n.t({ atlas: "workbench.modeAtlas", cull: "workbench.modeCull", browse: "workbench.modeBrowse" }[mode]);
    expect(tourStepText(STEPS[STEPS.length - 1], mode, i18n.t).title).toContain(modeName);
  });
});
