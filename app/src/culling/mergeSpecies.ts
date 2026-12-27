/**
 * 把整个鸟种改成另一个。引擎一次只改一个选鸟文件夹；待复核的一批跨几天，要每一天都改。
 * Changes a whole species. The engine handles one culled folder at a time, while a batch to review
 * spans several days, so each day gets its own call.
 */
import { superpickyMergeSpecies, type Opened, type SuperPickyFolder, type SuperPickyRecord } from "../api";
import { entryPath } from "../entryPath";
import { errorText } from "../errorText";
import type { SpeciesName, WritebackOutcome } from "../spWriteback";
import type { getSuperPickyConfig } from "../superpickyRunner";

/** `ref` 和它的鸟种在其他文件夹里的各一张 / `ref`, plus one photo of its species in each other folder. */
export function onePerFolder(records: readonly (SuperPickyRecord | null)[], ref: number): number[] {
  const from = records[ref];
  if (!from) return [ref];
  const done = new Set([from.batch]);
  const out = [ref];
  records.forEach((r, i) => {
    if (!r || done.has(r.batch) || r.speciesCn !== from.speciesCn || r.speciesEn !== from.speciesEn) return;
    done.add(r.batch);
    out.push(i);
  });
  return out;
}

export function joinOutcomes(all: readonly WritebackOutcome[]): WritebackOutcome {
  const one = (s: WritebackOutcome["status"]) => all.every((o) => o.status === s);
  return {
    status: one("ok") ? "ok" : one("unsupported") ? "unsupported" : one("failed") ? "failed" : "partial",
    items: all.flatMap((o) => o.items),
    moved: all.reduce((n, o) => n + o.moved, 0),
    failed: all.reduce((n, o) => n + o.failed, 0),
    unmanaged: all.flatMap((o) => o.unmanaged),
    detail: all.find((o) => o.detail)?.detail ?? null,
  };
}

export async function mergeWholeSpecies(
  cur: Opened,
  sp: SuperPickyFolder,
  ref: number,
  to: SpeciesName,
  cfg: ReturnType<typeof getSuperPickyConfig>,
): Promise<WritebackOutcome> {
  const rec = sp.records[ref];
  const from = { cn: rec?.speciesCn ?? "", en: rec?.speciesEn ?? "", latin: "" };
  const all: WritebackOutcome[] = [];
  for (const i of cur.review ? onePerFolder(sp.records, ref) : [ref]) {
    const path = entryPath(cur, i);
    if (!path) continue;
    try {
      all.push(await superpickyMergeSpecies(path, from, to, cfg));
    } catch (e) {
      // 前面几天已经改了，照样要报告和刷新 / Days before this one are changed: they still count.
      if (all.length === 0) throw e;
      all.push({ status: "failed", items: [], moved: 0, failed: 0, unmanaged: [], detail: errorText(e) });
    }
  }
  return joinOutcomes(all);
}
