/**
 * 把整个鸟种改成另一个。引擎一次只改一个选鸟文件夹；待复核的一批跨几天，要每一天都改。
 * Changes a whole species. The engine handles one culled folder at a time, while a batch to review
 * spans several days, so each day gets its own call.
 */
import { superpickyMergeSpecies, superpickyMergeSpeciesPlan, type MergePlan, type Opened, type SuperPickyFolder, type SuperPickyRecord } from "../api";
import { entryPath } from "../entryPath";
import { errorText } from "../errorText";
import { spansFolders } from "../review";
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

/** 整种改会改几张、到哪些文件夹；待复核的一批跨几天，各天合计。What changing the whole species would do, all days together. */
export async function planWholeSpecies(
  cur: Opened,
  sp: SuperPickyFolder,
  ref: number,
  to: SpeciesName,
  cfg: ReturnType<typeof getSuperPickyConfig>,
): Promise<MergePlan> {
  const rec = sp.records[ref];
  const from = { cn: rec?.speciesCn ?? "", en: rec?.speciesEn ?? "", latin: "" };
  const sum: MergePlan = { photos: 0, bursts: 0, folders: [] };
  for (const i of spansFolders(cur) ? onePerFolder(sp.records, ref) : [ref]) {
    const path = entryPath(cur, i);
    if (!path) continue;
    const p = await superpickyMergeSpeciesPlan(path, from, to, cfg);
    sum.photos += p.photos;
    sum.bursts += p.bursts;
    sum.folders = [...new Set([...sum.folders, ...p.folders])];
  }
  return sum;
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
  for (const i of spansFolders(cur) ? onePerFolder(sp.records, ref) : [ref]) {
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
