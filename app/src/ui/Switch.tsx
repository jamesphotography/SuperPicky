// Look adapted from RapidRAW (src/components/ui/Switch.tsx), © CyberTimon, AGPL-3.0.
import clsx from "clsx";

interface Props {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}

export function Switch({ checked, onChange, label, disabled }: Props) {
  return (
    <label className={clsx("inline-flex items-center gap-2 text-sm", disabled ? "opacity-40" : "cursor-pointer")}>
      <span className="relative h-5 w-9 shrink-0">
        <input
          type="checkbox"
          className="peer sr-only"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="absolute inset-0 rounded-full bg-bg-primary shadow-inner ring-1 ring-border-color transition-colors peer-checked:bg-accent/25" />
        <span
          className={clsx(
            "absolute top-0.5 left-0.5 h-4 w-4 rounded-full transition-all duration-200",
            checked ? "translate-x-4 bg-accent" : "bg-text-secondary",
          )}
        />
      </span>
      <span className="text-text-secondary">{label}</span>
    </label>
  );
}
