/**
 * 导出默认文件名拼装（无 React 依赖）：清理系统非法字符，生成报告与 eBird 清单的默认文件名。
 * Default export filename builders (no React): sanitize OS-forbidden characters and build report / eBird names.
 */

const FORBIDDEN_CHARS = new Set(["\\", "/", ":", "*", "?", '"', "<", ">", "|"]);

/** 判断字符是否为文件名非法字符或 ASCII 控制字符。True when a character is OS-forbidden or an ASCII control character. */
function isForbiddenChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return code < 0x20 || code === 0x7f || FORBIDDEN_CHARS.has(ch);
}

/**
 * 把文件夹名清理为安全的文件名前缀：非法字符与控制字符替换为 "_"，
 * 去掉首尾空白与末尾的点；若不包含任何有效字符则返回 "SuperPicky"。
 *
 * Sanitize a folder name into a safe filename stem: replace forbidden and
 * control characters with "_", trim whitespace and trailing dots; fall back
 * to "SuperPicky" when no usable character remains.
 *
 * @param name - 原始文件夹名 / Raw folder name.
 * @returns 安全的文件名前缀 / Safe filename stem.
 */
export function safeFileStem(name: string): string {
  let hasValid = false;
  let out = "";
  for (const ch of name) {
    if (isForbiddenChar(ch)) {
      out += "_";
    } else {
      if (ch !== "." && ch.trim() !== "") hasValid = true;
      out += ch;
    }
  }
  if (!hasValid) return "SuperPicky";
  const cleaned = out.trim().replace(/[\s.]+$/, "").trim();
  return cleaned.length > 0 ? cleaned : "SuperPicky";
}

/**
 * 生成 HTML 报告的默认文件名：中文界面用 `-SuperPicky报告.html`，英文界面用 `-SuperPicky-report.html`。
 *
 * Build the default HTML report filename: `-SuperPicky报告.html` for Chinese UI, `-SuperPicky-report.html` for English.
 *
 * @param folderName - 文件夹名 / Folder name.
 * @param zh - 当前是否为中文界面 / Whether the UI language is Chinese.
 * @returns 默认报告文件名 / Default report filename.
 */
export function reportFileName(folderName: string, zh: boolean): string {
  const stem = safeFileStem(folderName);
  return zh ? `${stem}-SuperPicky报告.html` : `${stem}-SuperPicky-report.html`;
}

/**
 * 生成 eBird CSV 清单的默认文件名（`<stem>-eBird.csv`）。
 *
 * Build the default eBird CSV filename (`<stem>-eBird.csv`).
 *
 * @param folderName - 文件夹名 / Folder name.
 * @returns 默认 eBird 文件名 / Default eBird filename.
 */
export function ebirdFileName(folderName: string): string {
  return `${safeFileStem(folderName)}-eBird.csv`;
}
