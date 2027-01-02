import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Maximize2,
  RotateCcw,
  Search,
  Sparkles,
  TreePine,
  X,
} from "lucide-react";
import clsx from "clsx";
import type { Language } from "../i18n";
import { Button, ErrorBanner, IconButton, SegmentedControl, Switch, ICON } from "../ui";
import {
  atlasErrorText,
  atlasSpeciesDetail,
  atlasThumbUrl,
  atlasTreeFamilies,
  atlasTreeFamilySpecies,
  atlasTreeOverview,
  atlasRegionMapStats,
  litRegions,
  familyDisplayName,
  formatShortDate,
  orderDisplayName,
  speciesName,
  type FamilyNode,
  type GenusNode,
  type SpeciesArchiveDetail,
  type SpeciesInfo,
  type TreeOverview,
  type TreeScope,
  type RegionCount,
  type RegionInfo,
} from "./atlasApi";
import { SpeciesPicker } from "./SpeciesPicker";
import { classifyQuality } from "./quality";
import {
  buildFamilyBloom,
  buildTreeLayout,
  type PlacedFamily,
  type PlacedGenus,
  type PlacedOrder,
  type TreeVisualStyle,
} from "./treeLayout";
import { useEscape } from "./escLayers";

interface Camera {
  tx: number;
  ty: number;
  scale: number;
}

