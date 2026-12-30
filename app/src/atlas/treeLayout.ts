import type { FamilyNode, GenusNode, OrderNode, TreeSpeciesNode } from "./atlasApi";

export type TreeVisualStyle = "radial" | "canopy";

export interface Point {
  x: number;
  y: number;
}

export interface PlacedOrder {
  order: OrderNode;
  x: number;
  y: number;
  angle: number;
  pathFromRoot: string;
}

export interface PlacedFamily {
  family: FamilyNode;
  orderSci: string;
  x: number;
  y: number;
  angle: number;
  pathFromOrder: string;
}

export interface PlacedGenus {
  genus: GenusNode;
  x: number;
  y: number;
  angle: number;
  pathFromFamily: string;
}

export interface PlacedSpecies {
  node: TreeSpeciesNode;
  genus: string;
  x: number;
  y: number;
  angle: number;
  pathFromGenus: string;
}

export interface TreeLayoutResult {
  root: Point;
  orders: PlacedOrder[];
  families: PlacedFamily[];
  orderBySci: Map<string, PlacedOrder>;
  familyBySci: Map<string, PlacedFamily>;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

/**
 * Builds the widescreen-aware Radial Constellation or Organic Canopy layout
 * for all IOC orders and families.
 */
export function buildTreeLayout(
  orders: readonly OrderNode[],
  families: readonly FamilyNode[],
  style: TreeVisualStyle,
  aspectRatio: number,
): TreeLayoutResult {
  const famByOrder = new Map<string, FamilyNode[]>();
  for (const f of families) {
    const arr = famByOrder.get(f.orderSci);
    if (arr) arr.push(f);
    else famByOrder.set(f.orderSci, [f]);
  }

  const placedOrders: PlacedOrder[] = [];
  const placedFamilies: PlacedFamily[] = [];
  const orderBySci = new Map<string, PlacedOrder>();
  const familyBySci = new Map<string, PlacedFamily>();

  let minX = -100,
    maxX = 100,
    minY = -100,
    maxY = 100;
  const track = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  if (style === "radial") {
    const stretchX = Math.max(1.0, Math.min(1.42, aspectRatio * 0.82));
    const rOrder = 220;
    const rFam = 430;
    const root: Point = { x: 0, y: 0 };

    const totalWeight = orders.reduce((sum, o) => sum + Math.max(1, famByOrder.get(o.orderSci)?.length ?? 0), 0) || 1;
    let cursor = 0;

    for (const o of orders) {
      const fams = famByOrder.get(o.orderSci) ?? [];
      const span = Math.max(1, fams.length);
      const startA = (cursor / totalWeight) * Math.PI * 2 - Math.PI / 2;
      const endA = ((cursor + span) / totalWeight) * Math.PI * 2 - Math.PI / 2;
      const midA = (startA + endA) / 2;

      const ox = Math.cos(midA) * rOrder * stretchX;
      const oy = Math.sin(midA) * rOrder;
      const c1x = Math.cos(midA) * (rOrder * 0.48) * stretchX;
      const c1y = Math.sin(midA) * (rOrder * 0.48);
      const po: PlacedOrder = {
        order: o,
        x: ox,
        y: oy,
        angle: midA,
        pathFromRoot: `M 0 0 Q ${c1x.toFixed(1)} ${c1y.toFixed(1)} ${ox.toFixed(1)} ${oy.toFixed(1)}`,
      };
      placedOrders.push(po);
      orderBySci.set(o.orderSci, po);
      track(ox, oy);

      fams.forEach((f, i) => {
        const fa = ((cursor + i + 0.5) / totalWeight) * Math.PI * 2 - Math.PI / 2;
        const lit = f.masteredSpecies + f.recordOnlySpecies > 0;
        const r = lit ? rFam + 22 : rFam;
        const fx = Math.cos(fa) * r * stretchX;
        const fy = Math.sin(fa) * r;
        const cp1x = Math.cos(midA) * (rOrder + 85) * stretchX;
        const cp1y = Math.sin(midA) * (rOrder + 85);
        const cp2x = Math.cos(fa) * (r - 85) * stretchX;
        const cp2y = Math.sin(fa) * (r - 85);

        const pf: PlacedFamily = {
          family: f,
          orderSci: o.orderSci,
          x: fx,
          y: fy,
          angle: fa,
          pathFromOrder: `M ${ox.toFixed(1)} ${oy.toFixed(1)} C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${fx.toFixed(1)} ${fy.toFixed(1)}`,
        };
        placedFamilies.push(pf);
        familyBySci.set(f.familySci, pf);
        track(fx, fy);
      });

      cursor += span;
    }

    return {
      root,
      orders: placedOrders,
      families: placedFamilies,
      orderBySci,
      familyBySci,
      bounds: { minX: minX - 110, maxX: maxX + 110, minY: minY - 90, maxY: maxY + 90 },
    };
  }

  // Organic Canopy (OneZoom-inspired natural spreading tree filling widescreen)
  const stretchX = Math.max(1.05, Math.min(1.48, aspectRatio * 0.85));
  const root: Point = { x: 0, y: 120 };
  const crownBaseY = -120;
  track(0, 220);

  const n = orders.length;
  orders.forEach((o, i) => {
    const fams = famByOrder.get(o.orderSci) ?? [];
    const t = n <= 1 ? 0.5 : i / (n - 1);
    const angle = -Math.PI * 0.90 + t * (Math.PI * 0.80);
    const len = 210 + Math.sin(t * Math.PI) * 145 + Math.min(70, fams.length * 2.5);
    const ox = Math.cos(angle) * len * stretchX;
    const oy = crownBaseY + Math.sin(angle) * len;
    const cx = Math.cos(angle) * len * 0.50 * stretchX;
    const cy = crownBaseY + Math.sin(angle) * len * 0.34 - 24;

    const po: PlacedOrder = {
      order: o,
      x: ox,
      y: oy,
      angle,
      pathFromRoot: `M 0 ${crownBaseY} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${ox.toFixed(1)} ${oy.toFixed(1)}`,
    };
    placedOrders.push(po);
    orderBySci.set(o.orderSci, po);
    track(ox, oy);

    const fCount = fams.length;
    fams.forEach((f, fi) => {
      const ft = fCount <= 1 ? 0.5 : fi / (fCount - 1);
      const spread = Math.min(1.2, 0.28 + fCount * 0.055);
      const fa = angle + (ft - 0.5) * spread;
      const lit = f.masteredSpecies + f.recordOnlySpecies > 0;
      const flen = 62 + (fi % 3) * 28 + (lit ? 30 : 0);
      const fx = ox + Math.cos(fa) * flen * stretchX * 0.85;
      const fy = oy + Math.sin(fa) * flen;
      const mx = (ox + fx) / 2;
      const my = (oy + fy) / 2 - 10;

      const pf: PlacedFamily = {
        family: f,
        orderSci: o.orderSci,
        x: fx,
        y: fy,
        angle: fa,
        pathFromOrder: `M ${ox.toFixed(1)} ${oy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${fx.toFixed(1)} ${fy.toFixed(1)}`,
      };
      placedFamilies.push(pf);
      familyBySci.set(f.familySci, pf);
      track(fx, fy);
    });
  });

  return {
    root,
    orders: placedOrders,
    families: placedFamilies,
    orderBySci,
    familyBySci,
    bounds: { minX: minX - 110, maxX: maxX + 110, minY: minY - 90, maxY: maxY + 80 },
  };
}

/**
 * Blooms genera and species outward around a selected family node.
 * Joyful-first rule:
 * - When a specific genus is clicked (`selectedGenus`), expand that genus's full species fan.
 * - Otherwise, showcase ALL photographed species prominently, and keep only a subtle whisper
 *   of unlit species so the photographer celebrates what they have captured rather than
 *   feeling overwhelmed by empty placeholders.
 */
export function buildFamilyBloom(
  family: PlacedFamily,
  genera: readonly GenusNode[],
  litOnly: boolean,
  focusSpeciesId: number | null,
  selectedGenus: string | null = null,
): { genera: PlacedGenus[]; species: PlacedSpecies[] } {
  const sourceGenera = selectedGenus
    ? genera.filter((g) => g.genus === selectedGenus)
    : genera;

  // Sort lit genera to the center/front so photographed birds are showcased first.
  const orderedGenera = [...sourceGenera].sort((a, b) => {
    const la = a.masteredSpecies * 10 + a.recordOnlySpecies;
    const lb = b.masteredSpecies * 10 + b.recordOnlySpecies;
    if (la !== lb) return lb - la;
    return a.sortKey - b.sortKey;
  });

  const hasAnyLit = orderedGenera.some((g) => g.masteredSpecies + g.recordOnlySpecies > 0);
  const MAX_CANVAS_SPECIES = selectedGenus ? 40 : 32;
  const MAX_UNLIT_COMPANIONS = selectedGenus ? 24 : hasAnyLit ? 8 : 16;

  const visibleGenera: GenusNode[] = [];
  let totalBudget = MAX_CANVAS_SPECIES;
  let unlitBudget = MAX_UNLIT_COMPANIONS;

  for (const g of orderedGenera) {
    if (totalBudget <= 0) break;
    const picked: TreeSpeciesNode[] = [];
    for (const s of g.species) {
      if (totalBudget <= 0) break;
      const isFocus = s.species.classId === focusSpeciesId;
      const isLit = s.state !== "unlit";
      if (isFocus || isLit) {
        picked.push(s);
        totalBudget -= 1;
      } else if (!litOnly && unlitBudget > 0) {
        picked.push(s);
        unlitBudget -= 1;
        totalBudget -= 1;
      }
    }
    if (picked.length > 0) {
      // Put photographed & focused species first inside each genus
      picked.sort((a, b) => {
        const ra = a.species.classId === focusSpeciesId ? 0 : a.state === "mastered" ? 1 : a.state === "record_only" ? 2 : 3;
        const rb = b.species.classId === focusSpeciesId ? 0 : b.state === "mastered" ? 1 : b.state === "record_only" ? 2 : 3;
        return ra - rb;
      });
      visibleGenera.push({ ...g, species: picked });
    }
  }

  const outGenera: PlacedGenus[] = [];
  const outSpecies: PlacedSpecies[] = [];
  if (visibleGenera.length === 0) return { genera: outGenera, species: outSpecies };

  const totalSp = visibleGenera.reduce((s, g) => s + g.species.length, 0);
  const fanArc = Math.min(Math.PI * 1.25, Math.max(0.65, totalSp * 0.16));
  const startA = family.angle - fanArc / 2;
  const rGenus = 104;
  const rSpeciesLit = 205;
  const rSpeciesUnlit = 175;

  let cursor = 0;
  for (const g of visibleGenera) {
    const span = g.species.length;
    const gAngle = startA + ((cursor + span / 2) / totalSp) * fanArc;
    const gx = family.x + Math.cos(gAngle) * rGenus;
    const gy = family.y + Math.sin(gAngle) * rGenus;
    const cp1x = family.x + Math.cos(family.angle) * (rGenus * 0.45);
    const cp1y = family.y + Math.sin(family.angle) * (rGenus * 0.45);
    outGenera.push({
      genus: g,
      x: gx,
      y: gy,
      angle: gAngle,
      pathFromFamily: `M ${family.x.toFixed(1)} ${family.y.toFixed(1)} Q ${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${gx.toFixed(1)} ${gy.toFixed(1)}`,
    });

    g.species.forEach((sp, si) => {
      const sa = startA + ((cursor + si + 0.5) / totalSp) * fanArc;
      const rSp = sp.state !== "unlit" || sp.species.classId === focusSpeciesId ? rSpeciesLit : rSpeciesUnlit;
      const sx = family.x + Math.cos(sa) * rSp;
      const sy = family.y + Math.sin(sa) * rSp;
      const mx = (gx + sx) / 2;
      const my = (gy + sy) / 2;
      outSpecies.push({
        node: sp,
        genus: g.genus,
        x: sx,
        y: sy,
        angle: sa,
        pathFromGenus: `M ${gx.toFixed(1)} ${gy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${sx.toFixed(1)} ${sy.toFixed(1)}`,
      });
    });

    cursor += span;
  }

  return { genera: outGenera, species: outSpecies };
}
