import { beforeEach, describe, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => ({
  invoke: vi.fn(),
  handlers: new Set<(e: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (_name: string, cb: (e: { payload: unknown }) => void) => {
    tauri.handlers.add(cb);
    return () => tauri.handlers.delete(cb);
  }),
}));

import { blockStrayFileDrops, createFolderDrop, isFileDrag } from "./folderDrop";

const emit = (payload: unknown) => tauri.handlers.forEach((cb) => cb({ payload }));
const files = [{ name: "a" }] as unknown as FileList;

beforeEach(() => {
  tauri.invoke.mockReset();
  tauri.handlers.clear();
});

describe("isFileDrag", () => {
  it("takes Finder / Explorer drags", () => {
    expect(isFileDrag(["Files"])).toBe(true);
    expect(isFileDrag(["text/uri-list", "Files"])).toBe(true);
  });

  it("leaves the app's own photo and folder drags and plain text alone", () => {
    expect(isFileDrag(["application/x-birdsville-indices"])).toBe(false);
    expect(isFileDrag(["application/x-birdsville-folder", "Files"])).toBe(false);
    expect(isFileDrag(["text/plain"])).toBe(false);
  });
});

describe("dropped folders", () => {
  it("macOS: asks the shell", async () => {
    tauri.invoke.mockResolvedValue(["/照片/白鹭"]);
    const drop = createFolderDrop(undefined);
    await expect(drop.read(files)).resolves.toEqual(["/照片/白鹭"]);
    expect(tauri.invoke).toHaveBeenCalledWith("dropped_folders");
  });

  it("Windows: posts the files at once and waits for the answer to this drop", async () => {
    const post = vi.fn();
    const drop = createFolderDrop({ postMessageWithAdditionalObjects: post });
    const first = drop.read(files);
    const second = drop.read(files);
    // The drop's files are only readable during the event: posted before any await.
    expect(post).toHaveBeenCalledTimes(2);
    // Strings only: wry's own handler fails on any other message, and WebView2 then
    // never calls ours (the drop times out).
    for (const [message] of post.mock.calls) expect(message).toMatch(/^folderDrop:\d+$/);
    const [a, b] = post.mock.calls.map(([m]) => Number((m as string).split(":")[1]));
    expect(a).not.toBe(b);
    expect(post.mock.calls[0][1]).toBe(files);
    emit({ id: b, folders: ["D:\\b"] });
    emit({ id: a, folders: ["D:\\a"] });
    await expect(first).resolves.toEqual(["D:\\a"]);
    await expect(second).resolves.toEqual(["D:\\b"]);
    expect(tauri.invoke).not.toHaveBeenCalled();
  });

  it("asks for dropped photos too when the area takes files", async () => {
    tauri.invoke.mockResolvedValue([]);
    await createFolderDrop(undefined, true).read(files);
    expect(tauri.invoke).toHaveBeenCalledWith("dropped_folders", { includeFiles: true });
    const post = vi.fn();
    void createFolderDrop({ postMessageWithAdditionalObjects: post }, true).read(files).catch(() => {});
    expect(post.mock.calls[0][0]).toMatch(/^pathDrop:\d+$/);
    emit({ id: Number((post.mock.calls[0][0] as string).split(":")[1]), folders: [] });
  });

  it("Windows: gives up when no answer comes", async () => {
    vi.useFakeTimers();
    try {
      const drop = createFolderDrop({ postMessageWithAdditionalObjects: vi.fn() });
      const got = expect(drop.read(files)).rejects.toThrow();
      await vi.advanceTimersByTimeAsync(5000);
      await got;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("files dropped beside a drop area", () => {
  const fire = (target: EventTarget, type: string, types: string[], handled = false) => {
    const e = new Event(type, { cancelable: true });
    const dataTransfer = { types, dropEffect: "copy" };
    Object.assign(e, { dataTransfer });
    if (handled) e.preventDefault();
    target.dispatchEvent(e);
    return { prevented: e.defaultPrevented, effect: dataTransfer.dropEffect };
  };

  it("are refused, so the window never opens the file in place of the app", () => {
    const target = new EventTarget();
    blockStrayFileDrops(target);
    expect(fire(target, "dragover", ["Files"])).toEqual({ prevented: true, effect: "none" });
    expect(fire(target, "drop", ["Files"]).prevented).toBe(true);
  });

  it("leaves handled drops and the app's own drags alone", () => {
    const target = new EventTarget();
    blockStrayFileDrops(target);
    expect(fire(target, "dragover", ["Files"], true).effect).toBe("copy");
    expect(fire(target, "dragover", ["application/x-birdsville-indices"])).toEqual({ prevented: false, effect: "copy" });
  });
});
