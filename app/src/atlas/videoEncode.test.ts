import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: string[] = [];
let supported = true;
vi.mock("mediabunny", () => ({
  BufferTarget: class {
    buffer = new ArrayBuffer(8);
  },
  CanvasSource: class {
    add = (at: number) => void calls.push(`add ${at.toFixed(4)}`);
  },
  Mp4OutputFormat: class {},
  Output: class {
    addVideoTrack() {}
    start = async () => void calls.push("start");
    finalize = async () => void calls.push("finalize");
    cancel = async () => void calls.push("cancel");
  },
  canEncodeVideo: async () => supported,
}));
vi.stubGlobal("document", { createElement: () => ({}) });

const { encodeVideo, NO_ENCODER } = await import("./videoEncode");

describe("encodeVideo", () => {
  const drawn: number[] = [];
  const make = () => ({ seconds: 0.11, draw: (t: number) => void drawn.push(t) });
  beforeEach(() => {
    calls.length = drawn.length = 0;
    supported = true;
  });

  it("draws every frame at its own time and hands over the file", async () => {
    const seen: string[] = [];
    const file = await encodeVideo([1920, 1080], make, new AbortController().signal, (done, total) => seen.push(`${done}/${total}`));
    expect(file?.byteLength).toBe(8);
    expect(drawn).toEqual([0, 1 / 30, 2 / 30, 3 / 30]);
    expect(seen).toEqual(["1/4", "2/4", "3/4", "4/4"]);
    expect(calls[calls.length - 1]).toBe("finalize");
  });
  it("gives nothing when stopped half-way", async () => {
    const stop = new AbortController();
    const file = await encodeVideo([1920, 1080], make, stop.signal, (done) => done === 2 && stop.abort());
    expect(file).toBeNull();
    expect(drawn).toHaveLength(2);
    expect(calls).toContain("cancel");
    expect(calls).not.toContain("finalize");
  });
  it("still counts as stopped when the file was just being closed", async () => {
    const stop = new AbortController();
    const file = await encodeVideo([1920, 1080], make, stop.signal, (done, total) => done === total && stop.abort());
    expect(file).toBeNull();
  });
  it("throws away the file when a frame fails", async () => {
    const broken = () => ({ seconds: 1, draw: () => { throw new Error("no frame"); } });
    await expect(encodeVideo([1920, 1080], broken, new AbortController().signal, () => {})).rejects.toThrow("no frame");
    expect(calls).toEqual(["start", "cancel"]);
  });
  it("says so when the system has no encoder", async () => {
    supported = false;
    await expect(encodeVideo([1920, 1080], make, new AbortController().signal, () => {})).rejects.toThrow(NO_ENCODER);
    expect(calls).toEqual([]);
  });
});
