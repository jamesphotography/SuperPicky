import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  convertFileSrc: (p: string, scheme: string) => `${scheme}://localhost/${p}`,
}));

import { bumpImageVersions, thumbUrl } from "./api";

describe("thumbUrl", () => {
  it("asks for the bird crop only with a token", () => {
    expect(thumbUrl(3, 7, 0)).toBe("thumb://localhost/3-7");
    expect(thumbUrl(3, 7, 0, null)).toBe("thumb://localhost/3-7");
    expect(thumbUrl(3, 7, 0, "00ff")).toBe("thumb://localhost/3-7-bird-00ff");
  });

  it("keeps retry and rotation versions on the crop", () => {
    bumpImageVersions(3, [8]);
    expect(thumbUrl(3, 8, 2, "00ff")).toBe("thumb://localhost/3-8-bird-00ff?r=2&v=1");
  });
});
