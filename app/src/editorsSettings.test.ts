import { describe, expect, it } from "vitest";
import { normalizeDashes } from "./EditorsSettings";

describe("normalizeDashes", () => {
  it("turns macOS smart dashes back into a double hyphen", () => {
    expect(normalizeDashes("/repo/main.py \u2014cli")).toBe("/repo/main.py --cli");
    expect(normalizeDashes("\u2013cli")).toBe("--cli");
  });

  it("leaves plain hyphens alone", () => {
    expect(normalizeDashes("--cli -v")).toBe("--cli -v");
  });
});
