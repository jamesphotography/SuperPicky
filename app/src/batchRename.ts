import type { ExtCase, RenameTokenItem, SuperPickyRecord } from "./api";
import { HAS_CULLING } from "./edition";

export type ConflictMode = "autoSuffix" | "skip";

export interface RenameOptions {
  template: string;
  seqStart: number;
  seqStep: number;
  seqPad: number;
  findText: string;
  replaceText: string;
  findCaseSensitive: boolean;
  replaceSpaces: boolean;
  extCase: ExtCase;
  conflictMode: ConflictMode;
}

export const DEFAULT_RENAME_OPTIONS: RenameOptions = {
  template: HAS_CULLING ? "{date}_{species}_{seq:0001}" : "{date}_{name}",
  seqStart: 1,
  seqStep: 1,
  seqPad: 4,
  findText: "",
  replaceText: "",
  findCaseSensitive: false,
  replaceSpaces: false,
  extCase: "keep",
  conflictMode: "autoSuffix",
};

export interface RenamePreset {
  id: string;
  labelKey?: string;
  name?: string;
  template: string;
}

const ALL_RENAME_PRESETS: RenamePreset[] = [
  { id: "birdArchive", labelKey: "batchRename.preset.birdArchive", template: "{date}_{species}_{seq:0001}" },
  { id: "dateOriginal", labelKey: "batchRename.preset.dateOriginal", template: "{date}_{name}" },
  { id: "datetimeCamera", labelKey: "batchRename.preset.datetimeCamera", template: "{date}_{time}_{camera}_{seq:001}" },
  { id: "speciesOriginal", labelKey: "batchRename.preset.speciesOriginal", template: "{species}_{name}" },
  { id: "seqOnly", labelKey: "batchRename.preset.seqOnly", template: "{seq:0001}" },
];

/** 看图版没有鸟种，去掉用到它的预设 / The viewer has no species, so presets using it are left out. */
export const BUILTIN_RENAME_PRESETS = ALL_RENAME_PRESETS.filter((p) => HAS_CULLING || !p.template.includes("{species"));

const ALL_RENAME_TOKENS = [
  "{date}",
  "{date-}",
  "{time}",
  "{species}",
  "{speciesEn}",
  "{seq:0001}",
  "{name}",
  "{camera}",
  "{lens}",
  "{focal}",
  "{iso}",
  "{aperture}",
  "{shutter}",
  "{rating}",
];

export const RENAME_TOKENS = ALL_RENAME_TOKENS.filter((t) => HAS_CULLING || !t.startsWith("{species"));

export interface RenameRowInput {
  token: RenameTokenItem;
  mtimeSec: number;
  sp: SuperPickyRecord | null;
  rating: number;
}

export type PreviewRowStatus = "ok" | "unchanged" | "suffixed" | "conflict" | "invalid";

export interface RenamePreviewRow {
  index: number;
  dir: string;
  oldFileName: string;
  newStem: string;
  newFileName: string;
  companions: string[];
  status: PreviewRowStatus;
}

function formatExt(ext: string, extCase: ExtCase): string {
  if (!ext) return "";
  if (extCase === "lower") return ext.toLowerCase();
  if (extCase === "upper") return ext.toUpperCase();
  return ext;
}

function parseDateParts(taken: string | null, mtimeSec: number): {
  year: string;
  month: string;
  day: string;
  time: string;
} {
  if (taken) {
    const m = taken.match(/^(\d{4})[-:](\d{2})[-:](\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2}))?/);
    if (m) {
      return {
        year: m[1],
        month: m[2],
        day: m[3],
        time: m[4] ? `${m[4]}${m[5]}${m[6]}` : "",
      };
    }
  }
  if (Number.isFinite(mtimeSec) && mtimeSec > 0) {
    const d = new Date(mtimeSec * 1000);
    const pad2 = (n: number) => String(n).padStart(2, "0");
    return {
      year: String(d.getFullYear()),
      month: pad2(d.getMonth() + 1),
      day: pad2(d.getDate()),
      time: `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`,
    };
  }
  return { year: "", month: "", day: "", time: "" };
}

