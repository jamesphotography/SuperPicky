import { expect, test } from "vitest";
import { viewAfterOpen } from "./openView";

test("opening another folder from loupe or compare shows the grid", () => {
  expect(viewAfterOpen("loupe", { sameFolder: false, refresh: false })).toBe("grid");
  expect(viewAfterOpen("compare", { sameFolder: false, refresh: false })).toBe("grid");
  expect(viewAfterOpen("grid", { sameFolder: false, refresh: false })).toBe("grid");
});

test("reloading the same folder keeps the view; compare falls back to loupe", () => {
  expect(viewAfterOpen("loupe", { sameFolder: true, refresh: true })).toBe("loupe");
  expect(viewAfterOpen("loupe", { sameFolder: true, refresh: false })).toBe("loupe");
  expect(viewAfterOpen("compare", { sameFolder: true, refresh: true })).toBe("loupe");
  expect(viewAfterOpen("grid", { sameFolder: true, refresh: false })).toBe("grid");
});

test("a refresh into a different root (folder renamed) keeps the view", () => {
  expect(viewAfterOpen("loupe", { sameFolder: false, refresh: true })).toBe("loupe");
});

test("double-clicked photos show in the single view", () => {
  for (const view of ["grid", "loupe", "compare"] as const) {
    expect(viewAfterOpen(view, { sameFolder: false, refresh: false, photo: true })).toBe("loupe");
    expect(viewAfterOpen(view, { sameFolder: true, refresh: false, photo: true })).toBe("loupe");
  }
});
