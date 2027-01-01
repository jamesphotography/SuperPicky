import i18n from "i18next";
import { IS_MAC } from "./platform";

/** 后台返回的英文错误 → 翻译键。Backend errors and the text that explains them. */
const RULES: readonly (readonly [RegExp, string])[] = [
  [/^failed to (run|launch) exiftool\b|^exiftool_not_found$/, "error.exiftoolUnavailable"],
  [/^camera (device )?(is not connected|disconnected)$|^camera session closed$|^file handle not found on camera$/, "error.cameraGone"],
  [/^timed out waiting for camera device$/, "error.cameraTimeout"],
  [/^Bird identification timed out$/, "error.birdIdTimeout"],
  [/^The culling engine is already running$/, "error.cullRunning"],
  [/^The bird ID engine could not be started$|^failed to (spawn|capture|write to) resident engine\b|^resident engine (exited|timed out|stdin closed)/, "error.engineStart"],
  [/^another folder move is already in progress$/, "error.moveRunning"],
  [/^(stale|folder changed|bad index)$/, "error.folderChanged"],
  [/^outside_folder$/, "error.outsideFolder"],
  [/^unexpected_layout$/, "error.unexpectedLayout"],
  [/^(reviewGone|File not found|file_missing|source_missing|folder does not exist\b.*)$/, "error.fileMissing"],
  [/^Clipboard image is empty$|^Dropped file is empty$/, "error.imageEmpty"],
  [/^Dropped file exceeds\b|^Clipboard image dimensions overflow$/, "error.imageTooLarge"],
  [/^(backup )?destination already exists\b|^target already exists\b|^target_exists$|^duplicate target\b/, "error.nameExists"],
  [/^busy$/, "error.busy"],
  [/^disk full$/, "error.diskFull"],
];

/** 系统错误号因平台而异（同一个 5，Windows 是拒绝访问，Mac 是读写错误）。System error numbers differ by platform. */
const OS_ERRORS: Record<"mac" | "windows", Record<number, string>> = {
  mac: { 1: "error.noPermission", 13: "error.noPermission", 28: "error.diskFull" },
  windows: { 5: "error.noPermission", 32: "error.fileInUse", 39: "error.diskFull", 112: "error.diskFull" },
};

export const ERROR_KEYS: readonly string[] = [
  ...new Set([...RULES.map(([, k]) => k), ...Object.values(OS_ERRORS).flatMap((m) => Object.values(m))]),
];

/** 后台错误对应的翻译键，不认识的返回 null。The translation key for a backend error, or null. */
export function errorKey(raw: string, isMac: boolean): string | null {
  const rule = RULES.find(([re]) => re.test(raw));
  if (rule) return rule[1];
  const os = /\(os error (\d+)\)/.exec(raw);
  return (os && OS_ERRORS[isMac ? "mac" : "windows"][Number(os[1])]) || null;
}

/**
 * 给用户看的错误文字：认识的换成当前语言，不认识的原样显示。系统错误附上原文，里面有出错的文件。
 *
 * The text to show for an error: translated when known, unchanged otherwise. System errors keep
 * the original too, since it names the file.
 */
export function errorText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const key = errorKey(raw, IS_MAC);
  if (!key) return raw;
  const text = i18n.t(key);
  return raw.includes("(os error ") || /exists:/.test(raw) ? `${text} (${raw})` : text;
}

/**
 * 批量改名或撤销失败时的说明，包括整个文件夹不能改名的两种情况。
 * Why a batch rename or its undo failed, including the two cases where a folder must not be renamed.
 */
export function renameErrorText(e: unknown): string {
  if (e === "cullUnfinished" || e === "managedBySuperpicky") return i18n.t(`batchRename.${e}`);
  return errorText(e);
}
