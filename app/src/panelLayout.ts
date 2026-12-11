/** Which panes are visible, plus focus mode (everything hidden, previous state saved). */
export interface Panes {
  left: boolean;
  right: boolean;
  filmstrip: boolean;
}
export interface PanelLayout extends Panes {
  /** State saved when focus mode was entered; null = not in focus mode. */
  focus: Panes | null;
}

export function initialLayout(left: boolean, right: boolean): PanelLayout {
  return { left, right, filmstrip: true, focus: null };
}

export const inFocus = (s: PanelLayout): boolean => s.focus !== null;

export function exitFocus(s: PanelLayout): PanelLayout {
  if (!s.focus) return s;
  return { ...s.focus, focus: null };
}

export function toggleSides(s: PanelLayout): PanelLayout {
  if (s.focus) return exitFocus(s);
  const open = s.left || s.right;
  return { ...s, left: !open, right: !open };
}

export function toggleFocus(s: PanelLayout): PanelLayout {
  if (s.focus) return exitFocus(s);
  return { left: false, right: false, filmstrip: false, focus: { left: s.left, right: s.right, filmstrip: s.filmstrip } };
}

export function togglePane(s: PanelLayout, which: keyof Panes): PanelLayout {
  return { ...s, [which]: !s[which] };
}
