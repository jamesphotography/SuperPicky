import { describe, expect, it, vi } from "vitest";
import { createConfigReader, createConfigSaver, createSerial, type ConfigReply } from "./engineConfigSaver";

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("createSerial", () => {
  it("runs jobs one at a time, and goes on after a failure", async () => {
    const serial = createSerial();
    const log: string[] = [];
    const first = deferred<void>();
    const a = serial(async () => {
      log.push("a+");
      await first.promise;
      log.push("a-");
      throw new Error("boom");
    });
    const b = serial(async () => void log.push("b"));
    await tick();
    expect(log).toEqual(["a+"]);
    first.resolve();
    await expect(a).rejects.toThrow("boom");
    await b;
    expect(log).toEqual(["a+", "a-", "b"]);
  });
});

describe("createConfigSaver", () => {
  function setup(set: (pairs: [string, string][]) => Promise<ConfigReply>) {
    const applied: Record<string, unknown>[] = [];
    const errors: unknown[] = [];
    const saver = createConfigSaver({
      serial: createSerial(),
      set,
      onApplied: (v) => applied.push(v),
      onError: (e) => errors.push(e),
    });
    return { saver, applied, errors };
  }

  it("sends an edited value once, and nothing when nothing changed", async () => {
    const set = vi.fn(async () => ({}));
    const { saver } = setup(set);
    saver.commit();
    saver.edit("rating_sharpness", "380");
    saver.edit("rating_sharpness", "390");
    saver.commit();
    saver.commit();
    await saver.flush();
    expect(set.mock.calls).toEqual([[[["rating_sharpness", "390"]]]]);
  });

  it("flush sends values that were never committed and waits for all of them", async () => {
    const gate = deferred<ConfigReply>();
    const set = vi.fn(() => gate.promise);
    const { saver } = setup(set);
    saver.edit("k", "1");
    let flushed = false;
    const p = saver.flush().then(() => (flushed = true));
    await tick();
    expect(set).toHaveBeenCalledTimes(1);
    expect(flushed).toBe(false);
    gate.resolve({});
    await p;
    expect(flushed).toBe(true);
  });

  it("flush rejects when a save failed, and keeps the value for the next try", async () => {
    let fail = true;
    const set = vi.fn(async () => {
      if (fail) throw new Error("disk full");
      return {};
    });
    const { saver, errors } = setup(set);
    saver.save([["k", "1"]]);
    await expect(saver.flush()).rejects.toThrow("disk full");
    expect(errors.length).toBeGreaterThan(0);
    fail = false;
    await saver.flush();
    expect(set).toHaveBeenLastCalledWith([["k", "1"]]);
  });

  it("a reply never overwrites what the user changed meanwhile", async () => {
    const gate = deferred<ConfigReply>();
    const set = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue({});
    const { saver, applied } = setup(set);
    saver.save([["skill_level", "master"]]);
    await tick();
    saver.edit("rating_sharpness", "300");
    expect(saver.isDirty("rating_sharpness")).toBe(true);
    gate.resolve({ changed: { skill_level: "master" }, linked: { rating_sharpness: 520, rating_aesthetics: 5.5 } });
    await tick();
    expect(applied).toEqual([{ skill_level: "master", rating_aesthetics: 5.5 }]);
    await saver.flush();
    expect(saver.isDirty("rating_sharpness")).toBe(false);
  });
});

describe("createConfigReader", () => {
  it("a slow earlier read never puts an old value back", async () => {
    let stored = false;
    const slow = deferred<void>();
    let calls = 0;
    const serial = createSerial();
    let shown = false;
    const read = createConfigReader({
      serial,
      get: async () => {
        const seen = stored;
        if (++calls === 1) await slow.promise;
        return { birdid_auto_identify: seen };
      },
      isDirty: () => false,
      onValues: (v) => void (shown = v.birdid_auto_identify as boolean),
    });
    const first = read();
    await tick();
    // The settings page turns it on and asks for another read while the first one hangs.
    const saved = serial(async () => void (stored = true));
    const second = read();
    slow.resolve();
    await Promise.all([first, saved, second]);
    expect(shown).toBe(true);
  });

  it("Start gets a value the settings page is still saving", async () => {
    let stored = false;
    const saving = deferred<void>();
    const serial = createSerial();
    void serial(async () => {
      await saving.promise;
      stored = true;
    });
    let used = false;
    const read = createConfigReader({
      serial,
      get: async () => ({ birdid_auto_identify: stored }),
      isDirty: () => false,
      onValues: (v) => void (used = v.birdid_auto_identify as boolean),
    });
    const start = read();
    await tick();
    expect(used).toBe(false);
    saving.resolve();
    await start;
    expect(used).toBe(true);
  });

  it("leaves out what the user is editing here", async () => {
    const got: Record<string, unknown>[] = [];
    await createConfigReader({
      serial: createSerial(),
      get: async () => ({ a: 1, b: 2 }),
      isDirty: (key) => key === "a",
      onValues: (v) => void got.push(v),
    })();
    expect(got).toEqual([{ b: 2 }]);
  });
});
