/**
 * 右键菜单的改鸟种：5.0 起只剩信息栏一个小图标，用户找不到，这里防止入口再丢。
 * Species items of the photo menu: 5.0 had left only a small icon in the info panel.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SpeciesMenuItems } from "./PhotoMenu";
import sendMenu from "../SendMenu.tsx?raw";
import app from "../App.tsx?raw";

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string, o?: object) => key + JSON.stringify(o ?? "") }),
}));

const render = (count: number, current: string) =>
  renderToStaticMarkup(
    createElement(SpeciesMenuItems, { species: { count, current, onEdit: () => {} }, onClose: () => {} }),
  ).replace(/&quot;/g, '"');

describe("species items in the photo menu", () => {
  it("names how many photos change", () => {
    expect(render(1, "")).toContain("spSpecies.edit\"");
    expect(render(3, "")).toContain('spSpecies.editSelected{"count":3}');
  });

  it("offers the whole species only when there is one", () => {
    expect(render(1, "家燕")).toContain('spSpecies.editWhole{"name":"家燕"}');
    expect(render(1, "")).not.toContain("editWhole");
  });

  it("stays visible but disabled when the photo has no culling record", () => {
    const html = render(0, "");
    expect(html).toContain("disabled");
    expect(html).toContain("spSpecies.noRecord");
    expect(html).not.toContain("spSpecies.edit");
  });

  it("shows nothing for videos and collections, and is wired into the menu", () => {
    expect(renderToStaticMarkup(createElement(SpeciesMenuItems, { onClose: () => {} }))).toBe("");
    expect(sendMenu).toContain("<SpeciesMenuItems");
    expect(app).toContain("speciesMenu={culling.speciesMenu}");
  });
});
