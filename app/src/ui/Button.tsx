// Button styling adapted from RapidRAW (src/components/ui/Button.tsx),
// © CyberTimon, AGPL-3.0.
import clsx from "clsx";
import type { ButtonHTMLAttributes, ComponentType } from "react";
import { ICON } from "./Icon";

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  icon?: ComponentType<{ size?: number | string; className?: string }>;
}

const VARIANTS: Record<Variant, string> = {
  primary: "bg-accent text-button-text hover:opacity-90",
  secondary: "bg-card-active text-text-primary hover:bg-border-color",
  ghost: "bg-transparent text-text-secondary hover:bg-card-active hover:text-text-primary",
  danger: "bg-danger text-button-text hover:opacity-90",
};

const SIZES: Record<Size, string> = {
  sm: "h-7 px-2.5 text-sm gap-1.5",
  md: "h-8 px-3.5 text-base gap-2",
};

export function Button({ variant = "secondary", size = "md", icon: Icon, className, children, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      className={clsx(
        "inline-flex shrink-0 items-center justify-center rounded-md font-medium whitespace-nowrap",
        "transition-[background-color,color,opacity] duration-150",
        "disabled:cursor-not-allowed disabled:opacity-40",
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...props}
    >
      {Icon && <Icon size={size === "sm" ? ICON.sm : ICON.md} className="shrink-0" />}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: ComponentType<{ size?: number | string; className?: string }>;
  label: string;
  active?: boolean;
  size?: Size;
}

/** Square icon-only button; `label` becomes the tooltip and accessible name. */
export function IconButton({ icon: Icon, label, active, size = "md", className, ...props }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={clsx(
        "inline-flex shrink-0 items-center justify-center rounded-md transition-colors duration-150",
        "disabled:cursor-not-allowed disabled:opacity-40",
        size === "sm" ? "h-7 w-7" : "h-8 w-8",
        active
          ? "bg-card-active text-text-primary"
          : "text-text-secondary hover:bg-card-active hover:text-text-primary",
        className,
      )}
      {...props}
    >
      <Icon size={size === "sm" ? ICON.md : ICON.md} />
    </button>
  );
}
