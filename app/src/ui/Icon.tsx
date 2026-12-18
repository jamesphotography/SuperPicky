/**
 * Icon sizes by role, as rem strings so they scale with the interface size.
 * xs: marks beside small text (grid/filmstrip badges) · sm: buttons, menus,
 * list rows, tree (default) · md: dialog titles, banners, chevrons, segmented
 * controls · lg: large entries · hero: the welcome page picture.
 * Stroke width stays at lucide's default 2 (2.5 only for tiny ✕ / ✓ marks).
 */
export const ICON = { xs: "0.75rem", sm: "0.875rem", md: "1rem", lg: "1.25rem", hero: "2.75rem" } as const;
