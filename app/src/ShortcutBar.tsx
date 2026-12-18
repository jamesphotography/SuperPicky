import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { Kbd } from "./ui";

/**
 * Bottom bar listing the shortcuts that work on the current page right now
 * (nothing for marks without photos, no compare with fewer than two), most
 * used first, so they can be learned and looked up without a manual. Items
 * that do not fit are cut off at the right. Can be turned off in settings.
 */

export type View = "stats" | "statsNew" | "empty" | "grid" | "loupe" | "compare";

const MOD = navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl+";

/** What an item needs to be usable right now. */
type Needs = "items" | "compare" | "recent";

/** [keys, i18n label under `keys.`, needs]; a key starting with "@" is a mouse action label. */
type Item = [string[], string, Needs?];

const MARKS: Item[] = [
  [["0–5"], "rate", "items"],
  [["P"], "pick", "items"],
  [["X"], "reject", "items"],
  [["U"], "unflag", "items"],
  [["6–9"], "label", "items"],
];

const ITEMS: Record<View, Item[]> = {
  stats: [[["Esc"], "backToBrowser"]],
  statsNew: [
    [["←", "→", "↑", "↓"], "queueMove"],
    [["Enter"], "queueYes"],
    [["R"], "queueReassign"],
    [["X"], "queueReject"],
    [["Space"], "queueExpand"],
    [["Esc"], "queueBack"],
  ],
  empty: [
    [[`${MOD}O`], "openFolder"],
    [["Enter"], "continueLast", "recent"],
    [["Tab"], "panels"],
    [["⇧Tab"], "focusMode"],
    [["F7", "F8"], "leftRightPanel"],
  ],
  grid: [
    [["←", "→", "↑", "↓"], "move", "items"],
    [["Enter", "@doubleClick"], "loupe", "items"],
    [["@cmdClick", "@shiftClick"], "multiSelect", "items"],
    [[`${MOD}A`], "selectAll", "items"],
    [[`${MOD}F`], "metaFilter", "items"],
    [[`${MOD}D`], "deselect", "items"],
    [[`${MOD}E`, `${MOD}⌥E`], "sendTo", "items"],
    [[`${MOD}⇧E`], "quickExport", "items"],
    [[`${MOD}I`], "editMeta", "items"],
    [["F2"], "batchRename", "items"],
    [[`${MOD}[`, `${MOD}]`], "rotate", "items"],
    [["@rightClick"], "menu", "items"],
    [["C"], "compare", "compare"],
    [["F"], "fullscreen", "items"],
    ...MARKS,
    [["Tab"], "panels"],
    [["⇧Tab"], "focusMode"],
    [["F7", "F8"], "leftRightPanel"],
    [[`${MOD}O`], "openFolder"],
  ],
  loupe: [
    [["←", "→"], "flip", "items"],
    [["@click", "Z", "Space"], "zoom", "items"],
    [["F"], "fullscreen", "items"],
    [["I"], "infoOverlay", "items"],
    [["A"], "focusPoint", "items"],
    [["@pinch", "@wheel"], "zoomFree", "items"],
    [["@drag", "@twoFinger"], "pan", "items"],
    ...MARKS,
    [[`${MOD}E`, `${MOD}⌥E`], "sendTo", "items"],
    [[`${MOD}⇧E`], "quickExport", "items"],
    [[`${MOD}I`], "editMeta", "items"],
    [["F2"], "batchRename", "items"],
    [[`${MOD}[`, `${MOD}]`], "rotate", "items"],
    [["@rightClick"], "menu", "items"],
    [["G", "Esc"], "grid"],
    [["C"], "compare", "compare"],
    [["F6"], "filmstrip"],
    [["Tab"], "panels"],
    [["⇧Tab"], "focusMode"],
    [["F7", "F8"], "leftRightPanel"],
  ],
  compare: [
    [["←", "→"], "candidate"],
    [["↑"], "makeSelect"],
    [["↓"], "swap"],
    [["@click"], "activate"],
    [["Z", "Space"], "zoom"],
    [["@pinch", "@wheel"], "zoomFree"],
    [["F"], "fullscreen"],
    [["A"], "focusPoint"],
    ...MARKS,
    [[`${MOD}E`, `${MOD}⌥E`], "sendTo", "items"],
    [[`${MOD}⇧E`], "quickExport", "items"],
    [[`${MOD}I`], "editMeta", "items"],
    [["F2"], "batchRename", "items"],
    [[`${MOD}[`, `${MOD}]`], "rotate", "items"],
    [["@rightClick"], "menu", "items"],
    [["G", "Esc"], "grid"],
    [["E"], "loupe"],
    [["F6"], "filmstrip"],
  ],
};

interface Props {
  view: View;
  /** At least one photo in view (marks, moving). */
  hasItems: boolean;
  /** At least two photos in view. */
  canCompare: boolean;
  /** There is a last folder to continue with. */
  hasRecent: boolean;
}

/** Only what works on the current page right now. */
export function ShortcutBar({ view, hasItems, canCompare, hasRecent }: Props) {
  const { t } = useTranslation();
  const usable = (needs?: Needs) =>
    needs === undefined || (needs === "items" ? hasItems : needs === "compare" ? canCompare : hasRecent);
  return (
    <div className="flex h-6 shrink-0 items-center gap-3.5 overflow-hidden px-2 text-xs whitespace-nowrap text-text-tertiary">
      {ITEMS[view]
        .filter(([, , needs]) => usable(needs))
        .map(([keys, label]) => (
          <span key={label} className="flex shrink-0 items-center gap-1">
            {keys.map((k, i) => (
              <Fragment key={k}>
                {i > 0 && <span className="text-text-tertiary/60">/</span>}
                <Kbd>{k.startsWith("@") ? t(`keys.${k.slice(1)}`) : k}</Kbd>
              </Fragment>
            ))}
            <span className="ml-0.5">{t(`keys.${label}`)}</span>
          </span>
        ))}
    </div>
  );
}
