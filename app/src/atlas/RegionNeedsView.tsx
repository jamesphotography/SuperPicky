import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Compass,
  Globe,
  MapPin,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  Sparkles,
  X,
} from "lucide-react";
import clsx from "clsx";
import type { Language } from "../i18n";
import { ErrorBanner, IconButton, ICON } from "../ui";
import {
  atlasErrorText,
  atlasRegionMapGeometry,
  atlasRegionMapStats,
  atlasRegionNeeds,
  atlasThumbUrl,
  speciesName,
  type GpsSpot,
  type MapRegionPolygon,
  type RegionCount,
  type RegionInfo,
  type RegionMapStats,
  type RegionSpeciesEntry,
} from "./atlasApi";
import { mapPanel, mapStart, type MapTarget } from "./recap";

type DrawerTab = "easy" | "upgrade" | "lit";

interface ViewBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Props {
  dataVersion: number;
  regions: readonly RegionInfo[];
  initialRegion: string | null;
  /** 从回顾点过来时要看的地方 / Where the recap sent us, if it did. */
  target: MapTarget | null;
  onRegion: (code: string) => void;
  /** 只看这一年拍的；null 是全部 / Show only this year's photos; null is every year. */
  year: string | null;
  onYear: (year: string | null) => void;
  onSpecies: (classId: number) => void;
}

const WORLD_BOX: ViewBox = { x: 18, y: 12, w: 964, h: 498 };
const SUBNATIONAL_COUNTRIES = new Set(["AU", "CN", "US"]);

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Computes a viewport-aspect-matched SVG viewBox that frames `bbox` generously
 * (even for tiny provinces like Beijing, Shanghai, ACT, or Tasmania) and shifts
 * slightly left when the floating drawer is open so the focused province stays centered.
 */
function fitBboxToViewport(
  bbox: [number, number, number, number],
  vw: number,
  vh: number,
  drawerOpen: boolean,
  paddingFactor = 1.24,
): ViewBox {
  const [bx, by, bw, bh] = bbox;
  const safeW = Math.max(bw, 1.2);
  const safeH = Math.max(bh, 1.2);
  const aspect = Math.max(0.5, vw / Math.max(1, vh));
  // Effective fraction of viewport width available to the left of the floating drawer
  const availRatio = drawerOpen && vw > 780 ? Math.max(0.45, (vw - 370) / vw) : 1.0;

  let targetW = safeW * paddingFactor / availRatio;
  let targetH = safeH * paddingFactor;
  if (targetW / targetH < aspect) {
    targetW = targetH * aspect;
  } else {
    targetH = targetW / aspect;
  }

  const cx = bx + bw / 2;
  const cy = by + bh / 2;
  // Place polygon center at the center of the left visible map area
  const centerRatioX = drawerOpen && vw > 780 ? availRatio * 0.5 : 0.5;
  const x = cx - targetW * centerRatioX;
  const y = cy - targetH * 0.5;
  return { x, y, w: targetW, h: targetH };
}

function unionBbox(polys: readonly MapRegionPolygon[]): [number, number, number, number] | null {
  if (polys.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of polys) {
    const [x, y, w, h] = p.bbox;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x + w > maxX) maxX = x + w;
    if (y + h > maxY) maxY = y + h;
  }
  if (!Number.isFinite(minX)) return null;
  return [minX, minY, maxX - minX, maxY - minY];
}

