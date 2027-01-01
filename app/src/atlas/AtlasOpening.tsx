import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ImagePlus, RotateCcw, TreePine } from "lucide-react";
import type { Language } from "../i18n";
import { Button } from "../ui";
import {
  atlasThumbUrl,
  formatShortDate,
  orderDisplayName,
  regionDisplayName,
  speciesName,
  type FamilyNode,
  type Opening,
  type OpeningPhoto,
  type OrderNode,
  type RegionInfo,
} from "./atlasApi";
import { useEscape } from "./escLayers";
import { countUp, HOLD_AT, outC, seg, TIME, type Bird } from "./openingPlan";
import { OpeningScene } from "./openingScene";

export interface OpeningData {
  opening: Opening;
  orders: OrderNode[];
  families: FamilyNode[];
}

interface Props {
  data: OpeningData;
  regions: readonly RegionInfo[];
  /** 系统要求减弱动态效果：直接给最后一幅 / Reduced motion: show the last picture at once. */
  still: boolean;
  /** 跳过或关掉 / Skipped or closed. */
  onClose: () => void;
  onEnterTree: () => void;
  onSpecies: (classId: number) => void;
  /** 有它就是演示：不进鸟种页，结尾引导用户收进自己的照片。
   *  Present for the demo: no species pages, and the end invites the user to add their own photos. */
  demo?: { onImport: () => void; onRecord: () => void; onHide: () => void };
}

const photoUrl = (p: OpeningPhoto, size: "s" | "l") =>
  p.demo ? (p.demo[size] ?? p.demo.s) : atlasThumbUrl(p.kind, p.id, size);

/** 照片最多等这么久，没读到的不上场 / Photos still missing after this many seconds sit this one out. */
const WAIT_SECONDS = 6;
const SLOW_FRAME = 0.026;
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

const loadImage = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });

