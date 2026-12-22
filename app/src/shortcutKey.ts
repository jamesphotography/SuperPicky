/**
 * Normalizes a KeyboardEvent into a lowercase shortcut key that works reliably
 * under CJK / Chinese IMEs (where `e.key` becomes `"Process"`, `"Dead"`, or
 * full-width punctuation like `"【"` / `"「"`), while still honoring non-QWERTY
 * Latin keyboard layouts when `e.key` is a normal ASCII character.
 */
export function shortcutKey(e: Pick<KeyboardEvent, "key" | "code">): string {
  const k = e.key;
  if (k.length === 1 && k.charCodeAt(0) >= 0x20 && k.charCodeAt(0) <= 0x7e) {
    return k.toLowerCase();
  }
  if (k !== "Process" && k !== "Unidentified" && k !== "Dead" && k.length > 1) {
    return k.toLowerCase();
  }
  const code = e.code;
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  switch (code) {
    case "Space":
      return " ";
    case "BracketLeft":
      return "[";
    case "BracketRight":
      return "]";
    case "Equal":
    case "NumpadAdd":
      return "=";
    case "Minus":
    case "NumpadSubtract":
      return "-";
    case "Enter":
    case "NumpadEnter":
      return "enter";
    case "Escape":
      return "escape";
    case "Backspace":
      return "backspace";
    case "Delete":
      return "delete";
    case "Tab":
      return "tab";
    default:
      return k.toLowerCase();
  }
}

/** 移到废纸篓：Mac 是 ⌘⌫，其他系统是 Delete。Move to Trash: ⌘⌫ on macOS, Delete elsewhere. */
export function isTrashShortcut(
  e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  isMac: boolean,
): boolean {
  if (e.ctrlKey || e.altKey || e.shiftKey || e.metaKey !== isMac) return false;
  return shortcutKey(e) === (isMac ? "backspace" : "delete");
}
