import { describe, expect, it } from "vitest";
import { EDITION, HAS_CULLING, TOOLBAR } from "./edition";

describe("edition", () => {
  it("defaults to SuperPicky with culling", () => {
    expect(EDITION).toBe("superpicky");
    expect(HAS_CULLING).toBe(true);
  });

  it("keeps every SuperPicky toolbar button", () => {
    expect([...TOOLBAR].sort()).toEqual(
      ["home", "views", "overlays", "fullscreen", "slideshow", "secondScreen", "rotate", "filter", "export", "metadata", "send", "reload", "recent", "ingest", "settings"].sort(),
    );
  });
});
