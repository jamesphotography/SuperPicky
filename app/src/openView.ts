export type MainView = "grid" | "loupe" | "compare";

/**
 * View after a folder (re)opens. Another folder → the grid (its first photo is
 * not something the user chose to look at). Reloading the same folder (file
 * operations, reload, subfolder toggle) keeps the view, except compare, whose
 * candidates are gone → loupe. `photo`: a double-clicked photo → always the single view.
 */
export function viewAfterOpen(view: MainView, { sameFolder, refresh, photo }: { sameFolder: boolean; refresh: boolean; photo?: boolean }): MainView {
  if (photo) return "loupe";
  if (!sameFolder && !refresh) return "grid";
  return view === "compare" ? "loupe" : view;
}
