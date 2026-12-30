import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BlockedReason } from "./BlockedReason";

const sources = import.meta.glob("./SuperPickyWorkbench.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("BlockedReason", () => {
  it("shows the engine's reason without its blank lines", () => {
    const html = renderToStaticMarkup(createElement(BlockedReason, { message: "不能扫描这个目录：\nC:\\\n\n原因：磁盘根目录" }));
    expect(html).toContain("不能扫描这个目录：\nC:\\\n原因：磁盘根目录");
  });

  // 工作台以前只画一个黄色三角，不说原因 / the workbench used to show a bare warning triangle
  it("is shown for a blocked folder in the workbench", () => {
    expect(sources["./SuperPickyWorkbench.tsx"]).toMatch(/<BlockedReason message=\{e\.plan\.blocked\.message\}/);
  });
});
