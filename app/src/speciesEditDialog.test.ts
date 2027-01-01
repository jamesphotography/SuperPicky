/**
 * 改鸟种弹窗：没有当前鸟种时，不显示点不动的整种合并框，改为说明怎么多选批量改。
 * Species dialog: without a current species, explain multi-select instead of showing a dead checkbox.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SpeciesEditDialog } from "./SpeciesEditDialog";

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("./customTags", () => ({
  useCustomTags: () => [],
  recordCustomTag: () => {},
  removeCustomTag: () => {},
}));

const render = (count: number, cn: string, initialWhole = false) =>
  renderToStaticMarkup(
    createElement(SpeciesEditDialog, {
      count,
      initialWhole,
      current: { cn, en: "" },
      onSearch: async () => [],
      onSessionSpecies: async () => [],
      onApply: async () => {},
      onPlanWhole: async () => ({ photos: 0, bursts: 0, folders: [] }),
      onClose: () => {},
    }),
  );

describe("改鸟种弹窗的整种合并项 / whole-species option", () => {
  it("有鸟种时给复选框 / offers the checkbox when there is a species", () => {
    const html = render(1, "暗绿柳莺");
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain("spSpecies.multiSelectHint");
  });

  it("从右键「把整个…改为」打开时已勾上 / is ticked when opened for the whole species", () => {
    expect(render(1, "暗绿柳莺")).not.toContain("checked");
    expect(render(1, "暗绿柳莺", true)).toContain("checked");
    // 标题不能还写着选中的张数 / The title must not name the selected count.
    expect(render(3, "暗绿柳莺", true)).not.toContain("spSpecies.title");
  });

  it("没鸟种且只选一张时给多选提示 / hints at multi-select for one unidentified photo", () => {
    const html = render(1, "");
    expect(html).not.toContain('type="checkbox"');
    expect(html).toContain("spSpecies.multiSelectHint");
  });

  it("已经多选时什么都不加 / says nothing once several are selected", () => {
    const html = render(3, "");
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain("spSpecies.multiSelectHint");
  });
});
