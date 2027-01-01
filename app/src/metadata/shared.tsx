import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../ui";

export const inputCls =
  "w-full rounded-md border border-border-color bg-bg-primary px-2.5 py-1.5 text-xs text-text-primary outline-none focus:border-select";
export const inputBadCls = "border-reject focus:border-reject";

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs text-text-secondary">
      <span>{label}</span>
      {children}
      {hint && <span className="text-xs text-text-tertiary">{hint}</span>}
    </label>
  );
}

/** Escape closes the topmost sub-dialog (capture phase, so the parent dialog never sees it). */
/** `active` 为 false 时不接管 Esc / Leaves Escape alone while `active` is false. */
export function useEscape(onClose: () => void, active = true) {
  const ref = useRef(onClose);
  ref.current = onClose;
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        ref.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active]);
}

/**
 * Debounced autosave: `touch(value)` schedules a save in 500 ms, `flush()` saves
 * immediately (blur). Anything pending is flushed on unmount. Invalid values are not saved.
 */
export function useAutosave<T>(save: (v: T) => void, isValid: (v: T) => boolean) {
  const pending = useRef<T | null>(null);
  const timer = useRef<number | null>(null);
  const saveRef = useRef(save);
  const validRef = useRef(isValid);
  saveRef.current = save;
  validRef.current = isValid;

  const flush = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    const v = pending.current;
    pending.current = null;
    if (v !== null && validRef.current(v)) saveRef.current(v);
  };
  const touch = (v: T) => {
    pending.current = v;
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 500);
  };
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);
  return { touch, flush, cancel };
}

/** Two-step delete: first click arms for 3 s, second click confirms. No window.confirm. */
export function ConfirmDeleteButton({ onConfirm, disabled }: { onConfirm: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = window.setTimeout(() => setArmed(false), 3000);
    return () => window.clearTimeout(id);
  }, [armed]);
  return (
    <Button
      size="sm"
      variant={armed ? "primary" : "secondary"}
      disabled={disabled}
      className={armed ? "!bg-reject" : undefined}
      onClick={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    >
      {armed ? t("ingest.meta.confirmDelete") : t("ingest.meta.delete")}
    </Button>
  );
}