/** 开场动画「群鸟归树」，盖住整个窗口 / The opening animation, over the whole window. */
export function AtlasOpening({ data, regions, still, onClose, onEnterTree, onSpecies, demo }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const { opening, orders, families } = data;
  const canvas = useRef<HTMLCanvasElement>(null);
  const caption = useRef<HTMLDivElement>(null);
  const stat = useRef<HTMLDivElement>(null);
  const count = useRef<HTMLSpanElement>(null);
  const totals = useRef<HTMLDivElement>(null);
  const scene = useRef<OpeningScene | null>(null);
  const clock = useRef({ t: 0, wall: 0 });
  const [run, setRun] = useState(0);
  const [ended, setEnded] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [hover, setHover] = useState<{ bird: Bird; x: number; y: number } | null>(null);

  const place = (p: OpeningPhoto) => regionDisplayName(p.region ?? p.country, regions, lang);
  const details = (p: OpeningPhoto) => [place(p), formatShortDate(p.shotAt)].filter(Boolean).join(" · ");
  const lead = opening.photos[0];
  const freshNames = useMemo(() => {
    const names = new Map(
      opening.photos.filter((p) => p.isNew).map((p) => [p.species.classId, speciesName(p.species, lang)]),
    );
    return [...names.values()];
  }, [opening, lang]);

  // 淡出后再离开 / Fade out, then leave.
  const leave = (then: () => void) => {
    if (leaving) return;
    setLeaving(true);
    window.setTimeout(then, still ? 0 : 320);
  };
  const close = () => leave(onClose);
  useEscape(true, close);

  const latest = useRef({ ended, close });
  latest.current = { ended, close };

  // 语言在播放中不会变，只用打开时的 / The language does not change while this plays.
  const orderName = useRef((sci: string, zh: string | null) => {
    const name = orderDisplayName(sci, zh, lang);
    return lang === "en" ? name.charAt(0) + name.slice(1).toLowerCase() : name;
  });

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const s = new OpeningScene(el, opening.photos, orders, families, orderName.current, getComputedStyle(el).fontFamily);
    scene.current = s;
    const time = clock.current;
    time.t = time.wall = 0;
    let alive = true;
    let density = window.devicePixelRatio || 1;
    let settled = 0;
    let waited = 0;
    let isEnded = false;

    const write = (at: number) => {
      const shownStat = s.short ? seg(at, 2, 0.7) : seg(at, TIME.land + 0.3, 0.6);
      if (caption.current) {
        const on = seg(at, 0.55, 0.6) * (1 - seg(at, s.short ? 1.9 : 1.75, 0.35));
        caption.current.style.opacity = String(on);
        caption.current.style.transform = `translateY(${18 * (1 - outC(seg(at, 0.55, 0.8)))}px)`;
      }
      if (stat.current) stat.current.style.opacity = String(shownStat);
      const n = s.landed(at);
      if (count.current) count.current.textContent = countUp(opening.species, n.spots, n.allSpots).toLocaleString();
      if (totals.current) {
        const all = s.birds.length;
        const parts: string[] = [];
        if (opening.artworks) parts.push(t("atlas.opening.artworks", { count: countUp(opening.artworks, n.birds, all) }));
        if (opening.records) parts.push(t("atlas.opening.records", { count: countUp(opening.records, n.birds, all) }));
        if (opening.places) parts.push(t("atlas.opening.places", { count: countUp(opening.places, n.birds, all) }));
        parts.push(t("atlas.opening.families", { count: countUp(opening.families, n.birds, all) }));
        totals.current.textContent = parts.join(" · ");
      }
    };
    const paint = () => {
      s.draw(time.t, time.wall);
      write(time.t);
      if (!isEnded && time.t >= s.end) {
        isEnded = true;
        setEnded(true);
      }
    };
    const fit = () => {
      s.resize(window.innerWidth, window.innerHeight, density);
      if (still) time.t = time.wall = s.end;
      paint();
    };
    fit();
    window.addEventListener("resize", fit);

    const arrived = () => {
      if (!alive) return;
      settled += 1;
      // 动画停着时照片才读到，也要补画 / Photos that arrive after the end still have to appear.
      if (isEnded) paint();
    };
    // 开场大片先读，它出来了再读其余的 / The lead is read first, the rest once it is there.
    void (async () => {
      const [first, ...rest] = opening.photos;
      for (const size of ["l", "s"] as const) {
        try {
          const img = await loadImage(photoUrl(first, size));
          if (!alive) return;
          s.setLead(img);
          break;
        } catch {
          // 归档盘不在线时只有小图 / Only the small copy exists while the archive drive is offline.
        }
      }
      const load = (p: OpeningPhoto) =>
        loadImage(photoUrl(p, "s"))
          .then((img) => alive && s.setPicture(p, img))
          .catch(() => {})
          .finally(arrived);
      for (const p of [first, ...rest]) void load(p);
    })();

    let frame = 0;
    let before = 0;
    let slow = 0;
    const tick = (now: number) => {
      const real = before ? (now - before) / 1000 : 0;
      before = now;
      // 窗口被挡住时不计时，回来接着播 / Time does not run while the window is hidden.
      const dt = Math.min(real, 0.05);
      const waiting = !s.hasLead() && waited < WAIT_SECONDS;
      if (waiting) waited += dt;
      else time.wall += dt;
      const ready = settled >= opening.photos.length || time.wall > WAIT_SECONDS;
      if (!waiting && (ready || time.t + dt < HOLD_AT)) time.t += dt;
      // 画不动就降低分辨率，保住流畅 / If it cannot keep up, give up sharpness rather than smoothness.
      slow = real > SLOW_FRAME ? slow + 1 : Math.max(0, slow - 1);
      if (slow > 15 && density > 1) {
        density = 1;
        slow = 0;
        fit();
      } else {
        paint();
      }
      if (!isEnded) frame = requestAnimationFrame(tick);
    };
    if (!still) frame = requestAnimationFrame(tick);

    // 播放中按任意键跳过；键不往下传，免得触发网格的快捷键。
    // Any key skips. Keys go no further, so they do not reach the page's shortcuts.
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.key === "Escape") return;
      e.stopPropagation();
      if (!latest.current.ended && !e.repeat && !MODIFIERS.has(e.key)) latest.current.close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      alive = false;
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", fit);
      window.removeEventListener("keydown", onKey, true);
      scene.current = null;
    };
    // `run` 变了就从头播 / A new `run` starts over.
  }, [opening, orders, families, still, t, run]);

  const replay = () => {
    setEnded(false);
    setHover(null);
    setRun((r) => r + 1);
  };

  return (
    <div
      role="dialog"
      aria-label={t("atlas.opening.title")}
      className="fixed inset-0 z-[60] cursor-default overflow-hidden bg-black text-white transition-opacity duration-300"
      style={{ opacity: leaving ? 0 : 1 }}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => {
        if (!ended || demo) return close();
        const bird = scene.current?.hit(e.clientX, e.clientY);
        leave(bird ? () => onSpecies(bird.photo.species.classId) : onEnterTree);
      }}
      onMouseMove={(e) => {
        if (!ended) return;
        const bird = scene.current?.hit(e.clientX, e.clientY) ?? null;
        setHover(bird && { bird, x: e.clientX, y: e.clientY });
      }}
    >
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />

      <div ref={caption} className="pointer-events-none absolute bottom-[8vh] left-[5vw] opacity-0 drop-shadow-lg">
        <div className="text-[clamp(1.75rem,3.6vw,3.75rem)] font-semibold">{speciesName(lead.species, lang)}</div>
        <div className="text-[clamp(0.875rem,1.15vw,1.25rem)] opacity-85">{details(lead)}</div>
      </div>

      <div ref={stat} className="pointer-events-none absolute bottom-[6vh] left-[4vw] opacity-0 drop-shadow-lg">
        <div className="leading-none font-bold tabular">
          <span ref={count} className="text-[clamp(4rem,9vw,9.5rem)]" />
          <span className="ml-3 text-[clamp(1.25rem,2.6vw,2.75rem)] font-medium text-pick">
            {t("atlas.opening.species", { count: opening.species })}
          </span>
        </div>
        <div ref={totals} className="mt-3 text-[clamp(0.875rem,1.15vw,1.2rem)] tabular opacity-70" />
        {/* 位置先占好，播完浮现时数字不会跳 / Its place is kept, so the numbers do not jump when it appears. */}
        {opening.newSpecies > 0 && (
          <div
            className="mt-2 max-w-[28vw] text-sm text-star transition-opacity duration-500"
            style={{ opacity: ended ? 1 : 0 }}
          >
            {t("atlas.opening.newSpecies", { count: opening.newSpecies })}
            {freshNames.slice(0, 6).join(lang === "en" ? ", " : "、")}
            {opening.newSpecies > 6 && "…"}
          </div>
        )}
      </div>

      {demo && (
        <div className="absolute top-[4vh] right-[3vw] flex max-w-64 flex-col items-end gap-2 text-sm">
          <span className="rounded-full border border-white/30 bg-black/50 px-3 py-1">{t("atlas.opening.demo")}</span>
          {/* 放在右上角，小窗口里也不压住照片 / In the corner, clear of the photos even in a small window. */}
          {ended && (
            <>
              <p className="text-right opacity-85">{t("atlas.opening.demoHint")}</p>
              <button
                type="button"
                className="underline underline-offset-4 opacity-70 hover:opacity-100"
                onClick={(e) => {
                  e.stopPropagation();
                  leave(demo.onHide);
                }}
              >
                {t("atlas.opening.demoHide")}
              </button>
            </>
          )}
        </div>
      )}

      {hover && ended && (
        <div
          className="pointer-events-none absolute w-72 overflow-hidden rounded-lg border border-white/20 bg-black/85 shadow-2xl"
          style={{
            left: Math.min(window.innerWidth - 300, hover.x + 20),
            top: Math.min(window.innerHeight - 270, Math.max(10, hover.y - 110)),
          }}
        >
          <img
            src={photoUrl(hover.bird.photo, "s")}
            alt=""
            className="h-48 w-full object-cover"
          />
          <div className="px-3 py-2">
            <div className="text-sm font-medium">{speciesName(hover.bird.photo.species, lang)}</div>
            <div className="text-xs opacity-70">{details(hover.bird.photo)}</div>
          </div>
        </div>
      )}

      {ended && (
        <div
          className="absolute right-[3vw] bottom-[5vh] flex items-center gap-2"
          onClick={(e) => e.stopPropagation()}
          onMouseMove={(e) => e.stopPropagation()}
        >
          {!still && (
            <Button size="sm" variant="secondary" icon={RotateCcw} onClick={replay}>
              {t("atlas.opening.again")}
            </Button>
          )}
          {demo ? (
            <>
              <Button size="sm" variant="secondary" icon={TreePine} onClick={() => leave(demo.onRecord)}>
                {t("atlas.batch.btn")}
              </Button>
              <Button size="sm" variant="primary" icon={ImagePlus} onClick={() => leave(demo.onImport)}>
                {t("atlas.opening.demoImport")}
              </Button>
            </>
          ) : (
            <Button size="sm" variant="primary" icon={TreePine} onClick={() => leave(onEnterTree)}>
              {t("atlas.opening.enterTree")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
