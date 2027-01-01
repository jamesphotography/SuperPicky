import clsx from "clsx";
import type { ComponentType } from "react";
import { ICON } from "./Icon";

interface Props {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  label: string;
  /** Small icons at each end instead of a text label (e.g. thumbnail size). */
  iconMin?: ComponentType<{ size?: number | string; className?: string }>;
  iconMax?: ComponentType<{ size?: number | string; className?: string }>;
  className?: string;
}

export function Slider({ value, min, max, step = 1, onChange, label, iconMin: Min, iconMax: Max, className }: Props) {
  return (
    <div className={clsx("flex items-center gap-2 text-text-secondary", className)} title={label}>
      {Min && <Min size={ICON.sm} />}
      <input
        type="range"
        aria-label={label}
        className="slider-input"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {Max && <Max size={ICON.sm} />}
    </div>
  );
}
