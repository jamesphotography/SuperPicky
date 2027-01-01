import { describe, expect, it } from "vitest";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");
const styles = read("./styles.css");

type Rgb = [number, number, number];

/** 某个主题里 `--app-*` 的颜色 / A theme's `--app-*` colour. */
function token(theme: string, name: string): Rgb {
  const block = new RegExp(`\\[data-theme="${theme}"\\] \\{([\\s\\S]*?)\\n\\}`).exec(styles)?.[1] ?? "";
  const value = new RegExp(`--app-${name}:\\s*([^;]+);`).exec(block)?.[1] ?? "";
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  const parts = hex ? hex.match(/../g)!.map((h) => parseInt(h, 16)) : (value.match(/\d+/g) ?? []).map(Number);
  expect(parts, `${theme} --app-${name}`).toHaveLength(3);
  return parts as Rgb;
}

const mix = (top: Rgb, under: Rgb, alpha: number) => top.map((c, i) => c * alpha + under[i] * (1 - alpha)) as Rgb;

/** WCAG 对比度 / WCAG contrast ratio. */
function contrast(a: Rgb, b: Rgb): number {
  const lum = (c: Rgb) => {
    const [r, g, bl] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe.each(["dark", "grey"])("%s theme", (theme) => {
  const panel = token(theme, "bg-secondary");

  // #209：灰色主题里选中的图标曾是深蓝压在灰底上。
  // #209: icons that are on used to be a deep blue on grey.
  it("selected icons and text stand out, on the panel and on their own tint", () => {
    const text = token(theme, "select-text");
    const tint = token(theme, "select");
    for (const under of [panel, mix(tint, panel, 0.2), mix(tint, panel, 0.3)]) {
      expect(contrast(text, under)).toBeGreaterThanOrEqual(4.5);
    }
  });

  // #207：滑块的轨道曾和背景几乎同色 / #207: slider tracks used to vanish into the background.
  it("slider tracks are visible", () => {
    expect(contrast(token(theme, "slider-track"), panel)).toBeGreaterThanOrEqual(3);
  });
});

// #206：同层的弹窗后画的在上面，更新弹窗能从设置和帮助里打开，必须画在它们后面。
// #206: same z-index, so the last one drawn is on top. The update dialog opens from Settings.
it("the update dialog is drawn above the dialogs that open it", () => {
  const app = read("./App.tsx");
  const at = (tag: string) => {
    expect(app.split(`<${tag}`)).toHaveLength(2);
    return app.indexOf(`<${tag}`);
  };
  expect(at("UpdateCheckDialog")).toBeGreaterThan(at("SettingsWindow"));
  expect(at("UpdateCheckDialog")).toBeGreaterThan(at("HelpDialog"));
});