export function RegionNeedsView({ dataVersion, regions, initialRegion, target, onRegion, year, onYear, onSpecies }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;

  const [worldPolys, setWorldPolys] = useState<MapRegionPolygon[]>([]);
  const [subPolysByCountry, setSubPolysByCountry] = useState<Record<string, MapRegionPolygon[]>>({});
  const [mapStats, setMapStats] = useState<RegionMapStats | null>(null);

  // Drill-down state: activeCountry ("WORLD" or "AU"|"CN"|"US"|country code) + activeRegion (province or country)
  const [start] = useState(() => mapStart(target, initialRegion));
  const [activeCountry, setActiveCountry] = useState<string>(() => {
    if (start.world || !start.region) return "WORLD";
    const cc = start.region.split("-")[0];
    return SUBNATIONAL_COUNTRIES.has(cc) ? cc : "WORLD";
  });
  const [activeRegion, setActiveRegion] = useState<string>(() => start.region || "AU");
  const [activeGps, setActiveGps] = useState<GpsSpot | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(start.tab);
  const [showUnexploredFamilies, setShowUnexploredFamilies] = useState(false);

  const [panel, setPanel] = useState<ReturnType<typeof mapPanel> | null>(null);
  const snapshot = panel?.lit ?? null;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hoverTip, setHoverTip] = useState<{ title: string; subtitle: string; x: number; y: number } | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 1100, height: 680 });
  const [viewBox, setViewBox] = useState<ViewBox>(WORLD_BOX);
  const viewBoxRef = useRef(viewBox);
  viewBoxRef.current = viewBox;
  const animRef = useRef<number | null>(null);
  const dragRef = useRef<{ active: boolean; moved: boolean; sx: number; sy: number; ox: number; oy: number }>({
    active: false,
    moved: false,
    sx: 0,
    sy: 0,
    ox: 0,
    oy: 0,
  });

  // Track viewport size for pixel-accurate full-screen province zoom
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 120 && rect.height > 120) {
        setViewport({ width: rect.width, height: rect.height });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Load world vector geometry once
  useEffect(() => {
    let alive = true;
    void atlasRegionMapGeometry(0, null)
      .then((polys) => alive && setWorldPolys(polys))
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [t]);

  // Load map stats & GPS clusters whenever artworks/records change
  useEffect(() => {
    let alive = true;
    // 换了年份，原来点开的足迹可能已经没有了 / The open spot may not exist in the year now shown.
    setActiveGps(null);
    void atlasRegionMapStats(year)
      .then((st) => {
        if (!alive) return;
        setMapStats(st);
        // 那一年的照片都删掉了 / That year has lost its last photo.
        if (year && !st.years.includes(year)) onYear(null);
      })
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [dataVersion, year, onYear, t]);

  // Lazily load level-1 province/state geometry when drilling into AU / CN / US
  useEffect(() => {
    if (!SUBNATIONAL_COUNTRIES.has(activeCountry)) return;
    if (subPolysByCountry[activeCountry]) return;
    let alive = true;
    void atlasRegionMapGeometry(1, activeCountry)
      .then((polys) => {
        if (!alive) return;
        setSubPolysByCountry((prev) => ({ ...prev, [activeCountry]: polys }));
      })
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [activeCountry, subPolysByCountry, t]);

  useEffect(() => onRegion(activeRegion), [activeRegion, onRegion]);

  // Load regional needs checklist for the active region
  useEffect(() => {
    if (!activeRegion) return;
    let alive = true;
    setLoading(true);
    setShowUnexploredFamilies(false);
    void Promise.all([atlasRegionNeeds(activeRegion, null), year ? atlasRegionNeeds(activeRegion, year) : null])
      .then(([all, ofYear]) => {
        if (!alive) return;
        setPanel(mapPanel(all, ofYear));
        setError(null);
      })
      .catch((e) => alive && setError(atlasErrorText(e, t)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [activeRegion, dataVersion, year, t]);

  const animateToBox = useCallback((target: ViewBox, durationMs = 640) => {
    if (animRef.current !== null) cancelAnimationFrame(animRef.current);
    const start = { ...viewBoxRef.current };
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / durationMs);
      const e = easeOutCubic(p);
      setViewBox({
        x: start.x + (target.x - start.x) * e,
        y: start.y + (target.y - start.y) * e,
        w: start.w + (target.w - start.w) * e,
        h: start.h + (target.h - start.h) * e,
      });
      if (p < 1) animRef.current = requestAnimationFrame(tick);
      else animRef.current = null;
    };
    animRef.current = requestAnimationFrame(tick);
  }, []);

  useEffect(() => {
    return () => {
      if (animRef.current !== null) cancelAnimationFrame(animRef.current);
    };
  }, []);

  const statsByCode = useMemo(() => {
    const m = new Map<string, RegionCount>();
    for (const r of mapStats?.regions ?? []) {
      m.set(r.code, r);
    }
    return m;
  }, [mapStats]);

  const activeSubPolys = useMemo(
    () => (SUBNATIONAL_COUNTRIES.has(activeCountry) ? (subPolysByCountry[activeCountry] ?? []) : []),
    [activeCountry, subPolysByCountry],
  );

  // Smoothly fly camera when activeCountry / activeRegion or sub-polygons arrive
  const focusPolygon = useCallback(
    (bbox: [number, number, number, number], pad = 1.24) => {
      animateToBox(fitBboxToViewport(bbox, viewport.width, viewport.height, drawerOpen, pad));
    },
    [animateToBox, viewport.width, viewport.height, drawerOpen],
  );

  const goWorld = useCallback(() => {
    setActiveCountry("WORLD");
    setActiveGps(null);
    animateToBox(
      fitBboxToViewport([WORLD_BOX.x, WORLD_BOX.y, WORLD_BOX.w, WORLD_BOX.h], viewport.width, viewport.height, drawerOpen, 1.04),
    );
  }, [animateToBox, viewport.width, viewport.height, drawerOpen]);

  const goCountry = useCallback(
    (code: string) => {
      setActiveGps(null);
      setActiveRegion(code);
      if (SUBNATIONAL_COUNTRIES.has(code)) {
        setActiveCountry(code);
        const subs = subPolysByCountry[code];
        const ub = subs ? unionBbox(subs) : worldPolys.find((p) => p.code === code)?.bbox ?? null;
        if (ub) focusPolygon(ub, 1.18);
      } else {
        setActiveCountry("WORLD");
        const poly = worldPolys.find((p) => p.code === code);
        if (poly) focusPolygon(poly.bbox, 1.35);
      }
    },
    [subPolysByCountry, worldPolys, focusPolygon],
  );

  const goSubRegion = useCallback(
    (poly: MapRegionPolygon) => {
      setActiveGps(null);
      setActiveRegion(poly.code);
      // Zoom even the smallest province/municipality (e.g. Beijing, Shanghai, ACT) to fill the screen!
      focusPolygon(poly.bbox, 1.28);
    },
    [focusPolygon],
  );

  // Auto-fly once initial sub-polygons finish loading
  const didInitialFly = useRef(false);
  useEffect(() => {
    if (didInitialFly.current || worldPolys.length === 0) return;
    if (activeCountry !== "WORLD") {
      const subs = subPolysByCountry[activeCountry];
      if (!subs || subs.length === 0) return;
      didInitialFly.current = true;
      const targetSub = subs.find((s) => s.code === activeRegion);
      if (targetSub) {
        focusPolygon(targetSub.bbox, 1.28);
      } else {
        const ub = unionBbox(subs);
        if (ub) focusPolygon(ub, 1.18);
      }
    } else {
      didInitialFly.current = true;
      // 点了没有省州数据的国家：放大到那里 / Sent to a country without provinces: zoom in on it.
      const country = target && !start.world ? worldPolys.find((p) => p.code === activeRegion) : undefined;
      if (country) {
        focusPolygon(country.bbox, 1.35);
        return;
      }
      animateToBox(
        fitBboxToViewport([WORLD_BOX.x, WORLD_BOX.y, WORLD_BOX.w, WORLD_BOX.h], viewport.width, viewport.height, drawerOpen, 1.04),
        360,
      );
    }
  }, [worldPolys, subPolysByCountry, activeCountry, activeRegion, target, start, focusPolygon, animateToBox, viewport.width, viewport.height, drawerOpen]);

  // Mouse wheel zoom anchored at cursor
  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / Math.max(1, rect.width);
    const fy = (e.clientY - rect.top) / Math.max(1, rect.height);
    const factor = e.deltaY < 0 ? 0.82 : 1.22;
    setViewBox((vb) => {
      const nextW = Math.max(2.2, Math.min(1250, vb.w * factor));
      const ratio = nextW / vb.w;
      const nextH = vb.h * ratio;
      return {
        x: vb.x + (vb.w - nextW) * fx,
        y: vb.y + (vb.h - nextH) * fy,
        w: nextW,
        h: nextH,
      };
    });
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    dragRef.current = {
      active: true,
      moved: false,
      sx: e.clientX,
      sy: e.clientY,
      ox: viewBoxRef.current.x,
      oy: viewBoxRef.current.y,
    };
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current.active) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const dxPx = e.clientX - dragRef.current.sx;
    const dyPx = e.clientY - dragRef.current.sy;
    if (Math.abs(dxPx) > 3 || Math.abs(dyPx) > 3) dragRef.current.moved = true;
    const scaleX = viewBoxRef.current.w / Math.max(1, rect.width);
    const scaleY = viewBoxRef.current.h / Math.max(1, rect.height);
    setViewBox((vb) => ({
      ...vb,
      x: dragRef.current.ox - dxPx * scaleX,
      y: dragRef.current.oy - dyPx * scaleY,
    }));
  };

  const onPointerUp = () => {
    dragRef.current.active = false;
  };

  // Visible GPS spots filtered to active country when drilled down
  const visibleGps = useMemo(() => {
    const all = mapStats?.gpsSpots ?? [];
    if (activeCountry === "WORLD") return all;
    return all.filter(
      (g) => g.country === activeCountry || (g.region?.startsWith(`${activeCountry}-`) ?? false),
    );
  }, [mapStats, activeCountry]);

  // Dynamic marker radius & label font size scaled cleanly to current zoom level
  const zoomUnit = viewBox.w / 960;
  const gpsRadius = Math.max(0.28, Math.min(4.6, 4.2 * zoomUnit));
  const labelFontSize = Math.max(0.45, Math.min(6.0, 9.5 * zoomUnit));

  // Style A fill opacity based on photographed species count (joyful-first: unvisited stays subtle obsidian)
  const fillForCode = (code: string): { fill: string; opacity: number } => {
    const st = statsByCode.get(code);
    const lit = (st?.masteredSpecies ?? 0) + (st?.recordOnlySpecies ?? 0);
    if (lit === 0) return { fill: "var(--color-bg-secondary)", opacity: 0.92 };
    if ((st?.masteredSpecies ?? 0) === 0) return { fill: "var(--color-warning)", opacity: 0.32 };
    if (st!.masteredSpecies >= 30) return { fill: "var(--color-pick)", opacity: 0.72 };
    if (st!.masteredSpecies >= 10) return { fill: "var(--color-pick)", opacity: 0.48 };
    return { fill: "var(--color-pick)", opacity: 0.28 };
  };

  const showHover = (e: React.MouseEvent, code: string, label: string) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const st = statsByCode.get(code);
    const subtitle =
      st && st.masteredSpecies + st.recordOnlySpecies > 0
        ? t("atlas.map.hoverLit", { mastered: st.masteredSpecies, recordOnly: st.recordOnlySpecies })
        : t("atlas.map.hoverUnlit");
    setHoverTip({
      title: label,
      subtitle,
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
  };

  // Split families for joyful-first drawer: lit on top, unexplored collapsed at bottom
  const litFamilies = useMemo(
    () =>
      (snapshot?.families ?? [])
        .filter((f) => f.masteredCount + f.recordOnlyCount > 0)
        .sort((a, b) => b.masteredCount - a.masteredCount || b.recordOnlyCount - a.recordOnlyCount),
    [snapshot],
  );
  const unexploredFamilies = panel?.unexplored ?? [];

  const countriesWithChecklist = useMemo(
    () => regions.filter((r) => !r.parent && r.hasChecklist),
    [regions],
  );
  const subRegionsForSelect = useMemo(() => {
    const cc = activeRegion.includes("-") ? activeRegion.split("-")[0] : activeRegion;
    return regions.filter((r) => r.parent === cc && r.hasChecklist);
  }, [regions, activeRegion]);

  const activeCountryObj = worldPolys.find(
    (p) => p.code === (activeRegion.includes("-") ? activeRegion.split("-")[0] : activeRegion),
  );
  const activeSubObj = activeSubPolys.find((p) => p.code === activeRegion);

  const ringRadius = 25;
  const ringCirc = 2 * Math.PI * ringRadius;
  const ringPct =
    snapshot && snapshot.totalCount > 0
      ? Math.min(100, Math.round((snapshot.masteredCount / snapshot.totalCount) * 100))
      : 0;
  const ringDash = ringCirc * (1 - ringPct / 100);

  const renderLit = (s: RegionSpeciesEntry) => (
    <button
      key={s.species.classId}
      type="button"
      onClick={() => onSpecies(s.species.classId)}
      className="flex items-center gap-1.5 rounded-md border border-border-color bg-bg-secondary px-1.5 py-1 text-xs hover:border-accent"
    >
      {s.cover && (
        <img
          src={atlasThumbUrl(s.cover.kind, s.cover.id, "s")}
          alt=""
          className="h-5 w-5 rounded-full object-cover"
        />
      )}
      <span className="max-w-[8rem] truncate text-text-primary">
        {speciesName(s.species, lang)}
      </span>
    </button>
  );

  const renderMissingRow = (entry: RegionSpeciesEntry) => {
    // 按本地常见度；没有本地频次的地区退回全球稀有度。
    // Local commonness, falling back to global rarity where there are no local counts.
    const common = entry.commonness ?? 100 - (entry.species.gbifRarity ?? 50);
    const commonPct = Math.max(12, Math.min(98, Math.round(common)));
    const tierLabel =
      common >= 75
        ? t("atlas.map.tierCommon")
        : common >= 45
          ? t("atlas.map.tierRegular")
          : t("atlas.map.tierRare");
    return (
      <button
        key={entry.species.classId}
        type="button"
        onClick={() => onSpecies(entry.species.classId)}
        className="flex flex-col gap-1 rounded-lg border border-border-color/70 bg-bg-primary/70 p-2.5 text-left transition-colors hover:border-accent"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-text-primary">{speciesName(entry.species, lang)}</span>
          <span
            className={clsx(
              "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium",
              common >= 75
                ? "bg-pick/20 text-pick"
                : common >= 45
                  ? "bg-accent/15 text-accent"
                  : "bg-warning/20 text-warning",
            )}
          >
            {tierLabel}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-xs text-text-tertiary">
          <span className="truncate">{lang === "en" ? (entry.species.sci ?? "") : entry.species.en}</span>
          {entry.species.iucn && entry.species.iucn !== "LC" && (
            <span className="shrink-0 text-warning">IUCN {entry.species.iucn}</span>
          )}
        </div>
        <div className="mt-0.5 h-1 w-full overflow-hidden rounded-full bg-bg-tertiary">
          <div className="h-full rounded-full bg-pick/80" style={{ width: `${commonPct}%` }} />
        </div>
      </button>
    );
  };

  return (
    <div
      ref={stageRef}
      className="relative h-full min-h-[32rem] w-full overflow-hidden rounded-xl border border-border-color bg-bg-primary"
    >
      {/* Top floating bar: quick country drill-down + footprint stats */}
      <div className="pointer-events-none absolute top-3 right-3 left-3 z-20 flex flex-wrap items-center justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border border-border-color bg-bg-secondary/90 p-1.5 backdrop-blur-md">
          <button
            type="button"
            onClick={goWorld}
            className={clsx(
              "flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
              activeCountry === "WORLD"
                ? "bg-pick text-white"
                : "text-text-secondary hover:bg-bg-tertiary hover:text-text-primary",
            )}
          >
            <Globe size={ICON.xs} />
            {t("atlas.map.world")}
          </button>
          {(["AU", "CN", "US"] as const).map((cc) => {
            const label = cc === "AU" ? t("atlas.map.au") : cc === "CN" ? t("atlas.map.cn") : t("atlas.map.us");
            return (
              <button
                key={cc}
                type="button"
                onClick={() => goCountry(cc)}
                className={clsx(
                  "rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
                  activeCountry === cc
                    ? "bg-pick text-white"
                    : "text-text-secondary hover:bg-bg-tertiary hover:text-text-primary",
                )}
              >
                {label}
              </button>
            );
          })}
          <select
            aria-label={t("atlas.needs.country")}
            value={activeRegion.includes("-") ? activeRegion.split("-")[0] : activeRegion}
            onChange={(e) => goCountry(e.target.value)}
            className="h-7 max-w-[10rem] rounded-lg border border-border-color bg-bg-primary pl-2 text-xs text-text-primary"
          >
            {countriesWithChecklist.map((c) => (
              <option key={c.code} value={c.code}>
                {lang === "en" ? c.nameEn : c.nameZh}
              </option>
            ))}
          </select>
          {subRegionsForSelect.length > 0 && (
            <select
              aria-label={t("atlas.needs.subRegion")}
              value={activeRegion.includes("-") ? activeRegion : ""}
              onChange={(e) => {
                const code = e.target.value;
                if (!code) {
                  goCountry(activeRegion.split("-")[0]);
                } else {
                  const poly = activeSubPolys.find((p) => p.code === code);
                  if (poly) goSubRegion(poly);
                  else setActiveRegion(code);
                }
              }}
              className="h-7 max-w-[10rem] rounded-lg border border-border-color bg-bg-primary pl-2 text-xs text-text-primary"
            >
              <option value="">{t("atlas.needs.wholeCountry")}</option>
              {subRegionsForSelect.map((s) => (
                <option key={s.code} value={s.code}>
                  {lang === "en" ? s.nameEn : s.nameZh}
                </option>
              ))}
            </select>
          )}
          {mapStats && mapStats.years.length > 0 && (
            <select
              aria-label={t("atlas.recap.year")}
              value={year ?? ""}
              onChange={(e) => onYear(e.target.value || null)}
              className="h-7 rounded-lg border border-border-color bg-bg-primary pl-2 text-xs text-text-primary"
            >
              <option value="">{t("atlas.portfolio.allYears")}</option>
              {mapStats.years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-border-color bg-bg-secondary/90 px-2.5 py-1.5 backdrop-blur-md">
          {mapStats && (
            <span className="text-xs font-medium tabular text-text-secondary">
              {t("atlas.map.footprintSummary", {
                countries: mapStats.totalCountries,
                subregions: mapStats.totalSubregions,
                spots: mapStats.gpsSpots.length,
              })}
            </span>
          )}
          <IconButton
            icon={Maximize2}
            size="sm"
            label={t("atlas.map.resetView")}
            onClick={() => {
              if (activeSubObj) focusPolygon(activeSubObj.bbox, 1.28);
              else if (activeCountry !== "WORLD") goCountry(activeCountry);
              else goWorld();
            }}
          />
          <IconButton
            icon={drawerOpen ? PanelRightClose : PanelRightOpen}
            size="sm"
            label={drawerOpen ? t("atlas.map.hideDrawer") : t("atlas.map.showDrawer")}
            onClick={() => setDrawerOpen((v) => !v)}
          />
        </div>
      </div>

      {error && (
        <div className="absolute top-16 left-3 z-30 max-w-md">
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {/* Full-bleed Style A Midnight Constellation Vector Map */}
      <svg
        className="h-full w-full cursor-grab active:cursor-grabbing"
        viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
        preserveAspectRatio="xMidYMid meet"
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          onPointerUp();
          setHoverTip(null);
        }}
      >
        <defs>
          <radialGradient id="atlasMapGlow" cx="50%" cy="45%" r="60%">
            <stop offset="0%" stopColor="var(--color-pick)" stopOpacity="0.10" />
            <stop offset="100%" stopColor="var(--color-bg-primary)" stopOpacity="0" />
          </radialGradient>
          <filter id="atlasMapPinGlow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="1.4" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <rect x="-400" y="-400" width="1800" height="1400" fill="url(#atlasMapGlow)" />

        {/* Subtle cartographic graticule */}
        <g opacity="0.18" pointerEvents="none">
          {[-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150].map((lon) => {
            const x = ((lon + 180) * 1000) / 360;
            return (
              <line
                key={lon}
                x1={x}
                y1={0}
                x2={x}
                y2={520}
                stroke="var(--color-border-color)"
                strokeWidth="0.6"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
          {[-40, -20, 0, 20, 40, 60].map((lat) => {
            const y = ((82 - lat) * 520) / 140;
            return (
              <line
                key={lat}
                x1={0}
                y1={y}
                x2={1000}
                y2={y}
                stroke="var(--color-border-color)"
                strokeWidth="0.6"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </g>

        {/* Level 0: World countries */}
        <g>
          {worldPolys.map((p) => {
            const isDrilledParent = activeCountry !== "WORLD" && p.code === activeCountry;
            const dimmed = activeCountry !== "WORLD" && p.code !== activeCountry;
            const isSel = activeRegion === p.code;
            const f = activeCountry === "WORLD" ? fillForCode(p.code) : { fill: "var(--color-bg-secondary)", opacity: 0.22 };
            const label = lang === "en" ? p.nameEn : p.nameZh;
            return (
              <path
                key={p.code}
                d={p.path}
                fill={f.fill}
                fillOpacity={isDrilledParent ? 0.06 : dimmed ? 0.25 : f.opacity}
                stroke={isSel ? "var(--color-warning)" : "var(--color-border-color)"}
                strokeWidth={isSel ? 1.8 : 0.65}
                vectorEffect="non-scaling-stroke"
                className={clsx("transition-opacity duration-200", isDrilledParent ? "pointer-events-none" : "cursor-pointer hover:opacity-100")}
                onMouseEnter={(e) => showHover(e, p.code, label)}
                onMouseMove={(e) => showHover(e, p.code, label)}
                onMouseLeave={() => setHoverTip(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (dragRef.current.moved) return;
                  goCountry(p.code);
                }}
              />
            );
          })}
        </g>

        {/* Level 1: Provinces / States (AU / CN / US) — click any to zoom full-screen! */}
        {activeSubPolys.length > 0 && (
          <g>
            {activeSubPolys.map((p) => {
              const isSel = activeRegion === p.code;
              const f = fillForCode(p.code);
              const label = lang === "en" ? p.nameEn : p.nameZh;
              return (
                <path
                  key={p.code}
                  d={p.path}
                  fill={f.fill}
                  fillOpacity={isSel ? Math.max(0.55, f.opacity) : f.opacity}
                  stroke={isSel ? "var(--color-warning)" : "var(--color-border-color)"}
                  strokeWidth={isSel ? 2.1 : 0.85}
                  vectorEffect="non-scaling-stroke"
                  className="cursor-pointer transition-opacity duration-200 hover:opacity-100"
                  onMouseEnter={(e) => showHover(e, p.code, label)}
                  onMouseMove={(e) => showHover(e, p.code, label)}
                  onMouseLeave={() => setHoverTip(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (dragRef.current.moved) return;
                    goSubRegion(p);
                  }}
                />
              );
            })}

            {/* Show clean labels on lit provinces & the currently selected province */}
            {activeSubPolys.map((p) => {
              const st = statsByCode.get(p.code);
              const lit = (st?.masteredSpecies ?? 0) + (st?.recordOnlySpecies ?? 0);
              const isSel = activeRegion === p.code;
              if (lit === 0 && !isSel) return null;
              const name = lang === "en" ? p.nameEn : p.nameZh;
              return (
                <text
                  key={`lbl-${p.code}`}
                  x={p.cx}
                  y={p.cy}
                  textAnchor="middle"
                  fill="var(--color-text-primary)"
                  fontSize={labelFontSize}
                  fontWeight="600"
                  pointerEvents="none"
                >
                  {lit > 0 ? `${name} · ${st!.masteredSpecies}` : name}
                </text>
              );
            })}
          </g>
        )}

        {/* Real GPS photo footprint dots */}
        <g>
          {visibleGps.map((spot) => {
            const isSelected = activeGps?.id === spot.id;
            const r = isSelected ? gpsRadius * 1.45 : gpsRadius;
            return (
              <g
                key={spot.id}
                transform={`translate(${spot.x}, ${spot.y})`}
                className="cursor-pointer"
                onMouseEnter={(e) => {
                  const rect = stageRef.current?.getBoundingClientRect();
                  if (!rect) return;
                  setHoverTip({
                    title: spot.placeLabel ?? `${spot.lat.toFixed(2)}, ${spot.lon.toFixed(2)}`,
                    subtitle: t("atlas.map.gpsHover", { count: spot.speciesCount }),
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top,
                  });
                }}
                onMouseLeave={() => setHoverTip(null)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (dragRef.current.moved) return;
                  setActiveGps(spot);
                  setDrawerOpen(true);
                  if (spot.region) setActiveRegion(spot.region);
                  else if (spot.country) setActiveRegion(spot.country);
                }}
              >
                <circle r={r * 2.1} fill="var(--color-warning)" opacity={isSelected ? 0.35 : 0.2} />
                <circle
                  r={r}
                  fill="var(--color-warning)"
                  stroke="var(--color-bg-primary)"
                  strokeWidth={r * 0.32}
                  filter="url(#atlasMapPinGlow)"
                />
              </g>
            );
          })}
        </g>
      </svg>

      {/* Bottom-left breadcrumb & subtle legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-2">
        <div className="pointer-events-auto flex items-center gap-1 rounded-xl border border-border-color bg-bg-secondary/90 px-3 py-1.5 text-xs backdrop-blur-md">
          <button
            type="button"
            onClick={goWorld}
            className={clsx(
              "rounded px-1.5 py-0.5 hover:bg-bg-tertiary",
              activeCountry === "WORLD" ? "font-semibold text-pick" : "text-text-secondary",
            )}
          >
            {t("atlas.map.world")}
          </button>
          {activeCountryObj && activeCountry !== "WORLD" && (
            <>
              <ChevronRight size={ICON.xs} className="text-text-tertiary" />
              <button
                type="button"
                onClick={() => goCountry(activeCountryObj.code)}
                className={clsx(
                  "rounded px-1.5 py-0.5 hover:bg-bg-tertiary",
                  !activeSubObj ? "font-semibold text-pick" : "text-text-secondary",
                )}
              >
                {lang === "en" ? activeCountryObj.nameEn : activeCountryObj.nameZh}
              </button>
            </>
          )}
          {activeSubObj && (
            <>
              <ChevronRight size={ICON.xs} className="text-text-tertiary" />
              <span className="px-1.5 py-0.5 font-semibold text-warning">
                {lang === "en" ? activeSubObj.nameEn : activeSubObj.nameZh}
              </span>
            </>
          )}
          <span className="ml-2 text-text-tertiary">{t("atlas.map.zoomHint")}</span>
        </div>
      </div>

      {/* Floating Right Explorer Drawer */}
      {drawerOpen && (
        <aside className="absolute top-16 right-3 bottom-3 z-20 flex w-[22rem] max-w-[calc(100%-1.5rem)] flex-col gap-2.5 overflow-hidden rounded-xl border border-border-color bg-bg-secondary/92 p-3 shadow-2xl backdrop-blur-md">
          {/* Header with achievement ring */}
          <div className="flex items-center gap-3 border-b border-border-color pb-2.5">
            <div className="relative h-14 w-14 shrink-0">
              <svg width="56" height="56" viewBox="0 0 60 60">
                <circle
                  cx="30"
                  cy="30"
                  r={ringRadius}
                  fill="none"
                  stroke="var(--color-bg-tertiary)"
                  strokeWidth="5"
                />
                <circle
                  cx="30"
                  cy="30"
                  r={ringRadius}
                  fill="none"
                  stroke="var(--color-pick)"
                  strokeWidth="5"
                  strokeDasharray={ringCirc}
                  strokeDashoffset={ringDash}
                  strokeLinecap="round"
                  transform="rotate(-90 30 30)"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-xs font-bold tabular text-pick">{snapshot?.masteredCount ?? 0}</span>
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <Compass size={ICON.sm} className="shrink-0 text-pick" />
                <span className="truncate text-sm font-semibold text-text-primary">
                  {snapshot
                    ? (lang === "en" ? snapshot.regionNameEn : snapshot.regionNameZh) ?? snapshot.region
                    : activeRegion}
                </span>
              </div>
              <div className="mt-0.5 text-xs text-text-secondary">
                {snapshot
                  ? t("atlas.map.drawerSummary", {
                      mastered: snapshot.masteredCount,
                      recordOnly: snapshot.recordOnlyCount,
                      total: snapshot.totalCount,
                    })
                  : t("atlas.loading")}
              </div>
            </div>
          </div>

          {/* Selected GPS Spot Showcase Card */}
          {activeGps && (
            <div className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-text-primary">
                  <MapPin size={ICON.xs} className="shrink-0 text-warning" />
                  <span className="truncate">
                    {activeGps.placeLabel ?? `${activeGps.lat.toFixed(2)}, ${activeGps.lon.toFixed(2)}`}
                  </span>
                </div>
                <IconButton icon={X} size="sm" label={t("atlas.close")} onClick={() => setActiveGps(null)} />
              </div>
              <div className="text-xs text-text-secondary">
                {t("atlas.map.gpsCardMeta", {
                  species: activeGps.speciesCount,
                  artworks: activeGps.artworkCount,
                  records: activeGps.recordCount,
                })}
              </div>
              <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                {activeGps.species.slice(0, 12).map((item) => (
                  <button
                    key={item.species.classId}
                    type="button"
                    onClick={() => onSpecies(item.species.classId)}
                    className="flex w-20 shrink-0 flex-col overflow-hidden rounded-md border border-border-color bg-bg-primary text-left hover:border-accent"
                  >
                    <div className="h-14 w-full bg-bg-secondary">
                      {item.cover && (
                        <img
                          src={atlasThumbUrl(item.cover.kind, item.cover.id, "s")}
                          alt={speciesName(item.species, lang)}
                          className="h-full w-full object-cover"
                        />
                      )}
                    </div>
                    <div className="truncate px-1 py-0.5 text-xs text-text-primary">
                      {speciesName(item.species, lang)}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* 3 Explorer Tabs */}
          <div className="grid grid-cols-3 gap-1 rounded-lg bg-bg-primary/70 p-1">
            {(
              [
                { id: "easy", label: t("atlas.map.tabEasy") },
                { id: "upgrade", label: `${t("atlas.map.tabUpgrade")} (${panel?.upgrade.length ?? 0})` },
                { id: "lit", label: `${t("atlas.map.tabLit")} (${panel?.litCount ?? 0})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDrawerTab(tab.id)}
                className={clsx(
                  "rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                  drawerTab === tab.id
                    ? "bg-pick/20 text-pick"
                    : "text-text-secondary hover:text-text-primary",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Scrollable Card Body */}
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
            {loading && !snapshot ? (
              <p className="py-6 text-center text-xs text-text-secondary">{t("atlas.loading")}</p>
            ) : !panel ? null : drawerTab === "easy" ? (
              panel.missing.length === 0 ? (
                <p className="py-6 text-center text-xs text-pick">{t("atlas.needs.noneMissing")}</p>
              ) : (
                <>
                  <div className="text-xs text-text-tertiary">{t("atlas.map.easySubtitle")}</div>
                  <div className="flex flex-col gap-1.5">
                    {panel.missing.slice(0, 60).map(renderMissingRow)}
                  </div>
                </>
              )
            ) : drawerTab === "upgrade" ? (
              panel.upgrade.length === 0 ? (
                <p className="py-6 text-center text-xs text-text-secondary">{t("atlas.needs.noneUpgrade")}</p>
              ) : (
                <div className="flex flex-col gap-1.5">
                  {panel.upgrade.map((entry) => (
                    <button
                      key={entry.species.classId}
                      type="button"
                      onClick={() => onSpecies(entry.species.classId)}
                      className="flex items-center gap-2.5 rounded-lg border border-warning/40 bg-bg-primary/70 p-2 text-left hover:border-warning"
                    >
                      <div className="h-12 w-16 shrink-0 overflow-hidden rounded bg-bg-secondary">
                        {entry.cover && (
                          <img
                            src={atlasThumbUrl(entry.cover.kind, entry.cover.id, "s")}
                            alt={speciesName(entry.species, lang)}
                            className="h-full w-full object-cover"
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-sm font-medium text-text-primary">
                          {speciesName(entry.species, lang)}
                        </div>
                        <div className="truncate text-xs text-text-tertiary">{entry.species.en}</div>
                      </div>
                      <span className="shrink-0 rounded bg-warning/20 px-1.5 py-0.5 text-xs font-medium text-warning">
                        {t("atlas.needs.needsUpgrade")}
                      </span>
                    </button>
                  ))}
                </div>
              )
            ) : (
              <div className="flex flex-col gap-2">
                {panel.litCount === 0 ? (
                  <p className="py-4 text-center text-xs text-text-secondary">{t(year ? "atlas.map.noLitYear" : "atlas.map.noLitYet")}</p>
                ) : (
                  litFamilies.map((fam) => {
                    const litSpecies = fam.species.filter((s) => s.state === "mastered" || s.state === "record_only");
                    return (
                      <div
                        key={fam.id}
                        className="flex flex-col gap-1.5 rounded-lg border border-pick/30 bg-bg-primary/70 p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="flex items-center gap-1 font-semibold text-text-primary">
                            <Sparkles size={ICON.xs} className="text-pick" />
                            {lang === "en" ? (fam.titleEn ?? fam.titleSci) : (fam.titleZh ?? fam.titleSci)}
                          </span>
                          <span className="tabular text-pick">
                            {fam.masteredCount}/{fam.totalCount}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {litSpecies.map(renderLit)}
                        </div>
                      </div>
                    );
                  })
                )}

                {/* 不在常规名录里的也是拍到的，少了它们数字就对不上地图
                    Birds off the checklist were photographed too; without them the count would not match the map. */}
                {panel.offList.length > 0 && (
                  <div className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-bg-primary/70 p-2.5">
                    <span className="text-xs font-semibold text-text-primary">
                      {t("atlas.needs.vagrantHeading", { count: panel.offList.length })}
                    </span>
                    <div className="flex flex-wrap gap-1.5">{panel.offList.map(renderLit)}</div>
                  </div>
                )}

                {unexploredFamilies.length > 0 && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setShowUnexploredFamilies((v) => !v)}
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-text-tertiary hover:bg-bg-primary/50 hover:text-text-secondary"
                    >
                      {showUnexploredFamilies ? <ChevronDown size={ICON.xs} /> : <ChevronRight size={ICON.xs} />}
                      <span>{t("atlas.tree.unexploredFamilies", { count: unexploredFamilies.length })}</span>
                    </button>
                    {showUnexploredFamilies && (
                      <div className="mt-1 flex flex-col gap-1">
                        {unexploredFamilies.map((fam) => (
                          <div
                            key={fam.id}
                            className="flex items-center justify-between rounded px-2 py-1 text-xs text-text-tertiary"
                          >
                            <span className="truncate">
                              {lang === "en" ? (fam.titleEn ?? fam.titleSci) : (fam.titleZh ?? fam.titleSci)}
                            </span>
                            <span className="tabular">{fam.totalCount}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Hover Tooltip */}
      {hoverTip && (
        <div
          className="pointer-events-none absolute z-30 rounded-lg border border-border-color bg-bg-secondary/95 px-2.5 py-1.5 text-xs shadow-xl backdrop-blur-md"
          style={{ left: hoverTip.x + 14, top: hoverTip.y - 12 }}
        >
          <div className="font-semibold text-text-primary">{hoverTip.title}</div>
          <div className="text-text-secondary">{hoverTip.subtitle}</div>
        </div>
      )}
    </div>
  );
}
