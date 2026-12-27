/** One photo of one listing. / 某次列表里的某一张。 */
export interface PhotoAt {
  generation: number;
  idx: number;
}

/** The caller stops waiting after this long; a damaged file never shows. / 最多让调用方等这么久。 */
const GIVE_UP_MS = 2000;

/**
 * 双击打开照片后，等它真的显示出来并报告用时。超过 2 秒先放行（接着去列文件夹），
 * 但照片之后显示了仍会补报，`scripts/smoke_viewer.py` 靠这一行判断；换成整个文件夹后跟着新编号走。
 * Waits for a double-clicked photo to show and reports the time. After 2 s the caller goes on
 * (the folder is listed next), yet a photo that shows later is still reported: the line is what
 * `scripts/smoke_viewer.py` waits for. Once the folder is listed, the photo's new place counts.
 */
export class PhotoWait {
  private waiting: { at: PhotoAt; done: () => void } | null = null;

  /** Resolves when the photo shows, or after 2 s without it. Replaces an earlier wait. The time counts from `start`. */
  report(generation: number, idx: number, how: string, line: (text: string) => void, start = performance.now()): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        line(`photo not shown after 2 s (${how})`);
        resolve();
      }, GIVE_UP_MS);
      const done = () => {
        clearTimeout(timer);
        line(`photo shown (${how}): ${(performance.now() - start).toFixed(0)} ms`);
        resolve();
      };
      this.waiting = { at: { generation, idx }, done };
    });
  }

  /** A photo is on screen. / 有照片显示出来了。 */
  shown(generation: number, idx: number): void {
    const w = this.waiting;
    if (!w || w.at.generation !== generation || w.at.idx !== idx) return;
    this.waiting = null;
    w.done();
  }

  /** The same photo is now at `to`, in the listing of its folder. / 同一张照片换到了新列表。 */
  follow(from: PhotoAt, to: PhotoAt): void {
    const at = this.waiting?.at;
    if (this.waiting && at?.generation === from.generation && at.idx === from.idx) this.waiting.at = to;
  }
}
