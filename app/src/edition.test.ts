import { describe, expect, it } from "vitest";
import { APP_NAME, EDITION, HAS_CULLING } from "./edition";

describe("edition", () => {
  it("defaults to SuperPicky with culling", () => {
    expect(EDITION).toBe("superpicky");
    expect(HAS_CULLING).toBe(true);
    expect(APP_NAME).toBe("SuperPicky");
  });
});
