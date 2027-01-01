import { describe, expect, it, vi } from "vitest";
import type { EventCallback, UnlistenFn } from "@tauri-apps/api/event";
import { listenSafe } from "./tauriListen";

describe("listenSafe", () => {
  it("calls unlisten immediately if disposed before listen() resolves", async () => {
    let resolveListen!: (fn: UnlistenFn) => void;
    const unlisten = vi.fn();
    const fakeListen = vi.fn(
      <T,>(_event: string, _handler: EventCallback<T>) =>
        new Promise<UnlistenFn>((resolve) => {
          resolveListen = resolve;
        }),
    );

    const dispose = listenSafe<string>("test-event", () => {}, fakeListen as never);
    // Component unmounts before listen() resolves
    dispose();
    expect(unlisten).not.toHaveBeenCalled();

    // Now listen() resolves — must immediately clean up
    resolveListen(unlisten);
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("calls unlisten once when disposed after listen() resolves", async () => {
    const unlisten = vi.fn();
    const fakeListen = vi.fn(async () => unlisten);

    const dispose = listenSafe<string>("test-event", () => {}, fakeListen as never);
    await Promise.resolve();
    expect(unlisten).not.toHaveBeenCalled();

    dispose();
    dispose();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
