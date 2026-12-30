import { describe, expect, it } from "vitest";
import detail from "./SpeciesArchiveDetail.tsx?raw";

// 移除作品会连备注、评级、标签一起删掉，垃圾桶按钮不能直接执行。
// Removing drops notes, rating and tags too, so the bin buttons must not act on their own.
describe("removing from the atlas", () => {
  it("goes through a confirmation", () => {
    expect(detail).not.toMatch(/onClick=\{\(\) => void remove(Artwork|Record)\(/);
    expect(detail).toContain("<ConfirmRemoveDialog");
  });
});
