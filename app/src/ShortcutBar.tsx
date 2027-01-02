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
type Needs = "items" | "compare" | "recent" | "folder" | "birdCrop" | "animate" | "stacks";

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
    [["Enter"], "queueYes"],
    [["R"], "queueReassign"],
    [["X"], "queueReject"],
    [["Space"], "queueExpand"],
    [["Esc"], "queueBack"],
  ],
  empty: [
    [["Enter"], "continueLast", "recent"],
    [["Esc"], "backToPhotos", "folder"],
    [["Tab"], "panels"],
    [["⇧Tab"], "focusMode"],
  ],
  grid: [
    ...MARKS,
    [["S"], "toggleStack", "stacks"],
    [["Z"], "birdCrop", "birdCrop"],
    [["C"], "compare", "compare"],
    [["F"], "fullscreen", "items"],
    [[`${MOD}F`], "metaFilter", "items"],
    [[`${MOD}E`], "sendTo", "items"],
    [[`${MOD}⇧E`], "quickExport", "items"],
    [[`${MOD}⇧G`], "animation", "animate"],
    [[`${MOD}I`], "editMeta", "items"],
    [["Tab"], "panels"],
  ],
  loupe: [
    [["Z", "Space"], "zoom", "items"],
    [["S"], "toggleStack", "stacks"],
    [["A"], "focusPoint", "items"],
    [["⇧Z"], "fitBird", "birdCrop"],
    [["L"], "birdLift", "birdCrop"],
    [["I"], "infoOverlay", "items"],
    [["F"], "fullscreen", "items"],
    [[`${MOD}Enter`], "slideshow", "items"],
    ...MARKS,
    [["C"], "compare", "compare"],
    [["G", "Esc"], "grid"],
    [["Tab"], "panels"],
  ],
  compare: [
    [["↑"], "makeSelect"],
    [["↓"], "swap"],
    [["Z", "Space"], "zoom"],
    [["A"], "focusPoint"],
    [["F"], "fullscreen"],
    ...MARKS,
    [["G", "Esc"], "grid"],
    [["E"], "loupe"],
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
  /** A folder is open (the home page can go back to its photos). */
  hasFolder: boolean;
  /** The grid can crop thumbnails to the bird. */
  hasBirdCrops: boolean;
  /** The engine supports burst animation and at least two photos are in view. */
  canAnimate?: boolean;
  /** Some photos in view form a burst stack. */
  hasStacks: boolean;
  /** Esc 离开这些照片，回到「按鸟种看」/ Esc leaves these photos for the By Species page. */
  escBack?: boolean;
}

/** Only what works on the current page right now. */
export function ShortcutBar({ view, hasItems, canCompare, hasRecent, hasFolder, hasBirdCrops, canAnimate = false, hasStacks, escBack = false }: Props) {
  const { t } = useTranslation();
  const usable = (needs?: Needs) =>
    needs === undefined ||
    { items: hasItems, compare: canCompare, recent: hasRecent, folder: hasFolder, birdCrop: hasBirdCrops && hasItems, animate: canAnimate, stacks: hasStacks }[needs];
  const items: Item[] =
    escBack && (view === "loupe" || view === "grid")
      ? [[["Esc"], "backToBrowser"], ...ITEMS[view].map(([keys, ...rest]): Item => [keys.filter((k) => k !== "Esc"), ...rest])]
      : ITEMS[view];
  return (
    <div className="flex h-6 shrink-0 items-center gap-3.5 overflow-hidden px-2 text-xs whitespace-nowrap text-text-tertiary">
      {items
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
