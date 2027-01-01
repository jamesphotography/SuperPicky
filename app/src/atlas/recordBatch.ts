/** 批量收录核对清单的规则 / Rules of the batch record list. */
import { needsSpeciesCheck, type BatchRecordItem, type RecordCandidate, type SpeciesInfo } from "./atlasApi";

export interface BatchRow extends RecordCandidate {
  checked: boolean;
  /** 识别把握低，先让用户看一眼 / Unsure identification, for the user to look at. */
  doubtful: boolean;
}

function checkedByDefault(r: Pick<BatchRow, "alreadyRecorded" | "doubtful">): boolean {
  return !r.alreadyRecorded && !r.doubtful;
}

export function batchRows(items: readonly RecordCandidate[]): BatchRow[] {
  return items.map((item) => {
    const doubtful = needsSpeciesCheck(true, "culled", item.confidence);
    return { ...item, doubtful, checked: checkedByDefault({ ...item, doubtful }) };
  });
}

export function resetChecks(rows: readonly BatchRow[]): BatchRow[] {
  return rows.map((r) => ({ ...r, checked: checkedByDefault(r) }));
}

/** 只勾还没点亮的鸟种，把握低的仍然不勾 / Ticks species not lit yet, still leaving out unsure ones. */
export function checkNewOnly(rows: readonly BatchRow[], lit: ReadonlySet<number>): BatchRow[] {
  return rows.map((r) => ({ ...r, checked: checkedByDefault(r) && !lit.has(r.species.classId) }));
}

/** 用户亲自改了鸟种，就算核对过 / A species the user chose needs no further check. */
export function withSpecies(row: BatchRow, species: SpeciesInfo): BatchRow {
  return { ...row, species, confidence: 1, doubtful: false, alreadyRecorded: false, checked: true };
}

export function speciesSummary(rows: readonly BatchRow[], lit: ReadonlySet<number>): { species: number; fresh: number } {
  const ids = new Set(rows.map((r) => r.species.classId));
  return { species: ids.size, fresh: [...ids].filter((id) => !lit.has(id)).length };
}

/** `region`：给没有地区的照片统一选的，空表示不填 / Chosen for photos without a place; empty for none. */
export function batchItems(rows: readonly BatchRow[], region: string): BatchRecordItem[] {
  return rows.map((r) => {
    const own = r.country !== null || r.region !== null;
    return {
      photoPath: r.photoPath,
      classId: r.species.classId,
      country: own ? r.country : region.split("-")[0] || null,
      region: own ? r.region : region.includes("-") ? region : null,
      isFlying: r.isFlying,
    };
  });
}
