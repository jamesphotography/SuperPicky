import { beforeEach, describe, expect, it } from "vitest";
import {
  _resetCustomTagsForTest,
  getCustomTags,
  recordCustomTag,
  removeCustomTag,
} from "./customTags";

describe("customTags store", () => {
  beforeEach(() => {
    _resetCustomTagsForTest();
  });

  it("records, deduplicates case-insensitively, and ranks by frequency", () => {
    recordCustomTag("Red Fox");
    recordCustomTag("White-tailed Deer");
    recordCustomTag("red fox");

    const tags = getCustomTags();
    expect(tags.map((t) => t.label)).toEqual(["red fox", "White-tailed Deer"]);
    expect(tags[0].count).toBe(2);
    expect(tags[1].count).toBe(1);
  });

  it("ignores blank input and removes tags cleanly", () => {
    recordCustomTag("   ");
    expect(getCustomTags()).toEqual([]);

    recordCustomTag("赤狐");
    recordCustomTag("松鼠");
    removeCustomTag("赤狐");
    expect(getCustomTags().map((t) => t.label)).toEqual(["松鼠"]);
  });
});
