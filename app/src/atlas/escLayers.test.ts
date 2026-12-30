import { describe, expect, it, vi } from "vitest";
import { createEscStack } from "./escLayers";

const key = (over: Partial<KeyboardEvent> = {}) => {
  const e = { key: "Escape", isComposing: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...over };
  return e as unknown as KeyboardEvent & { preventDefault: ReturnType<typeof vi.fn> };
};

describe("escape layers", () => {
  it("closes only the top layer and keeps the key from the page below", () => {
    const stack = createEscStack();
    const modal = vi.fn();
    const picker = vi.fn();
    stack.push(modal);
    const popPicker = stack.push(picker);
    const e = key();
    stack.handle(e);
    expect([picker.mock.calls.length, modal.mock.calls.length]).toEqual([1, 0]);
    expect(e.preventDefault).toHaveBeenCalled();
    popPicker();
    stack.handle(key());
    expect(modal).toHaveBeenCalledTimes(1);
  });

  it("leaves the key alone with no layer, other keys, or an IME composing", () => {
    const stack = createEscStack();
    const empty = key();
    stack.handle(empty);
    const close = vi.fn();
    stack.push(close);
    stack.handle(key({ key: "Enter" }));
    stack.handle(key({ isComposing: true }));
    expect(close).not.toHaveBeenCalled();
    expect(empty.preventDefault).not.toHaveBeenCalled();
  });
});

// 盖住整页的浮层都要接住 Esc，否则会落到 App 上把整个图鉴关掉。
// Every full-page overlay must take Esc, or it reaches App and closes the whole atlas.
describe("atlas overlays", () => {
  const sources = import.meta.glob("./*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

  it("all handle Escape", () => {
    const overlays = Object.entries(sources).filter(([, code]) => code.includes("fixed inset-0"));
    expect(overlays.length).toBeGreaterThan(4);
    expect(overlays.filter(([, code]) => !code.includes("useEscape(")).map(([file]) => file)).toEqual([]);
  });

  // 鸟种档案盖在列表上：Esc 等于「返回」，要先于大图登记，大图才在上面。
  // The species page covers the list: Esc means Back. It registers before the photo view, which goes on top.
  it("Esc on a species page goes back one level", () => {
    const code = sources["./SpeciesArchiveDetail.tsx"];
    const back = code.indexOf("useEscape(true, onBack)");
    expect(back).toBeGreaterThan(0);
    expect(back).toBeLessThan(code.indexOf("useEscape(lightboxUrl"));
  });
});