/** Sanitizes a candidate filename stem by removing illegal chars and collapsing empty-token separator runs. */
export function sanitizeStem(raw: string, replaceSpaces: boolean): string {
  let s = raw
    // Replace slashes & colons with hyphen (keeps shutters like 1/3200 readable as 1-3200)
    .replace(/[/\\:]/g, "-")
    // Drop other illegal Windows/macOS filename characters
    .replace(/[*?"<>|\u0000-\u001f]/g, "");
  if (replaceSpaces) {
    s = s.replace(/\s+/g, "_");
  }
  // Collapse repeated separators created when optional tokens (like {species}) are empty
  s = s.replace(/_{2,}/g, "_").replace(/-{2,}/g, "-").replace(/\s{2,}/g, " ");
  // Clean up boundary separator combinations like "_-" or "-_"
  s = s.replace(/^[\s_-]+|[\s_-]+$/g, "");
  // Avoid reserved dot-only names
  if (s === "." || s === "..") return "";
  return s;
}

/** Evaluates `template` for a single photo at 0-based `pos`. */
export function renderTemplateStem(
  row: RenameRowInput,
  pos: number,
  opts: RenameOptions,
): string {
  const { token, mtimeSec, sp, rating } = row;
  const dp = parseDateParts(token.taken, mtimeSec);
  const dateCompact = dp.year ? `${dp.year}${dp.month}${dp.day}` : "";
  const dateDashed = dp.year ? `${dp.year}-${dp.month}-${dp.day}` : "";
  const seqNum = Math.max(0, Math.floor(opts.seqStart) + pos * Math.max(1, Math.floor(opts.seqStep)));

  const speciesCn = sp?.speciesCn?.trim() || token.xmpTitle?.trim() || sp?.speciesEn?.trim() || "";
  const speciesEn = sp?.speciesEn?.trim() || "";
  const shutter = token.exposure ? `${token.exposure.replace("/", "-")}s` : "";
  const aperture = token.fNumber != null ? `f${+token.fNumber.toFixed(1)}` : "";
  const focal = token.focalLength != null ? `${token.focalLength}mm` : "";
  const iso = token.iso != null ? `ISO${token.iso}` : "";
  const ratingStr = rating > 0 ? `${rating}star` : "";

  const values: Record<string, string> = {
    name: token.stem,
    date: dateCompact,
    "date-": dateDashed,
    year: dp.year,
    month: dp.month,
    day: dp.day,
    time: dp.time,
    camera: token.camera?.trim() ?? "",
    lens: token.lens?.trim() ?? "",
    focal,
    iso,
    aperture,
    shutter,
    species: speciesCn,
    speciesen: speciesEn,
    rating: ratingStr,
  };

  let out = opts.template.replace(/\{([a-zA-Z-]+)(?::(\d+))?\}/g, (match, rawKey: string, padSpec?: string) => {
    const k = rawKey.toLowerCase();
    if (k === "seq") {
      const width = padSpec ? padSpec.length : Math.max(1, Math.min(8, opts.seqPad));
      return String(seqNum).padStart(width, "0");
    }
    if (Object.prototype.hasOwnProperty.call(values, k)) {
      return values[k];
    }
    return match;
  });

  if (opts.findText) {
    if (opts.findCaseSensitive) {
      out = out.split(opts.findText).join(opts.replaceText);
    } else {
      const escaped = opts.findText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(escaped, "gi"), () => opts.replaceText);
    }
  }

  return sanitizeStem(out, opts.replaceSpaces);
}

/** Builds full preview rows with per-directory collision detection and optional auto-suffixing. */
export function buildRenamePreview(
  rows: RenameRowInput[],
  existingByDir: Record<string, string[]>,
  opts: RenameOptions,
): RenamePreviewRow[] {
  const usedByDir = new Map<string, Set<string>>();
  const getUsed = (dir: string): Set<string> => {
    let s = usedByDir.get(dir);
    if (!s) {
      s = new Set((existingByDir[dir] ?? []).map((n) => n.toLowerCase()));
      usedByDir.set(dir, s);
    }
    return s;
  };

  return rows.map((row, pos) => {
    const { token } = row;
    const ext = formatExt(token.ext, opts.extCase);
    const joinName = (stem: string) => (ext ? `${stem}.${ext}` : stem);
    const baseStem = renderTemplateStem(row, pos, opts);

    if (!baseStem) {
      return {
        index: token.index,
        dir: token.dir,
        oldFileName: token.fileName,
        newStem: "",
        newFileName: "",
        companions: token.companions,
        status: "invalid",
      };
    }

    const used = getUsed(token.dir);
    let candidateStem = baseStem;
    let candidateFile = joinName(candidateStem);
    let lower = candidateFile.toLowerCase();
    let status: PreviewRowStatus = "ok";

    if (used.has(lower)) {
      if (opts.conflictMode === "autoSuffix") {
        let n = 2;
        while (used.has(joinName(`${baseStem}_${n}`).toLowerCase())) {
          n++;
        }
        candidateStem = `${baseStem}_${n}`;
        candidateFile = joinName(candidateStem);
        lower = candidateFile.toLowerCase();
        status = "suffixed";
      } else {
        status = "conflict";
      }
    }

    if (status !== "conflict") {
      used.add(lower);
      if (candidateFile === token.fileName) {
        status = "unchanged";
      }
    }

    return {
      index: token.index,
      dir: token.dir,
      oldFileName: token.fileName,
      newStem: candidateStem,
      newFileName: candidateFile,
      companions: token.companions,
      status,
    };
  });
}
