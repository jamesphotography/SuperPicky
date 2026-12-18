import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Language } from "../i18n";
import { Ban, Check, ChevronLeft, ChevronRight, Pencil, X } from "lucide-react";
import { Button, IconButton } from "../ui";
import { birdThumbUrl, formatShotDate, type PhotoBrief } from "./statsApi";

interface Props {
  photos: readonly PhotoBrief[];
  index: number;
  /** Species of the card. */
  title: string;
  subtitle?: string | null;
  onIndex: (i: number) => void;
  onClose: () => void;
  /** The three decisions act on the whole card, not the photo shown. `onAccept` absent: nothing to accept (unmatched name). */
  onAccept?: () => void;
  onReassign: () => void;
  onReject: () => void;
  /** Another dialog (the species picker) is on top: keys are its. */
  paused?: boolean;
}

/**
 * A card's photos, large, to check the species: ←/→ move, Enter yes, R change, X not counted,
 * Esc close. While open it is a modal, so the queue's own keys stay off.
 */
export function PhotoLightbox({ photos, index, title, subtitle, onIndex, onClose, onAccept, onReassign, onReject, paused }: Props) {
  const { t, i18n } = useTranslation();
  const p = photos[Math.min(Math.max(index, 0), photos.length - 1)];
  const [loaded, setLoaded] = useState<number | null>(null);
  const [failed, setFailed] = useState<number | null>(null);

  useEffect(() => {
    if (paused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || !p) return;
      const target = e.target as HTMLElement;
      if (target.closest?.("input, textarea, select, [contenteditable]")) return;
      const key = e.key.toLowerCase();
      const act = (f: () => void) => {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat || e.key.startsWith("Arrow")) f();
      };
      if (e.key === "Escape") act(onClose);
      else if (e.key === "ArrowLeft") act(() => onIndex(Math.max(0, index - 1)));
      else if (e.key === "ArrowRight") act(() => onIndex(Math.min(photos.length - 1, index + 1)));
      else if (e.key === "Enter" && onAccept) act(onAccept);
      else if (key === "r") act(onReassign);
      else if (key === "x") act(onReject);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // Warm the neighbours so stepping through is quick.
  useEffect(() => {
    for (const d of [1, -1]) {
      const n = photos[index + d];
      if (n) new Image().src = birdThumbUrl(n.photoId, "l");
    }
  }, [photos, index]);

  if (!p) return null;
  const pos = Math.min(Math.max(index, 0), photos.length - 1);
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex items-center gap-3 px-4 py-2">
        <span className="text-base font-medium">{title}</span>
        {subtitle && <span className="text-sm text-white/60">{subtitle}</span>}
        <span className="text-sm text-white/60 tabular-nums">
          {p.stem} · {formatShotDate(p.shotAt, i18n.language as Language)}
          {p.spConf !== null && ` · ${Math.round(p.spConf * 100)}%`}
        </span>
        <span className="ml-auto text-sm text-white/60 tabular-nums">
          {pos + 1} / {photos.length}
        </span>
        <IconButton icon={X} label={t("stats.lightbox.close")} onClick={onClose} />
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-14">
        <IconButton
          className="absolute left-3"
          icon={ChevronLeft}
          label={t("stats.lightbox.prev")}
          disabled={pos === 0}
          onClick={() => onIndex(pos - 1)}
        />
        {failed === p.photoId ? (
          <span className="text-sm text-white/60">—</span>
        ) : (
          <img
            key={p.photoId}
            src={birdThumbUrl(p.photoId, "l")}
            alt={p.stem}
            draggable={false}
            onLoad={() => setLoaded(p.photoId)}
            onError={() => setFailed(p.photoId)}
            className={loaded === p.photoId ? "max-h-full max-w-full object-contain" : "max-h-full max-w-full object-contain opacity-60"}
          />
        )}
        <IconButton
          className="absolute right-3"
          icon={ChevronRight}
          label={t("stats.lightbox.next")}
          disabled={pos >= photos.length - 1}
          onClick={() => onIndex(pos + 1)}
        />
      </div>
      <div className="flex items-center justify-center gap-2 px-4 py-3">
        {onAccept && (
          <Button size="sm" variant="primary" icon={Check} onClick={onAccept}>
            {t("stats.new.yes")}
          </Button>
        )}
        <Button size="sm" icon={Pencil} onClick={onReassign}>
          {t("stats.new.reassign")}
        </Button>
        <Button size="sm" icon={Ban} onClick={onReject}>
          {t("stats.new.reject")}
        </Button>
      </div>
    </div>
  );
}