interface Props {
  dataVersion: number;
  regions: readonly RegionInfo[];
  /** 只看这个地区；空表示全部 / Only this region; empty for all. */
  region: string;
  onRegion: (code: string) => void;
  onSpecies: (classId: number) => void;
  onRecordFromCull: () => void;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export function TreeOfLifeView({ dataVersion, regions, region, onRegion, onSpecies, onRecordFromCull }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;

  const [style, setStyle] = useState<TreeVisualStyle>("radial");
  const [scope, setScope] = useState<TreeScope>("all");
  const [litOnly, setLitOnly] = useState(false);

  const [overview, setOverview] = useState<TreeOverview | null>(null);
  const [allFamilies, setAllFamilies] = useState<FamilyNode[]>([]);
  const [selectedOrderSci, setSelectedOrderSci] = useState<string | null>(null);
  const [selectedFamilySci, setSelectedFamilySci] = useState<string | null>(null);
  const [selectedGenusName, setSelectedGenusName] = useState<string | null>(null);
  const [familyGenera, setFamilyGenera] = useState<GenusNode[]>([]);
  const [focusedSpecies, setFocusedSpecies] = useState<SpeciesInfo | null>(null);
  const [focusedDetail, setFocusedDetail] = useState<SpeciesArchiveDetail | null>(null);
  const [activePhotoIdx, setActivePhotoIdx] = useState(0);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  useEscape(lightboxUrl !== null, () => setLightboxUrl(null));
  const [showUnexplored, setShowUnexplored] = useState(false);

  const [traceDirection, setTraceDirection] = useState<"forward" | "reverse">("forward");
  const [traceSeq, setTraceSeq] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [hoverInfo, setHoverInfo] = useState<{ title: string; subtitle: string; x: number; y: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 1100, height: 680 });
  /** 顶部工具栏占掉的高度，窄窗口里会折成两排 / Height taken by the bar on top, which wraps in a narrow window. */
  const [topInset, setTopInset] = useState(0);
  /** 镜头还是自动对好的；用户缩放、拖动或点开分支后不再跟着窗口变。
   *  The camera is still the automatic one; once the user zooms, drags or opens a branch it is left alone. */
  const autoCam = useRef(true);
  const [cam, setCam] = useState<Camera>({ tx: 550, ty: 340, scale: 0.72 });
  const camRef = useRef(cam);
  camRef.current = cam;
  const animRef = useRef<number | null>(null);
  const dragRef = useRef<{ active: boolean; moved: boolean; sx: number; sy: number; ox: number; oy: number }>({
    active: false,
    moved: false,
    sx: 0,
    sy: 0,
    ox: 0,
    oy: 0,
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 100 && el.clientHeight > 100) {
        setViewport({ width: el.clientWidth, height: el.clientHeight });
      }
      const bar = barRef.current;
      if (bar) setTopInset(bar.offsetTop + bar.offsetHeight);
    });
    ro.observe(el);
    if (barRef.current) ro.observe(barRef.current);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([atlasTreeOverview(scope, region || null), atlasTreeFamilies(null, scope, region || null)])
      .then(([ov, fams]) => {
        if (!alive) return;
        setOverview(ov);
        setAllFamilies(fams);
        setError(null);
      })
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [scope, region, dataVersion, t]);

  const [regionCounts, setRegionCounts] = useState<RegionCount[]>([]);
  useEffect(() => {
    let alive = true;
    atlasRegionMapStats(null)
      .then((s) => alive && setRegionCounts(s.regions))
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [dataVersion, t]);
  const regionOptions = useMemo(
    () => litRegions(regions, regionCounts, scope, region),
    [regions, regionCounts, scope, region],
  );

  useEffect(() => {
    if (!selectedFamilySci) {
      setFamilyGenera([]);
      return;
    }
    let alive = true;
    void atlasTreeFamilySpecies(selectedFamilySci, scope, region || null)
      .then((res) => alive && setFamilyGenera(res))
      .catch((e) => alive && setError(atlasErrorText(e, t)));
    return () => {
      alive = false;
    };
  }, [selectedFamilySci, scope, region, dataVersion, t]);

  // Load full photo details for the focused species so user can enjoy their photos right inside the tree!
  useEffect(() => {
    if (!focusedSpecies) {
      setFocusedDetail(null);
      setActivePhotoIdx(0);
      return;
    }
    let alive = true;
    setActivePhotoIdx(0);
    void atlasSpeciesDetail(focusedSpecies.classId)
      .then((d) => alive && setFocusedDetail(d))
      .catch(() => alive && setFocusedDetail(null));
    return () => {
      alive = false;
    };
  }, [focusedSpecies, dataVersion]);

  const visibleOrders = useMemo(() => {
    const list = overview?.orders ?? [];
    if (!litOnly) return list;
    return list.filter(
      (o) => o.masteredSpecies + o.recordOnlySpecies > 0 || o.orderSci === selectedOrderSci,
    );
  }, [overview, litOnly, selectedOrderSci]);

  const visibleFamilies = useMemo(() => {
    if (!litOnly) return allFamilies;
    return allFamilies.filter(
      (f) => f.masteredSpecies + f.recordOnlySpecies > 0 || f.familySci === selectedFamilySci,
    );
  }, [allFamilies, litOnly, selectedFamilySci]);

  const layout = useMemo(
    () =>
      buildTreeLayout(
        visibleOrders,
        visibleFamilies,
        style,
        viewport.width / Math.max(1, viewport.height),
      ),
    [visibleOrders, visibleFamilies, style, viewport.width, viewport.height],
  );

  const selectedOrder = selectedOrderSci ? layout.orderBySci.get(selectedOrderSci) ?? null : null;
  const selectedFamily = selectedFamilySci ? layout.familyBySci.get(selectedFamilySci) ?? null : null;

  const bloom = useMemo(() => {
    if (!selectedFamily || familyGenera.length === 0) return { genera: [], species: [] };
    return buildFamilyBloom(
      selectedFamily,
      familyGenera,
      litOnly,
      focusedSpecies?.classId ?? null,
      selectedGenusName,
    );
  }, [selectedFamily, familyGenera, litOnly, focusedSpecies, selectedGenusName]);

  const animateCamera = useCallback((target: Camera, durationMs = 540) => {
    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    const from = camRef.current;
    const start = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / durationMs);
      const e = easeOutCubic(p);
      setCam({
        tx: from.tx + (target.tx - from.tx) * e,
        ty: from.ty + (target.ty - from.ty) * e,
        scale: from.scale + (target.scale - from.scale) * e,
      });
      if (p < 1) {
        animRef.current = requestAnimationFrame(step);
      } else {
        animRef.current = null;
      }
    };
    animRef.current = requestAnimationFrame(step);
  }, []);

  useEffect(() => {
    return () => {
      if (animRef.current !== null) cancelAnimationFrame(animRef.current);
    };
  }, []);

  const fitCamera = useCallback(
    (animate = true) => {
      const { minX, maxX, minY, maxY } = layout.bounds;
      const bw = Math.max(200, maxX - minX);
      const bh = Math.max(200, maxY - minY);
      const padW = viewport.width * 0.94;
      const free = viewport.height - topInset;
      const padH = free * 0.92;
      const scale = Math.max(0.35, Math.min(1.6, Math.min(padW / bw, padH / bh)));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const target: Camera = {
        tx: viewport.width / 2 - cx * scale,
        ty: topInset + free / 2 - cy * scale,
        scale,
      };
      autoCam.current = true;
      if (animate) animateCamera(target, 520);
      else setCam(target);
    },
    [layout.bounds, viewport.width, viewport.height, topInset, animateCamera],
  );

  const initializedRef = useRef(false);
  useEffect(() => {
    if (layout.orders.length === 0) return;
    fitCamera(initializedRef.current);
    initializedRef.current = true;
  }, [style, litOnly, layout.orders.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  // 窗口或工具栏大小变了，树跟着重新放好 / The tree is fitted again when the window or the bar changes size.
  useEffect(() => {
    if (initializedRef.current && autoCam.current) fitCamera(false);
  }, [viewport.width, viewport.height, topInset]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusPoint = useCallback(
    (x: number, y: number, targetScale: number, shiftLeftForDrawer = false) => {
      autoCam.current = false;
      const centerX = shiftLeftForDrawer ? viewport.width * 0.37 : viewport.width * 0.5;
      const centerY = viewport.height * 0.5;
      animateCamera({
        tx: centerX - x * targetScale,
        ty: centerY - y * targetScale,
        scale: targetScale,
      });
    },
    [viewport.width, viewport.height, animateCamera],
  );

  const selectOrderNode = (po: PlacedOrder) => {
    setSelectedOrderSci(po.order.orderSci);
    setSelectedFamilySci(null);
    setSelectedGenusName(null);
    setFocusedSpecies(null);
    setShowUnexplored(false);
    setTraceDirection("forward");
    setTraceSeq((n) => n + 1);
    focusPoint(po.x * 1.15, po.y * 1.15, 1.38, true);
  };

  const selectFamilyNode = (pf: PlacedFamily) => {
    setSelectedOrderSci(pf.orderSci);
    setSelectedFamilySci(pf.family.familySci);
    setSelectedGenusName(null);
    setFocusedSpecies(null);
    setShowUnexplored(false);
    setTraceDirection("forward");
    setTraceSeq((n) => n + 1);
    focusPoint(pf.x + Math.cos(pf.angle) * 55, pf.y + Math.sin(pf.angle) * 55, 1.72, true);
  };

  const selectGenusNode = (pg: PlacedGenus) => {
    setSelectedGenusName((prev) => (prev === pg.genus.genus ? null : pg.genus.genus));
    setFocusedSpecies(null);
    setTraceDirection("forward");
    setTraceSeq((n) => n + 1);
    focusPoint(pg.x + Math.cos(pg.angle) * 45, pg.y + Math.sin(pg.angle) * 45, 2.05, true);
  };

  const traceToSpecies = (sp: SpeciesInfo, dir: "forward" | "reverse" = "reverse") => {
    if (sp.orderSci) setSelectedOrderSci(sp.orderSci);
    if (sp.familySci) setSelectedFamilySci(sp.familySci);
    setSelectedGenusName(null);
    setFocusedSpecies(sp);
    setTraceDirection(dir);
    setTraceSeq((n) => n + 1);
    const pf = sp.familySci ? layout.familyBySci.get(sp.familySci) : null;
    const po = sp.orderSci ? layout.orderBySci.get(sp.orderSci) : null;
    if (pf) {
      focusPoint(pf.x + Math.cos(pf.angle) * 85, pf.y + Math.sin(pf.angle) * 85, 1.92, true);
    } else if (po) {
      focusPoint(po.x, po.y, 1.45, true);
    }
  };

  const resetAll = () => {
    setSelectedOrderSci(null);
    setSelectedFamilySci(null);
    setSelectedGenusName(null);
    setFocusedSpecies(null);
    setShowUnexplored(false);
    fitCamera(true);
  };

  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    autoCam.current = false;
    if (animRef.current !== null) {
      cancelAnimationFrame(animRef.current);
      animRef.current = null;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setCam((c) => {
      const next = Math.max(0.28, Math.min(5.2, c.scale * factor));
      const ratio = next / c.scale;
      return {
        tx: mx - (mx - c.tx) * ratio,
        ty: my - (my - c.ty) * ratio,
        scale: next,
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
      ox: camRef.current.tx,
      oy: camRef.current.ty,
    };
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.sx;
    const dy = e.clientY - dragRef.current.sy;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      dragRef.current.moved = true;
      autoCam.current = false;
    }
    setCam((c) => ({ ...c, tx: dragRef.current.ox + dx, ty: dragRef.current.oy + dy }));
  };

  const onPointerUp = () => {
    dragRef.current.active = false;
  };

  const focusedPlacedSpecies = useMemo(
    () =>
      focusedSpecies
        ? bloom.species.find((s) => s.node.species.classId === focusedSpecies.classId) ?? null
        : null,
    [bloom.species, focusedSpecies],
  );
  const focusedPlacedGenus = useMemo(() => {
    if (focusedPlacedSpecies) {
      return bloom.genera.find((g) => g.genus.genus === focusedPlacedSpecies.genus) ?? null;
    }
    if (selectedGenusName) {
      return bloom.genera.find((g) => g.genus.genus === selectedGenusName) ?? null;
    }
    return null;
  }, [bloom.genera, focusedPlacedSpecies, selectedGenusName]);

  const hasSelection = selectedOrder !== null || selectedFamily !== null;
  const lineageClass = traceDirection === "reverse" ? "tree-lineage-reverse" : "tree-lineage-forward";

  // Split order families into photographed (celebrated first!) vs unexplored (collapsed by default)
  const { litOrderFamilies, unlitOrderFamilies } = useMemo(() => {
    if (!selectedOrderSci) return { litOrderFamilies: [] as FamilyNode[], unlitOrderFamilies: [] as FamilyNode[] };
    const fams = allFamilies.filter((f) => f.orderSci === selectedOrderSci);
    const lit = fams
      .filter((f) => f.masteredSpecies + f.recordOnlySpecies > 0)
      .sort((a, b) => b.masteredSpecies - a.masteredSpecies || b.recordOnlySpecies - a.recordOnlySpecies);
    const unlit = fams.filter((f) => f.masteredSpecies + f.recordOnlySpecies === 0);
    return { litOrderFamilies: lit, unlitOrderFamilies: unlit };
  }, [allFamilies, selectedOrderSci]);

  // Split family species into photographed (joyful showcase!) vs unexplored (collapsed by default)
  const { litFamilySpecies, unlitFamilySpecies } = useMemo(() => {
    const scopeGenera = selectedGenusName
      ? familyGenera.filter((g) => g.genus === selectedGenusName)
      : familyGenera;
    const lit: { genusLabel: string; node: GenusNode["species"][number] }[] = [];
    const unlit: { genusLabel: string; node: GenusNode["species"][number] }[] = [];
    for (const g of scopeGenera) {
      const gLabel = lang === "en" ? g.genus : (g.genusZh ?? g.genus);
      for (const s of g.species) {
        if (s.state !== "unlit") lit.push({ genusLabel: gLabel, node: s });
        else unlit.push({ genusLabel: gLabel, node: s });
      }
    }
    lit.sort((a, b) => (a.node.state === "mastered" ? 0 : 1) - (b.node.state === "mastered" ? 0 : 1));
    return { litFamilySpecies: lit, unlitFamilySpecies: unlit };
  }, [familyGenera, selectedGenusName, lang]);

  // Gallery photos for the currently focused species card
  const focusedPhotos = useMemo(() => {
    if (!focusedDetail) return [];
    const list: { kind: "a" | "r"; id: number; date: string; meta: string; width: number | null; height: number | null }[] = [];
    for (const a of focusedDetail.artworks) {
      list.push({
        kind: "a",
        id: a.id,
        date: formatShortDate(a.shotAt ?? a.archivedAt),
        meta: [a.camera, a.lens, a.focalMm ? `${a.focalMm}mm` : null].filter(Boolean).join(" · "),
        width: a.width,
        height: a.height,
      });
    }
    for (const r of focusedDetail.records) {
      list.push({
        kind: "r",
        id: r.id,
        date: formatShortDate(r.shotAt ?? r.recordedAt),
        meta: [r.camera, r.lens, t("atlas.badgeRecordOnly")].filter(Boolean).join(" · "),
        width: null,
        height: null,
      });
    }
    return list;
  }, [focusedDetail, t]);

  const activePhoto = focusedPhotos[activePhotoIdx] ?? focusedPhotos[0] ?? null;

  return (
    <div
      ref={containerRef}
      className="relative h-full min-h-[20rem] w-full overflow-hidden rounded-xl border border-border-color bg-bg-primary"
    >
      {/* Floating top control bar */}
      <div ref={barRef} className="pointer-events-none absolute top-3 right-3 left-3 z-20 flex flex-wrap items-center justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-border-color bg-bg-secondary/90 px-3 py-1.5 backdrop-blur-md">
          <TreePine size={ICON.md} className="text-pick" />
          {overview && (
            <span className="text-xs font-medium tabular text-text-primary">
              {t("atlas.tree.summary", {
                mastered: overview.masteredSpecies,
                recordOnly: overview.recordOnlySpecies,
                orders: overview.litOrders,
                families: overview.litFamilies,
              })}
            </span>
          )}
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-border-color bg-bg-secondary/90 p-1.5 backdrop-blur-md">
          <Button size="sm" variant="secondary" icon={Search} onClick={() => setPickerOpen(true)}>
            {t("atlas.tree.tracePlaceholder")}
          </Button>
          {regionOptions.length > 0 && (
            <select
              aria-label={t("atlas.tree.region")}
              value={region}
              onChange={(e) => onRegion(e.target.value)}
              className="h-7 max-w-[11rem] rounded-lg border border-border-color bg-bg-primary pl-2 text-xs text-text-primary"
            >
              <option value="">{t("atlas.tree.allRegions")}</option>
              {regionOptions.map(({ region: r, species }) => (
                <option key={r.code} value={r.code}>
                  {`${r.parent ? "  ↳ " : ""}${lang === "en" ? r.nameEn : r.nameZh} (${species})`}
                </option>
              ))}
            </select>
          )}
          <SegmentedControl<TreeVisualStyle>
            value={style}
            onChange={setStyle}
            options={[
              { id: "radial", label: t("atlas.tree.styleRadial") },
              { id: "canopy", label: t("atlas.tree.styleCanopy") },
            ]}
          />
          <SegmentedControl<TreeScope>
            value={scope}
            onChange={setScope}
            options={[
              { id: "all", label: t("atlas.tree.scopeAll") },
              { id: "artwork_only", label: t("atlas.tree.scopeArtworkOnly") },
            ]}
          />
          <Switch checked={litOnly} onChange={setLitOnly} label={t("atlas.tree.litOnly")} />
          <IconButton icon={Maximize2} size="sm" label={t("atlas.tree.resetView")} onClick={resetAll} />
        </div>
      </div>

      {error && (
        <div className="absolute top-16 left-3 z-30 max-w-md">
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {/* 一种都没点亮时，先指路 / Nothing lit yet: show where to start */}
      {overview && scope === "all" && !region && overview.masteredSpecies + overview.recordOnlySpecies === 0 && (
        <div className="absolute inset-x-0 bottom-6 z-20 mx-auto flex w-fit max-w-[90%] flex-wrap items-center gap-3 rounded-xl border border-accent/50 bg-bg-secondary/95 px-4 py-3 text-sm text-text-primary">
          <span>{t("atlas.batch.emptyTree")}</span>
          <Button size="sm" variant="primary" icon={TreePine} onClick={onRecordFromCull}>
            {t("atlas.batch.btn")}
          </Button>
        </div>
      )}

      {/* Full-bleed interactive SVG canvas */}
      <svg
        className="h-full w-full cursor-grab active:cursor-grabbing"
        onWheel={onWheel}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => {
          onPointerUp();
          setHoverInfo(null);
        }}
        onClick={() => {
          if (!dragRef.current.moved && hasSelection) {
            resetAll();
          }
        }}
      >
        <defs>
          <radialGradient id="atlasTreeAmbient" cx="50%" cy="50%" r="58%">
            <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.12" />
            <stop offset="55%" stopColor="var(--color-pick)" stopOpacity="0.03" />
            <stop offset="100%" stopColor="var(--color-bg-primary)" stopOpacity="0" />
          </radialGradient>
          <filter id="atlasTreeGlow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="3.6" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          {layout.families.map((pf) =>
            pf.family.covers[0] ? (
              <clipPath key={`clip-f-${pf.family.familySci}`} id={`clip-f-${pf.family.familySci}`}>
                <circle cx={pf.x} cy={pf.y} r={pf.family.masteredSpecies > 0 ? 15 : 9} />
              </clipPath>
            ) : null,
          )}
          {bloom.species.map((ps) =>
            ps.node.cover ? (
              <clipPath key={`clip-s-${ps.node.species.classId}`} id={`clip-s-${ps.node.species.classId}`}>
                <circle
                  cx={ps.x}
                  cy={ps.y}
                  r={focusedSpecies?.classId === ps.node.species.classId ? 22 : 16}
                />
              </clipPath>
            ) : null,
          )}
        </defs>

        <rect width="100%" height="100%" fill="url(#atlasTreeAmbient)" />

        <g visibility={overview ? undefined : "hidden"} transform={`translate(${cam.tx}, ${cam.ty}) scale(${cam.scale})`}>
          {style === "radial" ? (
            <g opacity={hasSelection ? 0.14 : 0.35}>
              <ellipse
                cx={0}
                cy={0}
                rx={220 * Math.max(1.0, Math.min(1.42, (viewport.width / Math.max(1, viewport.height)) * 0.82))}
                ry={220}
                fill="none"
                stroke="var(--color-border-color)"
                strokeDasharray="2 7"
              />
              <ellipse
                cx={0}
                cy={0}
                rx={430 * Math.max(1.0, Math.min(1.42, (viewport.width / Math.max(1, viewport.height)) * 0.82))}
                ry={430}
                fill="none"
                stroke="var(--color-border-color)"
                strokeDasharray="2 7"
              />
            </g>
          ) : (
            <g>
              <path
                d="M -16 140 C -11 50, -8 -40, -5 -120 L 5 -120 C 8 -40, 11 50, 16 140 Z"
                fill="var(--color-border-color)"
                opacity="0.55"
              />
              <path
                d="M 0 130 C 0 40, 0 -40, 0 -120"
                fill="none"
                stroke="var(--color-pick)"
                strokeWidth="2.6"
                opacity="0.75"
                filter="url(#atlasTreeGlow)"
              />
            </g>
          )}

          {/* Layer 1: Base Order & Family branches — unlit branches whisper quietly in the background */}
          <g>
            {layout.orders.map((po) => {
              const lit = po.order.masteredSpecies > 0;
              const rec = !lit && po.order.recordOnlySpecies > 0;
              const isSelected = selectedOrderSci === po.order.orderSci;
              const dimmed = hasSelection && !isSelected;
              return (
                <path
                  key={`bo-${po.order.orderSci}`}
                  d={po.pathFromRoot}
                  fill="none"
                  stroke={
                    isSelected
                      ? "var(--color-accent)"
                      : lit
                        ? "var(--color-pick)"
                        : rec
                          ? "var(--color-warning)"
                          : "var(--color-text-tertiary)"
                  }
                  strokeWidth={isSelected ? 3.4 : lit ? 2.5 : rec ? 1.6 : 0.65}
                  opacity={dimmed ? 0.05 : lit || isSelected ? 0.94 : rec ? 0.72 : 0.09}
                  filter={lit || isSelected ? "url(#atlasTreeGlow)" : undefined}
                />
              );
            })}

            {layout.families.map((pf) => {
              const lit = pf.family.masteredSpecies > 0;
              const rec = !lit && pf.family.recordOnlySpecies > 0;
              const inOrder = selectedOrderSci === pf.orderSci;
              const isFam = selectedFamilySci === pf.family.familySci;
              const dimmed = hasSelection && !inOrder && !isFam;
              return (
                <path
                  key={`bf-${pf.family.familySci}`}
                  d={pf.pathFromOrder}
                  fill="none"
                  stroke={
                    isFam
                      ? "var(--color-accent)"
                      : lit
                        ? "var(--color-pick)"
                        : rec
                          ? "var(--color-warning)"
                          : "var(--color-text-tertiary)"
                  }
                  strokeWidth={isFam ? 3.0 : lit ? 2.0 : rec ? 1.3 : 0.5}
                  opacity={dimmed ? 0.04 : isFam || lit ? 0.9 : rec ? 0.68 : inOrder ? 0.16 : 0.07}
                  filter={lit || isFam ? "url(#atlasTreeGlow)" : undefined}
                />
              );
            })}
          </g>

          {/* Layer 2: Dynamic bloom of Genera (clickable!) & Species around selected Family */}
          {selectedFamily && bloom.genera.length > 0 && (
            <g key={`bloom-${selectedFamily.family.familySci}-${selectedGenusName ?? "all"}`} className="tree-bloom">
              {bloom.genera.map((pg) => {
                const lit = pg.genus.masteredSpecies > 0;
                const rec = !lit && pg.genus.recordOnlySpecies > 0;
                const isFocused = focusedPlacedGenus?.genus.genus === pg.genus.genus;
                return (
                  <g
                    key={`bg-${pg.genus.genus}`}
                    className="cursor-pointer"
                    onClick={(e) => {
                      e.stopPropagation();
                      selectGenusNode(pg);
                    }}
                  >
                    <path
                      d={pg.pathFromFamily}
                      fill="none"
                      stroke={
                        isFocused
                          ? "var(--color-info)"
                          : lit
                            ? "var(--color-pick)"
                            : rec
                              ? "var(--color-warning)"
                              : "var(--color-text-tertiary)"
                      }
                      strokeWidth={isFocused ? 2.6 : lit ? 1.8 : 0.65}
                      opacity={isFocused || lit ? 0.92 : rec ? 0.65 : 0.15}
                    />
                    <circle
                      cx={pg.x}
                      cy={pg.y}
                      r={isFocused ? 6.5 : lit ? 5 : 2.8}
                      fill={
                        isFocused
                          ? "var(--color-info)"
                          : lit
                            ? "var(--color-pick)"
                            : rec
                              ? "var(--color-warning)"
                              : "var(--color-bg-secondary)"
                      }
                      stroke={isFocused || lit ? "var(--color-text-primary)" : "var(--color-text-tertiary)"}
                      strokeWidth="0.9"
                      opacity={isFocused || lit || rec ? 1 : 0.3}
                    />
                    {(isFocused || lit || rec || selectedGenusName !== null) && (
                      <text
                        x={pg.x}
                        y={pg.y - 9}
                        textAnchor="middle"
                        fill={isFocused || lit ? "var(--color-text-primary)" : "var(--color-text-tertiary)"}
                        fontSize="8.8"
                        fontWeight={isFocused || lit ? "600" : "400"}
                      >
                        {lang === "en" ? pg.genus.genus : (pg.genus.genusZh ?? pg.genus.genus)}
                      </text>
                    )}
                  </g>
                );
              })}

              {bloom.species.map((ps) => {
                const isFocused = focusedSpecies?.classId === ps.node.species.classId;
                const lit = ps.node.state === "mastered";
                const rec = ps.node.state === "record_only";
                const unlit = ps.node.state === "unlit";
                const r = isFocused ? 22 : lit ? 16 : rec ? 12 : 3.2;
                const deg = (ps.angle * 180) / Math.PI;
                const flip = deg > 90 || deg < -90;
                const labelX = ps.x + Math.cos(ps.angle) * (r + 8);
                const labelY = ps.y + Math.sin(ps.angle) * (r + 8);
                const showSpLabel = isFocused || lit || rec || selectedGenusName !== null;

                return (
                  <g
                    key={`bs-${ps.node.species.classId}`}
                    className="cursor-pointer"
                    opacity={unlit && !isFocused ? 0.24 : 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isFocused) {
                        onSpecies(ps.node.species.classId);
                      } else {
                        traceToSpecies(ps.node.species, "reverse");
                      }
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onSpecies(ps.node.species.classId);
                    }}
                    onMouseEnter={(e) =>
                      setHoverInfo({
                        title: speciesName(ps.node.species, lang),
                        subtitle:
                          ps.node.state === "mastered"
                            ? t("atlas.opening.artworks", { count: ps.node.artworkCount })
                            : ps.node.state === "record_only"
                              ? t("atlas.badgeRecordOnly")
                              : t("atlas.tree.unlit"),
                        x: e.clientX,
                        y: e.clientY,
                      })
                    }
                    onMouseLeave={() => setHoverInfo(null)}
                  >
                    <path
                      d={ps.pathFromGenus}
                      fill="none"
                      stroke={
                        isFocused
                          ? "var(--color-info)"
                          : lit
                            ? "var(--color-pick)"
                            : rec
                              ? "var(--color-warning)"
                              : "var(--color-text-tertiary)"
                      }
                      strokeWidth={isFocused ? 2.4 : lit ? 1.7 : 0.6}
                      opacity={isFocused || lit ? 0.92 : rec ? 0.7 : 0.18}
                    />
                    <circle
                      cx={ps.x}
                      cy={ps.y}
                      r={r + 1.8}
                      fill="var(--color-bg-secondary)"
                      stroke={
                        isFocused
                          ? "var(--color-info)"
                          : lit
                            ? "var(--color-pick)"
                            : rec
                              ? "var(--color-warning)"
                              : "var(--color-text-tertiary)"
                      }
                      strokeWidth={isFocused ? 2.6 : lit ? 2 : 0.9}
                      strokeDasharray={rec ? "2 2" : undefined}
                      filter={isFocused || lit ? "url(#atlasTreeGlow)" : undefined}
                    />
                    {ps.node.cover && (
                      <image
                        href={atlasThumbUrl(ps.node.cover.kind, ps.node.cover.id, "s")}
                        x={ps.x - r}
                        y={ps.y - r}
                        width={r * 2}
                        height={r * 2}
                        preserveAspectRatio="xMidYMid slice"
                        clipPath={`url(#clip-s-${ps.node.species.classId})`}
                      />
                    )}
                    {showSpLabel && (
                      <text
                        x={labelX}
                        y={labelY}
                        fill={
                          isFocused || lit
                            ? "var(--color-text-primary)"
                            : rec
                              ? "var(--color-warning)"
                              : "var(--color-text-tertiary)"
                        }
                        fontSize={isFocused ? "11" : lit ? "9.8" : "8.2"}
                        fontWeight={isFocused || lit ? "600" : "400"}
                        dominantBaseline="central"
                        textAnchor={flip ? "end" : "start"}
                        transform={`rotate(${flip ? deg + 180 : deg} ${labelX} ${labelY})`}
                      >
                        {speciesName(ps.node.species, lang)}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          )}

          {/* Layer 3: Animated glowing lineage trace overlay */}
          {selectedOrder && (
            <g key={`trace-${traceSeq}`} pointerEvents="none">
              <path
                d={selectedOrder.pathFromRoot}
                pathLength={1}
                fill="none"
                stroke="var(--color-info)"
                strokeWidth="3.8"
                strokeLinecap="round"
                filter="url(#atlasTreeGlow)"
                className={lineageClass}
              />
              {selectedFamily && (
                <path
                  d={selectedFamily.pathFromOrder}
                  pathLength={1}
                  fill="none"
                  stroke="var(--color-info)"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  filter="url(#atlasTreeGlow)"
                  className={lineageClass}
                />
              )}
              {focusedPlacedGenus && (
                <path
                  d={focusedPlacedGenus.pathFromFamily}
                  pathLength={1}
                  fill="none"
                  stroke="var(--color-info)"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  filter="url(#atlasTreeGlow)"
                  className={lineageClass}
                />
              )}
              {focusedPlacedSpecies && (
                <path
                  d={focusedPlacedSpecies.pathFromGenus}
                  pathLength={1}
                  fill="none"
                  stroke="var(--color-info)"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                  filter="url(#atlasTreeGlow)"
                  className={lineageClass}
                />
              )}
            </g>
          )}

          {/* Layer 4: Family nodes — photographed families shine big with circular bird portraits; unlit fade into gentle stars */}
          <g>
            {layout.families.map((pf) => {
              const lit = pf.family.masteredSpecies > 0;
              const rec = !lit && pf.family.recordOnlySpecies > 0;
              const inOrder = selectedOrderSci === pf.orderSci;
              const isFam = selectedFamilySci === pf.family.familySci;
              const dimmed = hasSelection && !inOrder && !isFam;
              const r = isFam ? 16 : lit ? 15 : rec ? 9 : 2.1;
              const cover = pf.family.covers[0];
              // Only show family labels on photographed / selected families so unlit labels never clutter the joy
              const showLabel = isFam || lit || rec;
              const deg = (pf.angle * 180) / Math.PI;
              const flip = style === "radial" && (deg > 90 || deg < -90);
              const labelDist = r + 9;
              const lx = pf.x + Math.cos(pf.angle) * labelDist;
              const ly = style === "canopy" ? pf.y - r - 7 : pf.y + Math.sin(pf.angle) * labelDist;

              return (
                <g
                  key={`nf-${pf.family.familySci}`}
                  className="cursor-pointer"
                  opacity={dimmed ? 0.08 : lit || rec || isFam ? 1 : inOrder ? 0.34 : 0.16}
                  onClick={(e) => {
                    e.stopPropagation();
                    selectFamilyNode(pf);
                  }}
                  onMouseEnter={(e) =>
                    setHoverInfo({
                      title: familyDisplayName(
                        pf.family.familySci,
                        pf.family.familyEn,
                        pf.family.familyZh,
                        lang,
                      ),
                      subtitle:
                        lit || rec
                          ? `${t("atlas.tree.litInFamily", { count: pf.family.masteredSpecies + pf.family.recordOnlySpecies })} · ${pf.family.familySci}`
                          : pf.family.familySci,
                      x: e.clientX,
                      y: e.clientY,
                    })
                  }
                  onMouseLeave={() => setHoverInfo(null)}
                >
                  <circle
                    cx={pf.x}
                    cy={pf.y}
                    r={r + 1.6}
                    fill={lit ? "var(--color-bg-secondary)" : rec ? "var(--color-warning)" : "var(--color-text-tertiary)"}
                    stroke={
                      isFam
                        ? "var(--color-info)"
                        : lit
                          ? "var(--color-pick)"
                          : rec
                            ? "var(--color-warning)"
                            : "none"
                    }
                    strokeWidth={isFam ? 2.6 : lit ? 2.1 : 1}
                    filter={isFam || lit ? "url(#atlasTreeGlow)" : undefined}
                  />
                  {cover && (lit || rec) && (
                    <image
                      href={atlasThumbUrl(cover.kind, cover.id, "s")}
                      x={pf.x - (lit ? 15 : 9)}
                      y={pf.y - (lit ? 15 : 9)}
                      width={(lit ? 15 : 9) * 2}
                      height={(lit ? 15 : 9) * 2}
                      preserveAspectRatio="xMidYMid slice"
                      clipPath={`url(#clip-f-${pf.family.familySci})`}
                    />
                  )}
                  {showLabel && !selectedFamily && (
                    <text
                      x={style === "canopy" ? pf.x : lx}
                      y={ly}
                      fill={isFam || lit ? "var(--color-text-primary)" : "var(--color-warning)"}
                      fontSize={isFam || lit ? "11" : "9.5"}
                      fontWeight="600"
                      dominantBaseline="central"
                      textAnchor={style === "canopy" ? "middle" : flip ? "end" : "start"}
                      transform={
                        style === "radial"
                          ? `rotate(${flip ? deg + 180 : deg} ${lx} ${ly})`
                          : undefined
                      }
                    >
                      {familyDisplayName(pf.family.familySci, pf.family.familyEn, pf.family.familyZh, lang)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>

          {/* Layer 5: Order nodes — photographed orders glow warmly; unlit orders stay whisper-quiet */}
          <g>
            {layout.orders.map((po) => {
              const lit = po.order.masteredSpecies > 0;
              const rec = !lit && po.order.recordOnlySpecies > 0;
              const isSelected = selectedOrderSci === po.order.orderSci;
              const dimmed = hasSelection && !isSelected;
              const r = isSelected ? 10.5 : lit ? 8.5 : rec ? 6 : 2.8;
              return (
                <g
                  key={`no-${po.order.orderSci}`}
                  className="cursor-pointer"
                  opacity={dimmed ? 0.1 : lit || rec || isSelected ? 1 : 0.24}
                  onClick={(e) => {
                    e.stopPropagation();
                    selectOrderNode(po);
                  }}
                  onMouseEnter={(e) =>
                    setHoverInfo({
                      title: orderDisplayName(po.order.orderSci, po.order.orderZh, lang),
                      subtitle:
                        lit || rec
                          ? `${t("atlas.tree.litInFamily", { count: po.order.masteredSpecies + po.order.recordOnlySpecies })} · ${po.order.orderSci}`
                          : po.order.orderSci,
                      x: e.clientX,
                      y: e.clientY,
                    })
                  }
                  onMouseLeave={() => setHoverInfo(null)}
                >
                  <circle
                    cx={po.x}
                    cy={po.y}
                    r={r}
                    fill={
                      isSelected
                        ? "var(--color-info)"
                        : lit
                          ? "var(--color-pick)"
                          : rec
                            ? "var(--color-warning)"
                            : "var(--color-text-tertiary)"
                    }
                    stroke={isSelected || lit ? "var(--color-text-primary)" : "none"}
                    strokeWidth={isSelected ? 2 : 1.3}
                    filter={isSelected || lit ? "url(#atlasTreeGlow)" : undefined}
                  />
                  {(isSelected || lit || rec) && (
                    <text
                      x={po.x}
                      y={po.y - r - 6}
                      textAnchor="middle"
                      fill="var(--color-text-primary)"
                      fontSize={isSelected ? "12" : "10.5"}
                      fontWeight="600"
                    >
                      {orderDisplayName(po.order.orderSci, po.order.orderZh, lang)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>

          {/* Central Root Core: Aves */}
          <g
            className="cursor-pointer"
            transform={`translate(0, ${style === "canopy" ? -120 : 0})`}
            onClick={(e) => {
              e.stopPropagation();
              resetAll();
            }}
          >
            <circle
              r={28}
              fill="var(--color-bg-secondary)"
              stroke="var(--color-accent)"
              strokeWidth="2.2"
              filter="url(#atlasTreeGlow)"
            />
            <text
              textAnchor="middle"
              dy="4"
              fill="var(--color-text-primary)"
              fontSize="13"
              fontWeight="700"
            >
              {t("atlas.tree.rootLabel")}
            </text>
          </g>
        </g>
      </svg>

      {/* Bottom lineage breadcrumb capsule + reverse trace button */}
      <div className="pointer-events-none absolute right-3 bottom-3 left-3 z-20 flex flex-wrap items-end justify-between gap-2">
        <div className="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border border-border-color bg-bg-secondary/90 px-3 py-2 text-xs backdrop-blur-md">
          {!hasSelection ? (
            <span className="text-text-secondary">{t("atlas.tree.clickOrderHint")}</span>
          ) : (
            <>
              <button
                type="button"
                onClick={resetAll}
                className="rounded px-1.5 py-0.5 text-text-secondary hover:bg-bg-tertiary hover:text-text-primary"
              >
                {t("atlas.tree.rootLabel")}
              </button>
              {selectedOrder && (
                <>
                  <ChevronRight size={ICON.xs} className="text-text-tertiary" />
                  <button
                    type="button"
                    onClick={() => selectOrderNode(selectedOrder)}
                    className={clsx(
                      "rounded px-1.5 py-0.5 hover:bg-bg-tertiary",
                      !selectedFamily ? "font-semibold text-accent" : "text-text-secondary",
                    )}
                  >
                    {orderDisplayName(selectedOrder.order.orderSci, selectedOrder.order.orderZh, lang)}
                  </button>
                </>
              )}
              {selectedFamily && (
                <>
                  <ChevronRight size={ICON.xs} className="text-text-tertiary" />
                  <button
                    type="button"
                    onClick={() => selectFamilyNode(selectedFamily)}
                    className={clsx(
                      "rounded px-1.5 py-0.5 hover:bg-bg-tertiary",
                      !selectedGenusName && !focusedSpecies ? "font-semibold text-accent" : "text-text-secondary",
                    )}
                  >
                    {familyDisplayName(
                      selectedFamily.family.familySci,
                      selectedFamily.family.familyEn,
                      selectedFamily.family.familyZh,
                      lang,
                    )}
                  </button>
                </>
              )}
              {selectedGenusName && !focusedSpecies && (
                <>
                  <ChevronRight size={ICON.xs} className="text-text-tertiary" />
                  <span className="font-semibold text-accent">{selectedGenusName}</span>
                </>
              )}
              {focusedSpecies && (
                <>
                  {focusedSpecies.genus && (
                    <>
                      <ChevronRight size={ICON.xs} className="text-text-tertiary" />
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedGenusName(focusedSpecies.genus);
                          setFocusedSpecies(null);
                        }}
                        className="rounded px-1 py-0.5 text-text-secondary hover:bg-bg-tertiary"
                      >
                        {lang === "en" ? focusedSpecies.genus : (focusedSpecies.genusZh ?? focusedSpecies.genus)}
                      </button>
                    </>
                  )}
                  <ChevronRight size={ICON.xs} className="text-text-tertiary" />
                  <span className="font-semibold text-info">{speciesName(focusedSpecies, lang)}</span>
                </>
              )}
              <Button
                size="sm"
                variant="ghost"
                icon={RotateCcw}
                onClick={() => {
                  setTraceDirection("reverse");
                  setTraceSeq((n) => n + 1);
                }}
              >
                {t("atlas.tree.traceReverse")}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Right glassmorphic inspector drawer: showcases photographed works first & collapses unlit gracefully */}
      {(selectedOrder || selectedFamily) && (
        <aside className="absolute top-16 right-3 bottom-16 z-20 flex w-[23rem] max-w-[88vw] flex-col gap-2.5 overflow-hidden rounded-xl border border-border-color bg-bg-secondary/92 p-3.5 shadow-2xl backdrop-blur-md">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="truncate text-base font-semibold text-text-primary">
                {selectedFamily
                  ? familyDisplayName(
                      selectedFamily.family.familySci,
                      selectedFamily.family.familyEn,
                      selectedFamily.family.familyZh,
                      lang,
                    )
                  : orderDisplayName(selectedOrder!.order.orderSci, selectedOrder!.order.orderZh, lang)}
              </h3>
              <p className="truncate text-xs text-text-tertiary">
                {selectedFamily
                  ? `${selectedFamily.family.familySci} · ${t("atlas.tree.litInFamily", {
                      count: selectedFamily.family.masteredSpecies + selectedFamily.family.recordOnlySpecies,
                    })}`
                  : `${selectedOrder!.order.orderSci} · ${t("atlas.tree.litInFamily", {
                      count: selectedOrder!.order.masteredSpecies + selectedOrder!.order.recordOnlySpecies,
                    })}`}
              </p>
            </div>
            <IconButton icon={X} size="sm" label={t("atlas.close")} onClick={resetAll} />
          </div>

          {/* Inline photo showcase when a species is clicked on the tree! */}
          {focusedSpecies && (
            <div className="flex flex-col gap-2 rounded-lg border border-pick/40 bg-bg-primary/80 p-2.5">
              {activePhoto && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxUrl(atlasThumbUrl(activePhoto.kind, activePhoto.id, activePhoto.kind === "a" ? "l" : "s"))
                  }
                  title={t("atlas.tree.clickPhotoZoom")}
                  className="group relative aspect-[4/3] w-full overflow-hidden rounded-md bg-bg-secondary"
                >
                  <img
                    src={atlasThumbUrl(activePhoto.kind, activePhoto.id, "m")}
                    alt={speciesName(focusedSpecies, lang)}
                    className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
                  />
                  {activePhoto.kind === "r" ? (
                    <span className="absolute top-1.5 left-1.5 rounded bg-warning px-1.5 py-0.5 text-xs font-medium text-bg-primary">
                      {t("atlas.badgeRecordOnly")}
                    </span>
                  ) : classifyQuality(activePhoto.width, activePhoto.height) === "hd" ? (
                    <span
                      title={t("atlas.quality.hdTooltip")}
                      className="absolute top-1.5 left-1.5 rounded bg-pick/90 px-1.5 py-0.5 text-xs font-semibold tracking-wide text-white"
                    >
                      {t("atlas.quality.hdBadge")}
                    </span>
                  ) : classifyQuality(activePhoto.width, activePhoto.height) === "web_only" ? (
                    <span
                      title={t("atlas.quality.webOnlyTooltip")}
                      className="absolute top-1.5 left-1.5 rounded bg-warning/90 px-1.5 py-0.5 text-xs font-medium text-white"
                    >
                      {t("atlas.quality.webOnlyBadge")}
                    </span>
                  ) : null}
                </button>
              )}

              {focusedPhotos.length > 1 && (
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {focusedPhotos.map((p, i) => (
                    <button
                      key={`${p.kind}-${p.id}`}
                      type="button"
                      onClick={() => setActivePhotoIdx(i)}
                      className={clsx(
                        "h-10 w-12 shrink-0 overflow-hidden rounded border",
                        i === activePhotoIdx ? "border-accent" : "border-transparent opacity-70 hover:opacity-100",
                      )}
                    >
                      <img src={atlasThumbUrl(p.kind, p.id, "s")} alt="" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1 text-sm font-semibold text-text-primary">
                    <Sparkles size={ICON.xs} className="shrink-0 text-pick" />
                    <span className="truncate">{speciesName(focusedSpecies, lang)}</span>
                  </div>
                  <div className="truncate text-xs text-text-tertiary">
                    {activePhoto
                      ? [activePhoto.date, activePhoto.meta].filter(Boolean).join(" · ")
                      : focusedSpecies.sci}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  icon={ExternalLink}
                  onClick={() => onSpecies(focusedSpecies.classId)}
                >
                  {t("atlas.tree.openSpeciesDetail")}
                </Button>
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto pr-1">
            {!selectedFamily ? (
              <div className="flex flex-col gap-1.5">
                {litOrderFamilies.map((f) => {
                  const lit = f.masteredSpecies + f.recordOnlySpecies;
                  const pf = layout.familyBySci.get(f.familySci);
                  return (
                    <button
                      key={f.familySci}
                      type="button"
                      onClick={() => pf && selectFamilyNode(pf)}
                      className="flex items-center gap-2.5 rounded-lg border border-pick/40 bg-pick/5 p-2 text-left transition-colors hover:border-accent"
                    >
                      <div className="h-10 w-12 shrink-0 overflow-hidden rounded-md bg-bg-primary">
                        {f.covers[0] && (
                          <img
                            src={atlasThumbUrl(f.covers[0].kind, f.covers[0].id, "s")}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-text-primary">
                          {familyDisplayName(f.familySci, f.familyEn, f.familyZh, lang)}
                        </div>
                        <div className="truncate text-xs text-text-tertiary">{f.familySci}</div>
                      </div>
                      <span className="text-xs font-semibold tabular text-pick">{lit}</span>
                    </button>
                  );
                })}

                {unlitOrderFamilies.length > 0 && (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => setShowUnexplored((v) => !v)}
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-text-tertiary hover:bg-bg-primary/60 hover:text-text-secondary"
                    >
                      {showUnexplored ? <ChevronDown size={ICON.xs} /> : <ChevronRight size={ICON.xs} />}
                      <span>{t("atlas.tree.unexploredFamilies", { count: unlitOrderFamilies.length })}</span>
                    </button>
                    {showUnexplored && (
                      <div className="mt-1 flex flex-col gap-1">
                        {unlitOrderFamilies.map((f) => {
                          const pf = layout.familyBySci.get(f.familySci);
                          return (
                            <button
                              key={f.familySci}
                              type="button"
                              onClick={() => pf && selectFamilyNode(pf)}
                              className="flex items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs text-text-tertiary hover:bg-bg-primary/60 hover:text-text-secondary"
                            >
                              <span className="truncate">
                                {familyDisplayName(f.familySci, f.familyEn, f.familyZh, lang)}
                              </span>
                              <span className="shrink-0 tabular">{f.totalSpecies}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                {litFamilySpecies.map(({ genusLabel, node: sp }) => (
                  <div
                    key={sp.species.classId}
                    className={clsx(
                      "flex items-center gap-2 rounded-lg border p-1.5 transition-colors",
                      focusedSpecies?.classId === sp.species.classId
                        ? "border-info bg-info/10"
                        : sp.state === "mastered"
                          ? "border-pick/40 bg-pick/5"
                          : "border-dashed border-warning/60 bg-warning/5",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => traceToSpecies(sp.species, "reverse")}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <div className="h-10 w-12 shrink-0 overflow-hidden rounded bg-bg-primary">
                        {sp.cover && (
                          <img
                            src={atlasThumbUrl(sp.cover.kind, sp.cover.id, "s")}
                            alt=""
                            className="h-full w-full object-cover"
                          />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-semibold text-text-primary">
                          {speciesName(sp.species, lang)}
                        </div>
                        <div className="truncate text-xs text-text-tertiary">{genusLabel}</div>
                      </div>
                    </button>
                    <IconButton
                      size="sm"
                      icon={ExternalLink}
                      label={t("atlas.tree.openSpeciesDetail")}
                      onClick={() => onSpecies(sp.species.classId)}
                    />
                  </div>
                ))}

                {unlitFamilySpecies.length > 0 && (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => setShowUnexplored((v) => !v)}
                      className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-text-tertiary hover:bg-bg-primary/60 hover:text-text-secondary"
                    >
                      {showUnexplored ? <ChevronDown size={ICON.xs} /> : <ChevronRight size={ICON.xs} />}
                      <span>{t("atlas.tree.unexploredSpecies", { count: unlitFamilySpecies.length })}</span>
                    </button>
                    {showUnexplored && (
                      <div className="mt-1 flex flex-col gap-1">
                        {unlitFamilySpecies.map(({ genusLabel, node: sp }) => (
                          <button
                            key={sp.species.classId}
                            type="button"
                            onClick={() => traceToSpecies(sp.species, "reverse")}
                            className="flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs text-text-tertiary hover:bg-bg-primary/60 hover:text-text-secondary"
                          >
                            <span className="truncate">{speciesName(sp.species, lang)}</span>
                            <span className="shrink-0 truncate text-text-tertiary/70">{genusLabel}</span>
                          </button>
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

      {/* Fullscreen lightbox for enjoying artworks right inside Tree of Life */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-6"
          onClick={() => setLightboxUrl(null)}
        >
          <img src={lightboxUrl} alt="" className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
        </div>
      )}

      {hoverInfo && (
        <div
          className="pointer-events-none fixed z-50 rounded-lg border border-border-color bg-bg-secondary/95 px-2.5 py-1.5 text-xs shadow-xl backdrop-blur-md"
          style={{
            left: Math.min(window.innerWidth - 220, hoverInfo.x + 14),
            top: Math.min(window.innerHeight - 70, hoverInfo.y + 14),
          }}
        >
          <div className="font-semibold text-text-primary">{hoverInfo.title}</div>
          <div className="text-text-secondary">{hoverInfo.subtitle}</div>
        </div>
      )}

      <SpeciesPicker
        open={pickerOpen}
        onPick={(sp) => {
          setPickerOpen(false);
          if (litOnly) setLitOnly(false);
          traceToSpecies(sp, "reverse");
        }}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );
}
