// Look adapted from RapidRAW (src/components/ui/SegmentedControl.tsx),
// © CyberTimon, AGPL-3.0. Simplified: equal-width segments, CSS-only
// sliding indicator instead of framer-motion.
import clsx from "clsx";
import type { ComponentType } from "react";
import { ICON } from "./Icon";

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  icon?: ComponentType<{ size?: number | string; className?: string }>;
  disabled?: boolean;
}

interface Props<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  iconOnly?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>({ options, value, onChange, iconOnly, className }: Props<T>) {
  const found = options.findIndex((o) => o.id === value);
  const index = Math.max(0, found);
  const n = options.length;
  // 用 grid 等分：每格都按最长的文字定宽；flex 等分会把长文字截成「快速…」。
  // Equal grid columns take the widest label's width; equal flex items would cut it off.
  return (
    <div role="radiogroup" className={clsx("relative grid auto-cols-fr grid-flow-col rounded-md bg-bg-primary p-0.5", className)}>
      {found >= 0 && <div
        aria-hidden
        className="absolute top-0.5 bottom-0.5 rounded-[6px] bg-card-active shadow-sm transition-transform duration-200 ease-out"
        style={{ left: 2, width: `calc((100% - 4px) / ${n})`, transform: `translateX(${index * 100}%)` }}
      />}
      {options.map((o) => {
        const Icon = o.icon;
        const selected = found >= 0 && o.id === value;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={o.label}
            title={iconOnly ? o.label : undefined}
            disabled={o.disabled}
            onClick={() => onChange(o.id)}
            className={clsx(
              "relative z-10 flex h-7 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap px-2.5 text-sm font-medium transition-colors",
              "disabled:cursor-not-allowed disabled:opacity-40",
              selected ? "text-text-primary" : "text-text-secondary hover:text-text-primary",
            )}
          >
            {Icon && <Icon size={ICON.md} className="shrink-0" />}
            {!iconOnly && <span className="truncate">{o.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
