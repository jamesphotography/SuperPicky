import { videoCopyKeys } from "./advancedFeatures";
import { IS_MAC } from "./platform";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import {
  ArrowLeft,
  ArrowRight,
  Bird,
  BookOpen,
  Check,
  FolderTree,
  FlaskConical,
  Sparkles,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import type { Settings, StartupMode } from "./settings";
import { Button, ICON } from "./ui";

interface Props {
  /** 要显示的步骤，默认完整引导 / Steps to show; the whole guide by default. */
  steps?: readonly TourStep[];
  startupMode: StartupMode;
  onSelectMode: (mode: StartupMode) => void;
  onFinish: () => void;
  onOpenHelp: () => void;
}

type Placement = "right" | "left" | "bottom" | "top" | "center";

export interface TourStep {
  id: string;
  /** Value of data-tour="..." on the target DOM element, or null for a centered summary card. */
  target: string | null;
  placement: Placement;
  icon: typeof Zap;
  badgeKey: string;
  titleKey: string;
  bodyKey: string;
  bullets?: readonly string[];
  showModePicker?: boolean;
  isFinal?: boolean;
}

export const STEPS: readonly TourStep[] = [
  {
    id: "sidebar",
    target: "sidebar-folders",
    placement: "right",
    icon: Zap,
    badgeKey: "tour.step1Badge",
    titleKey: "tour.step1Title",
    bodyKey: "tour.step1Body",
    bullets: [videoCopyKeys(IS_MAC).browsePoint1, "onboarding.browsePoint2"],
  },
  {
    id: "mode",
    target: "mode-toggle",
    placement: "bottom",
    icon: FolderTree,
    badgeKey: "tour.step2Badge",
    titleKey: "tour.step2Title",
    bodyKey: "tour.step2Body",
    showModePicker: true,
  },
  {
    id: "workbench",
    target: "workbench-main",
    placement: "right",
    icon: Bird,
    badgeKey: "tour.step3Badge",
    titleKey: "tour.step3Title",
    bodyKey: "tour.step3Body",
    bullets: ["onboarding.cullPoint1", "onboarding.cullPoint2"],
  },
  {
    id: "rightPanel",
    target: "home-right-panel",
    placement: "left",
    icon: Wrench,
    badgeKey: "tour.step4Badge",
    titleKey: "tour.step4Title",
    bodyKey: "tour.step4Body",
  },
  {
    id: "labs",
    target: "atlas-tool",
    placement: "left",
    icon: FlaskConical,
    badgeKey: "tour.labsBadge",
    titleKey: "tour.labsTitle",
    bodyKey: "tour.labsBody",
    bullets: ["tour.labsPoint1", "tour.labsPoint2", "tour.labsPoint3"],
  },
  {
    id: "finish",
    target: "tips-bar",
    placement: "top",
    icon: Sparkles,
    badgeKey: "tour.step5Badge",
    titleKey: "tour.step5Title",
    bodyKey: "tour.step5Body",
    isFinal: true,
  },
];

/** 更新后给老用户单独看的步骤 / The steps existing users see on their own after an update. */
export const LABS_STEPS: readonly TourStep[] = STEPS.filter((s) => s.id === "labs");

/**
 * 启动时该看哪些引导：新用户看完整引导，老用户只看没看过的实验室介绍，都看过则为 null。
 *
 * Which guide to show at startup: everything for new users, only the unseen Labs page for
 * existing ones, null when there is nothing new.
 */
export function startupSteps(
  s: Pick<Settings, "onboardingCompleted" | "labsIntroSeen">,
): readonly TourStep[] | null {
  if (!s.onboardingCompleted) return STEPS;
  return s.labsIntroSeen ? null : LABS_STEPS;
}

/**
 * 一步引导的标题与正文；`{{mode}}` 可能出现在任意一处，两处都传模式名。
 *
 * 参数:
 * step: 引导步骤；startupMode: 当前默认启动模式；t: 翻译函数
 * 返回: 填好变量的标题与正文
 *
 * Title and body of one tour step. `{{mode}}` may be used in either, so both get the mode name.
 */
export function tourStepText(
  step: Pick<TourStep, "titleKey" | "bodyKey">,
  startupMode: StartupMode,
  t: TFunction,
): { title: string; body: string } {
  const vars = { mode: t(startupMode === "browse" ? "workbench.modeBrowse" : "workbench.modeCull") };
  return { title: t(step.titleKey, vars), body: t(step.bodyKey, vars) };
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;
const GAP = 16;
const CARD_W = 360;
const CARD_EST_H = 260;

/**
 * 计算气泡卡片在视口内的安全定位以及小箭头指向方向，确保气泡永不超出屏幕边界。
 *
 * Computes the clamped popover bubble coordinates and resolved placement side
 * relative to the highlighted spotlight rect.
 */
function computeBubblePosition(
  rect: Rect | null,
  preferred: Placement,
  vw: number,
  vh: number,
  cardH: number,
): { top: number; left: number; side: Placement; arrowOffset: number } {
  const cardW = Math.min(CARD_W, vw - 32);
  const clampLeft = (x: number) => Math.max(16, Math.min(vw - cardW - 16, x));
  const clampTop = (y: number) => Math.max(16, Math.min(vh - cardH - 16, y));

  if (!rect || preferred === "center") {
    return {
      top: Math.round(clampTop((vh - cardH) / 2)),
      left: Math.round(clampLeft((vw - cardW) / 2)),
      side: "center",
      arrowOffset: 0,
    };
  }

  const fits = (s: Placement): boolean => {
    if (s === "right") return rect.left + rect.width + GAP + cardW <= vw - 12;
    if (s === "left") return rect.left - GAP - cardW >= 12;
    if (s === "bottom") return rect.top + rect.height + GAP + cardH <= vh - 12;
    if (s === "top") return rect.top - GAP - cardH >= 12;
    return true;
  };

  const fallbackOrder: Record<Exclude<Placement, "center">, Placement[]> = {
    right: ["right", "left", "top", "bottom", "center"],
    left: ["left", "right", "top", "bottom", "center"],
    bottom: ["bottom", "top", "right", "left", "center"],
    top: ["top", "bottom", "right", "left", "center"],
  };

  const side = fallbackOrder[preferred].find(fits) ?? "center";

  if (side === "center") {
    return {
      top: Math.round(clampTop((vh - cardH) / 2)),
      left: Math.round(clampLeft((vw - cardW) / 2)),
      side: "center",
      arrowOffset: 0,
    };
  }

  let top = 0;
  let left = 0;
  let arrowOffset = 0;

  if (side === "right") {
    left = clampLeft(rect.left + rect.width + GAP);
    const anchorY = rect.top + Math.min(rect.height / 2, 120);
    top = clampTop(anchorY - 70);
    arrowOffset = Math.max(24, Math.min(cardH - 36, anchorY - top));
  } else if (side === "left") {
    left = clampLeft(rect.left - GAP - cardW);
    const anchorY = rect.top + Math.min(rect.height / 2, 120);
    top = clampTop(anchorY - 70);
    arrowOffset = Math.max(24, Math.min(cardH - 36, anchorY - top));
  } else if (side === "bottom") {
    top = clampTop(rect.top + rect.height + GAP);
    const anchorX = rect.left + rect.width / 2;
    left = clampLeft(anchorX - cardW / 2);
    arrowOffset = Math.max(28, Math.min(cardW - 28, anchorX - left));
  } else {
    top = clampTop(rect.top - GAP - cardH);
    const anchorX = rect.left + rect.width / 2;
    left = clampLeft(anchorX - cardW / 2);
    arrowOffset = Math.max(28, Math.min(cardW - 28, anchorX - left));
  }

  return { top: Math.round(top), left: Math.round(left), side, arrowOffset: Math.round(arrowOffset) };
}

/**
 * 聚光灯区域框选 + 带箭头气泡指引（Spotlight Coachmark Tour）：
 * 逐步框出真实界面的左侧目录树（极速看图）、顶部模式切换、选鸟工作台、
 * 右侧工具栏与底部小贴士，四周柔暗化并在旁边弹出带指向箭头的说明气泡。
 *
 * Interactive spotlight coachmark tour that highlights live UI regions with a
 * dimmed backdrop and an anchored popover bubble with directional arrow.
 */
export function OnboardingDialog({ steps = STEPS, startupMode, onSelectMode, onFinish, onOpenHelp }: Props) {
  const { t } = useTranslation();
  const [stepIdx, setStepIdx] = useState(0);
  const [targetRect, setTargetRect] = useState<Rect | null>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const [bubbleH, setBubbleH] = useState<number>(CARD_EST_H);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== "undefined" ? window.innerWidth : 1280,
    h: typeof window !== "undefined" ? window.innerHeight : 800,
  }));

  const step = steps[stepIdx];
  const stepText = tourStepText(step, startupMode, t);

  const measure = useCallback(() => {
    setViewport({ w: window.innerWidth, h: window.innerHeight });
    if (bubbleRef.current) {
      const h = bubbleRef.current.offsetHeight;
      if (h > 40) setBubbleH(h);
    }
    if (!step.target) {
      setTargetRect(null);
      return;
    }
    const el = document.querySelector<HTMLElement>(`[data-tour="${step.target}"]`);
    if (!el) {
      setTargetRect(null);
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) {
      setTargetRect(null);
      return;
    }
    setTargetRect({
      top: Math.max(4, r.top - PAD),
      left: Math.max(4, r.left - PAD),
      width: Math.min(window.innerWidth - 8, r.width + PAD * 2),
      height: Math.min(window.innerHeight - 8, r.height + PAD * 2),
    });
  }, [step.target]);

  useLayoutEffect(() => {
    measure();
    // Re-measure once after layout settles (e.g. mode toggle or panel reveal).
    const id = window.setTimeout(measure, 120);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [measure, startupMode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onFinish();
      } else if (e.key === "ArrowRight" || e.key === "Enter") {
        e.preventDefault();
        if (stepIdx < steps.length - 1) setStepIdx((i) => i + 1);
        else onFinish();
      } else if (e.key === "ArrowLeft" && stepIdx > 0) {
        e.preventDefault();
        setStepIdx((i) => i - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stepIdx, steps, onFinish]);

  const bubble = computeBubblePosition(targetRect, step.placement, viewport.w, viewport.h, bubbleH);
  const Icon = step.icon;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("onboarding.title", { brand: t("app.brandTitle") })}
      className="fixed inset-0 z-50"
    >
      {/* Click-blocker / fallback dim backdrop when no target rect is present */}
      <div
        className={clsx(
          "fixed inset-0 transition-colors duration-300",
          targetRect ? "bg-transparent" : "bg-black/65",
        )}
        onClick={(e) => e.stopPropagation()}
      />

      {/* Spotlight highlight frame with huge box-shadow cutout */}
      {targetRect && (
        <div
          className="pointer-events-none fixed rounded-lg ring-2 ring-accent transition-all duration-300 ease-out"
          style={{
            top: targetRect.top,
            left: targetRect.left,
            width: targetRect.width,
            height: targetRect.height,
            boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.62)",
          }}
        />
      )}

      {/* Floating Coachmark Popover Bubble */}
      <div
        ref={bubbleRef}
        className="fixed z-50 flex w-[min(22.5rem,90vw)] flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl transition-all duration-300 ease-out"
        style={{
          top: bubble.top,
          left: bubble.left,
        }}
      >
        {/* Directional arrow pointing to highlighted region */}
        {bubble.side === "right" && (
          <div
            className="pointer-events-none absolute -left-2 h-3.5 w-3.5 rotate-45 border-b border-l border-border-color bg-bg-secondary"
            style={{ top: bubble.arrowOffset }}
          />
        )}
        {bubble.side === "left" && (
          <div
            className="pointer-events-none absolute -right-2 h-3.5 w-3.5 rotate-45 border-t border-r border-border-color bg-bg-secondary"
            style={{ top: bubble.arrowOffset }}
          />
        )}
        {bubble.side === "bottom" && (
          <div
            className="pointer-events-none absolute -top-2 h-3.5 w-3.5 rotate-45 border-t border-l border-border-color bg-bg-secondary"
            style={{ left: bubble.arrowOffset }}
          />
        )}
        {bubble.side === "top" && (
          <div
            className="pointer-events-none absolute -bottom-2 h-3.5 w-3.5 rotate-45 border-r border-b border-border-color bg-bg-secondary"
            style={{ left: bubble.arrowOffset }}
          />
        )}

        {/* Header */}
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-accent/15 text-accent">
              <Icon size={ICON.sm} />
            </span>
            <div className="flex flex-col">
              <span className="text-2xs font-medium text-accent">
                {t(step.badgeKey)}
                {steps.length > 1 && ` · ${stepIdx + 1}/${steps.length}`}
              </span>
              <h3 className="m-0 text-sm font-semibold text-text-primary">{stepText.title}</h3>
            </div>
          </div>
          <button
            type="button"
            onClick={onFinish}
            aria-label={t("onboarding.skip")}
            className="rounded-sm p-1 text-text-tertiary hover:bg-surface hover:text-text-primary"
          >
            <X size={ICON.sm} />
          </button>
        </div>

        {/* Body */}
        <p className="m-0 text-xs leading-relaxed text-text-secondary">
          {stepText.body}
        </p>

        {step.bullets && (
          <ul className="m-0 flex list-none flex-col gap-1 rounded-md bg-bg-primary/60 px-2.5 py-2 text-xs text-text-tertiary">
            {step.bullets.map((bk) => (
              <li key={bk}>• {t(bk)}</li>
            ))}
          </ul>
        )}

        {/* Inline startup mode picker on Step 2 */}
        {step.showModePicker && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onSelectMode("browse")}
              className={clsx(
                "flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                startupMode === "browse"
                  ? "border-accent bg-accent/15 font-medium text-text-primary"
                  : "border-border-color bg-bg-primary/60 text-text-secondary hover:bg-surface",
              )}
            >
              <span className="flex items-center gap-1.5">
                <Zap size={ICON.xs} className="text-accent" />
                {t("workbench.modeBrowse")}
              </span>
              {startupMode === "browse" && <Check size={ICON.xs} className="text-accent" />}
            </button>
            <button
              type="button"
              onClick={() => onSelectMode("cull")}
              className={clsx(
                "flex items-center justify-between gap-1.5 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                startupMode === "cull"
                  ? "border-accent bg-accent/15 font-medium text-text-primary"
                  : "border-border-color bg-bg-primary/60 text-text-secondary hover:bg-surface",
              )}
            >
              <span className="flex items-center gap-1.5">
                <Bird size={ICON.xs} className="text-text-secondary" />
                {t("workbench.modeCull")}
              </span>
              {startupMode === "cull" && <Check size={ICON.xs} className="text-accent" />}
            </button>
          </div>
        )}

        {step.isFinal && (
          <Button
            size="sm"
            variant="secondary"
            icon={BookOpen}
            onClick={() => {
              onFinish();
              onOpenHelp();
            }}
          >
            {t("onboarding.openGuideBtn")}
          </Button>
        )}

        {step.isFinal && (
          <p className="m-0 text-2xs leading-relaxed text-text-tertiary">{t("onboarding.telemetryNotice")}</p>
        )}

        {/* Footer navigation */}
        <div className="flex items-center justify-between border-t border-border-color pt-2.5">
          <div className="flex items-center gap-1.5">
            {steps.length > 1 && steps.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                aria-label={t("onboarding.stepIndicator", { n: idx + 1 })}
                onClick={() => setStepIdx(idx)}
                className={clsx(
                  "h-1.5 rounded-full transition-all",
                  idx === stepIdx ? "w-5 bg-accent" : "w-1.5 bg-border-color hover:bg-text-tertiary",
                )}
              />
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            {steps.length === 1 ? null : stepIdx === 0 ? (
              <Button variant="ghost" size="sm" onClick={onFinish}>
                {t("onboarding.skip")}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                icon={ArrowLeft}
                onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
              >
                {t("onboarding.prev")}
              </Button>
            )}

            {stepIdx < steps.length - 1 ? (
              <Button
                variant="primary"
                size="sm"
                icon={ArrowRight}
                onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
              >
                {t("onboarding.next")}
              </Button>
            ) : (
              <Button variant="primary" size="sm" icon={Check} onClick={onFinish}>
                {t(steps.length > 1 ? "onboarding.startBtn" : "tour.gotIt")}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
