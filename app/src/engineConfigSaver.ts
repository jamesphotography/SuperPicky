/**
 * 引擎设置的存盘。每次 `config set` 都是一个独立进程「读文件 → 改 → 写回」，两个同时跑会
 * 互相盖掉，所以全应用共用一条串行链（`engineConfigJobs`）；点「开始」前用 `flush()` 等
 * 全部存完，存不上就不启动，避免用旧设置选片。
 *
 * Saving engine settings. Each `config set` is its own process that reads, edits and rewrites
 * the file, so two at once overwrite each other: every save in the app goes through one serial
 * chain (`engineConfigJobs`). Start waits on `flush()`, and does not run when a save failed,
 * so a cull never uses settings the user has already changed.
 */

export type Serial = <T>(job: () => Promise<T>) => Promise<T>;

/** Runs jobs one at a time, in order; a failed job does not stop the later ones. */
export function createSerial(): Serial {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job, job);
    tail = run.catch(() => undefined);
    return run;
  };
}

/** The one chain for every engine settings write. */
export const engineConfigJobs = createSerial();

const CHANGED_EVENT = "superpicky-config-changed";

/** Tells other views that the settings page changed the engine's settings. */
export function notifyEngineConfigChanged(): void {
  window.dispatchEvent(new Event(CHANGED_EVENT));
}

/** Calls `fn` after the settings page saved something; returns the unsubscribe function. */
export function onEngineConfigChanged(fn: () => void): () => void {
  window.addEventListener(CHANGED_EVENT, fn);
  return () => window.removeEventListener(CHANGED_EVENT, fn);
}

/** What the engine answers: the values it stored, corrected or changed along. */
export interface ConfigReply {
  changed?: Record<string, unknown>;
  clamped?: Record<string, unknown>;
  linked?: Record<string, unknown>;
}

interface ConfigSaverDeps {
  serial: Serial;
  set: (pairs: [string, string][]) => Promise<ConfigReply>;
  /** Values from a reply, without the ones the user has changed since it was sent. */
  onApplied: (values: Record<string, unknown>) => void;
  onError: (error: unknown) => void;
}

interface ConfigReaderDeps {
  serial: Serial;
  get: () => Promise<Record<string, unknown>>;
  isDirty: (key: string) => boolean;
  onValues: (values: Record<string, unknown>) => void;
}

/**
 * 读引擎设置，和保存排同一条队：前面的保存先存完才读，先发的读取也不会后到、把旧值盖回来。
 *
 * Reads the engine's settings on the same chain as the saves: a read sees every save asked for
 * before it, and an earlier, slower read can never arrive last and put an old value back.
 */
export function createConfigReader({ serial, get, isDirty, onValues }: ConfigReaderDeps): () => Promise<void> {
  return () =>
    serial(async () => {
      const values = await get();
      onValues(Object.fromEntries(Object.entries(values).filter(([key]) => !isDirty(key))));
    });
}

export interface ConfigSaver {
  /** Notes a value still being edited (slider drag); sent by `commit` or `flush`. */
  edit: (key: string, value: string) => void;
  /** Sends the noted values; does nothing when there are none. */
  commit: () => void;
  /** Sends these values now. */
  save: (pairs: [string, string][]) => void;
  /** Sends what is left and waits for every save; rejects when a value could not be saved. */
  flush: () => Promise<void>;
  /** True while the user's value for `key` is not stored yet. */
  isDirty: (key: string) => boolean;
}

export function createConfigSaver({ serial, set, onApplied, onError }: ConfigSaverDeps): ConfigSaver {
  const drafts = new Map<string, string>();
  const inFlight = new Map<string, number>();
  /** When each key was last edited; tells a stale reply from a current one. */
  const editedAt = new Map<string, number>();
  let clock = 0;
  let lastError: { error: unknown } | null = null;

  const edit = (key: string, value: string) => {
    drafts.set(key, value);
    editedAt.set(key, ++clock);
  };

  const commit = () => {
    if (drafts.size === 0) return;
    const pairs = [...drafts];
    drafts.clear();
    const sentAt = clock;
    const unchangedSince = (key: string) => (editedAt.get(key) ?? 0) <= sentAt;
    for (const [key] of pairs) inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
    const settled = () => {
      for (const [key] of pairs) {
        const n = (inFlight.get(key) ?? 1) - 1;
        if (n > 0) inFlight.set(key, n);
        else inFlight.delete(key);
      }
    };
    void serial(() => set(pairs)).then(
      (reply) => {
        settled();
        const values = { ...reply.changed, ...reply.clamped, ...reply.linked };
        const fresh = Object.fromEntries(Object.entries(values).filter(([key]) => unchangedSince(key)));
        if (Object.keys(fresh).length > 0) onApplied(fresh);
      },
      (error: unknown) => {
        settled();
        // Keep the value so the next flush tries again, unless a newer one exists.
        for (const [key, value] of pairs) if (unchangedSince(key)) drafts.set(key, value);
        lastError = { error };
        onError(error);
      },
    );
  };

  return {
    edit,
    commit,
    save: (pairs) => {
      for (const [key, value] of pairs) edit(key, value);
      commit();
    },
    flush: async () => {
      // Let saves already under way finish first: one that fails is retried just below.
      await serial(async () => undefined);
      lastError = null;
      commit();
      await serial(async () => undefined);
      const failed = lastError as { error: unknown } | null;
      if (failed) throw failed.error;
    },
    isDirty: (key) => drafts.has(key) || inFlight.has(key),
  };
}
