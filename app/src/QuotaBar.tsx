import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface Props {
  /** 3-star quota percentage (5..50). */
  q3: number;
  /** 2-star quota percentage (5..60), with q3 + q2 <= 95. */
  q2: number;
  disabled?: boolean;
  /** Called live while dragging or pressing the arrow keys. */
  onChange: (q3: number, q2: number) => void;
  /** Called on pointer release, key release and blur to persist to engine config. */
  onCommit: (q3: number, q2: number) => void;
}

const MIN_Q3 = 5;
const MAX_Q3 = 50;
const MIN_Q2 = 5;
const MAX_Q2 = 60;
const MAX_SUM = 95;

function clampQuotas(rawQ3: number, rawQ2: number, anchor: "q3" | "q2"): [number, number] {
  let q3 = Math.max(MIN_Q3, Math.min(MAX_Q3, Math.round(rawQ3)));
  let q2 = Math.max(MIN_Q2, Math.min(MAX_Q2, Math.round(rawQ2)));
  if (q3 + q2 > MAX_SUM) {
    if (anchor === "q3") {
      q2 = Math.max(MIN_Q2, MAX_SUM - q3);
      q3 = Math.min(q3, MAX_SUM - q2);
    } else {
      q3 = Math.max(MIN_Q3, MAX_SUM - q2);
      q2 = Math.min(q2, MAX_SUM - q3);
    }
  }
  return [q3, q2];
}

/**
 * 4.x 同款三段星级配额分配条（3★ / 2★ / 1★ 和恒为 100%）：
 * 拖动两个分隔点即可实时调整 3★ 与 2★ 占比，松手后持久化到引擎配置。
 *
 * Interactive 3-segment star quota bar matching 4.x (`QuotaBar`):
 * drag either divider to adjust 3★ and 2★ percentages (1★ is the remainder).
 */
export function QuotaBar({ q3, q2, disabled = false, onChange, onCommit }: Props) {
  const { t } = useTranslation();
  const barRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<"h1" | "h2" | null>(null);
  const latestRef = useRef<[number, number]>([q3, q2]);
  latestRef.current = [q3, q2];

  const q1 = Math.max(5, 100 - q3 - q2);

  const pctFromClientX = (clientX: number): number => {
    const el = barRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
  };

  const handlePointerDown = (handle: "h1" | "h2", e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(handle);
  };

  const handlePointerMove = (handle: "h1" | "h2", e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging !== handle || disabled) return;
    const pct = pctFromClientX(e.clientX);
    const [curQ3, curQ2] = latestRef.current;
    if (handle === "h1") {
      // Moving divider 1 adjusts q3 while keeping the right boundary (q3 + q2) as stable as possible.
      const rightEdge = curQ3 + curQ2;
      const nextQ3 = Math.max(MIN_Q3, Math.min(MAX_Q3, Math.round(pct)));
      const nextQ2 = Math.max(MIN_Q2, Math.min(MAX_Q2, rightEdge - nextQ3));
      const [c3, c2] = clampQuotas(nextQ3, nextQ2, "q3");
      latestRef.current = [c3, c2];
      onChange(c3, c2);
    } else {
      // Moving divider 2 adjusts q2 relative to curQ3.
      const nextQ2 = Math.max(MIN_Q2, Math.min(MAX_Q2, Math.round(pct - curQ3)));
      const [c3, c2] = clampQuotas(curQ3, nextQ2, "q2");
      latestRef.current = [c3, c2];
      onChange(c3, c2);
    }
  };

  const handlePointerUp = (handle: "h1" | "h2", e: React.PointerEvent<HTMLDivElement>) => {
    if (dragging !== handle) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
    setDragging(null);
    const [c3, c2] = latestRef.current;
    onCommit(c3, c2);
  };

  const handleKeyDown = (handle: "h1" | "h2", e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (step === 0 || disabled) return;
    e.preventDefault();
    const [curQ3, curQ2] = latestRef.current;
    const next = handle === "h1" ? clampQuotas(curQ3 + step, curQ2, "q3") : clampQuotas(curQ3, curQ2 + step, "q2");
    latestRef.current = next;
    onChange(next[0], next[1]);
  };
  const commitLatest = () => onCommit(latestRef.current[0], latestRef.current[1]);

  return (
    <div className="flex flex-1 flex-col gap-1.5">
      <div
        ref={barRef}
        className="relative flex h-7 w-full select-none overflow-hidden rounded-md border border-border-color bg-bg-primary text-xs font-semibold tabular"
        aria-label={t("workbench.quotaLabel")}
      >
        <div
          className="flex items-center justify-center overflow-hidden whitespace-nowrap border-r-2 border-star bg-star/20 text-star"
          style={{ width: `${q3}%` }}
        >
          {q3 >= 10 ? `3★ ${q3}%` : `${q3}%`}
        </div>
        <div
          className="flex items-center justify-center overflow-hidden whitespace-nowrap border-r-2 border-pick bg-pick/20 text-pick"
          style={{ width: `${q2}%` }}
        >
          {q2 >= 10 ? `2★ ${q2}%` : `${q2}%`}
        </div>
        <div
          className="flex flex-1 items-center justify-center overflow-hidden whitespace-nowrap bg-info/15 text-info"
        >
          {q1 >= 12 ? `1★ ${q1}%` : `${q1}%`}
        </div>

        {/* Draggable divider 1 (between 3★ and 2★) */}
        <div
          role="slider"
          aria-label={t("workbench.quota3Aria")}
          aria-valuemin={MIN_Q3}
          aria-valuemax={MAX_Q3}
          aria-valuenow={q3}
          tabIndex={disabled ? -1 : 0}
          onPointerDown={(e) => handlePointerDown("h1", e)}
          onPointerMove={(e) => handlePointerMove("h1", e)}
          onPointerUp={(e) => handlePointerUp("h1", e)}
          onKeyDown={(e) => handleKeyDown("h1", e)}
          onKeyUp={commitLatest}
          onBlur={commitLatest}
          className="absolute top-0 bottom-0 -ml-2 w-4 cursor-ew-resize"
          style={{ left: `${q3}%` }}
        />
        {/* Draggable divider 2 (between 2★ and 1★) */}
        <div
          role="slider"
          aria-label={t("workbench.quota2Aria")}
          aria-valuemin={MIN_Q2}
          aria-valuemax={MAX_Q2}
          aria-valuenow={q2}
          tabIndex={disabled ? -1 : 0}
          onPointerDown={(e) => handlePointerDown("h2", e)}
          onPointerMove={(e) => handlePointerMove("h2", e)}
          onPointerUp={(e) => handlePointerUp("h2", e)}
          onKeyDown={(e) => handleKeyDown("h2", e)}
          onKeyUp={commitLatest}
          onBlur={commitLatest}
          className="absolute top-0 bottom-0 -ml-2 w-4 cursor-ew-resize"
          style={{ left: `${q3 + q2}%` }}
        />
      </div>
      <div className="flex items-center justify-between text-2xs text-text-tertiary">
        <span>{t("workbench.quotaHint")}</span>
        <span className="tabular">
          3★ {q3}% · 2★ {q2}% · 1★ {q1}%
        </span>
      </div>
    </div>
  );
}
