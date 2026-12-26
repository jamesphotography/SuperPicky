import { describe, expect, it } from "vitest";
import { metadataNoteKey, metadataOutputState } from "./metadataOutput";

describe("whether stars reach the photos", () => {
  it.each([
    [{ metadata_write_mode: "embedded", metadata_write_rating: true }, "written"],
    [{ metadata_write_mode: "sidecar", metadata_write_rating: false }, "noRating"],
    [{ metadata_write_mode: "none", metadata_write_rating: true }, "none"],
    // An engine without these settings writes the stars.
    [{}, "written"],
  ] as const)("%j → %s", (values, state) => {
    expect(metadataOutputState(values)).toBe(state);
  });

  it("warns in every language only when stars are not written", async () => {
    const texts = await Promise.all(
      ["zh-CN", "zh-TW", "en"].map((l) => import(`./i18n/locales/culling/${l}.json`)),
    );
    for (const text of texts) {
      expect(metadataNoteKey("written")).toBeNull();
      for (const state of ["noRating", "none"] as const) {
        const [group, key] = metadataNoteKey(state)!.split(".");
        expect(text.default[group][key]).toBeTruthy();
      }
    }
  });
});
