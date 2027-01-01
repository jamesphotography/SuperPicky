import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronLeft, ChevronRight, Eye, Film, X } from "lucide-react";
import clsx from "clsx";
import { ingestLargeUrl, ingestSetVisible, ingestThumbUrl } from "./api";
import { formatBytes } from "./ingest";
import {
  buildVirtualRows,
  type DateGroup,
  type VisibleFile,
} from "./ingestSelection";
import { Button, ICON } from "./ui";

const RETRY_DELAYS = [35, 90, 180];
const HEADER_PX = 36;
const MIN_CELL_PX = 148;
const GAP_PX = 8;

interface Props {
  scanId: number;
  scanning: boolean;
  groups: DateGroup[];
  ordered: VisibleFile[];
  excluded: ReadonlySet<string>;
  selectedCount: number;
  selectedBytes: number;
  disabled: boolean;
  /** The import window is put aside: leave the keys to the app. */
  hidden: boolean;
  onToggleFile: (displayIdx: number, shift: boolean) => void;
  onToggleGroup: (items: VisibleFile[], checked: boolean) => void;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onSelectLatest: () => void;
  onLightboxChange?: (open: boolean) => void;
}

export function IngestPreviewGrid({
  scanId,
  scanning,
  groups,
  ordered,
  excluded,
  selectedCount,
  selectedBytes,
  disabled,
  hidden,
  onToggleFile,
  onToggleGroup,
  onSelectAll,
  onSelectNone,
  onSelectLatest,
  onLightboxChange,
}: Props) {
  const { t } = useTranslation();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  useEffect(() => {
    onLightboxChange?.(lightboxIdx !== null);
  }, [lightboxIdx, onLightboxChange]);

  // Keep lightbox / focus indices valid when filters or scan change.
  useEffect(() => {
    if (lightboxIdx !== null && lightboxIdx >= ordered.length) {
      setLightboxIdx(ordered.length > 0 ? ordered.length - 1 : null);
    }
    if (focusedIdx !== null && focusedIdx >= ordered.length) {
      setFocusedIdx(null);
    }
  }, [ordered.length, lightboxIdx, focusedIdx]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Space opens lightbox for the focused item (or first visible item).
  useEffect(() => {
    if (hidden) return;
    const onKey = (e: KeyboardEvent) => {
      if (lightboxIdx !== null || ordered.length === 0) return;
      if (e.key !== " ") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
      e.preventDefault();
      e.stopPropagation();
      setLightboxIdx(focusedIdx ?? 0);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [hidden, lightboxIdx, focusedIdx, ordered.length]);

  const cols = Math.max(2, Math.floor((width + GAP_PX) / (MIN_CELL_PX + GAP_PX)));
  const cellWidth = width > 0 ? Math.floor((width - GAP_PX * (cols - 1)) / cols) : MIN_CELL_PX;
  const rowHeight = cellWidth + GAP_PX;

  const vRows = useMemo(() => buildVirtualRows(groups, cols), [groups, cols]);

  const virtualizer = useVirtualizer({
    count: vRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (vRows[i]?.kind === "header" ? HEADER_PX : rowHeight),
    overscan: 3,
  });

  useLayoutEffect(() => {
    virtualizer.measure();
  }, [rowHeight, vRows, virtualizer]);

  const rendered = virtualizer.getVirtualItems();
  let lo = Infinity;
  let hi = -1;
  for (const vr of rendered) {
    const r = vRows[vr.index];
    if (r?.kind !== "row") continue;
    for (const it of r.items) {
      if (it.scanIdx < lo) lo = it.scanIdx;
      if (it.scanIdx > hi) hi = it.scanIdx;
    }
  }

  useLayoutEffect(() => {
    if (scanId > 0 && hi >= lo) {
      void ingestSetVisible(scanId, lo, hi);
    }
  }, [scanId, lo, hi]);

  const handleCardClick = useCallback(
    (displayIdx: number, shift: boolean) => {
      setFocusedIdx(displayIdx);
      if (!disabled) onToggleFile(displayIdx, shift);
    },
    [disabled, onToggleFile],
  );

  const handleOpenLightbox = useCallback((displayIdx: number) => {
    setFocusedIdx(displayIdx);
    setLightboxIdx(displayIdx);
  }, []);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-color pb-2">
        <div className="flex items-center gap-1.5">
          <Button
            size="sm"
            onClick={onSelectAll}
            disabled={disabled || ordered.length === 0 || selectedCount === ordered.length}
          >
            {t("ingest.selectAll")}
          </Button>
          <Button
            size="sm"
            onClick={onSelectNone}
            disabled={disabled || selectedCount === 0}
          >
            {t("ingest.selectNone")}
          </Button>
          {groups.length > 1 && (
            <Button
              size="sm"
              onClick={onSelectLatest}
              disabled={disabled}
            >
              {t("ingest.selectLatestDay")}
            </Button>
          )}
        </div>
        <div className="text-xs tabular-nums text-text-secondary">
          {t("ingest.selectedSummary", {
            selected: selectedCount,
            total: ordered.length,
            size: formatBytes(selectedBytes),
          })}
        </div>
      </div>

      {/* Scrollable virtualized preview grid */}
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto pr-1"
      >
        {scanning ? (
          <div className="flex h-full items-center justify-center text-sm text-text-tertiary">
            {t("ingest.scanning")}
          </div>
        ) : ordered.length === 0 ? (
          <div className="flex h-full items-center justify-center text-sm text-text-tertiary">
            {t("ingest.noPreviewItems")}
          </div>
        ) : (
          <div
            className="relative w-full"
            style={{ height: virtualizer.getTotalSize() }}
          >
            {rendered.map((vr) => {
              const row = vRows[vr.index];
              if (!row) return null;
              if (row.kind === "header") {
                return (
                  <div
                    key={`h-${row.date}`}
                    className="absolute top-0 left-0 flex w-full items-center"
                    style={{
                      height: HEADER_PX,
                      transform: `translate3d(0, ${vr.start}px, 0)`,
                    }}
                  >
                    <DateHeaderRow
                      date={row.date}
                      items={row.items}
                      excluded={excluded}
                      disabled={disabled}
                      onToggle={onToggleGroup}
                    />
                  </div>
                );
              }
              return (
                <div
                  key={`r-${row.date}-${row.rowIdx}`}
                  className="absolute top-0 left-0 flex w-full gap-2"
                  style={{
                    height: cellWidth,
                    transform: `translate3d(0, ${vr.start}px, 0)`,
                  }}
                >
                  {row.items.map((it) => (
                    <PreviewCard
                      key={it.file.path}
                      scanId={scanId}
                      item={it}
                      size={cellWidth}
                      checked={!excluded.has(it.file.path)}
                      focused={focusedIdx === it.displayIdx}
                      disabled={disabled}
                      onClick={handleCardClick}
                      onDoubleClick={handleOpenLightbox}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Hint bar */}
      {ordered.length > 0 && (
        <div className="flex items-center justify-between text-2xs text-text-tertiary">
          <span>{t("ingest.previewHint")}</span>
        </div>
      )}

      {/* Lightbox modal */}
      {lightboxIdx !== null && ordered[lightboxIdx] && (
        <IngestLightbox
          scanId={scanId}
          ordered={ordered}
          index={lightboxIdx}
          excluded={excluded}
          disabled={disabled}
          onChangeIndex={setLightboxIdx}
          onToggle={(displayIdx) => onToggleFile(displayIdx, false)}
          onClose={() => setLightboxIdx(null)}
        />
      )}
    </div>
  );
}

function DateHeaderRow({
  date,
  items,
  excluded,
  disabled,
  onToggle,
}: {
  date: string;
  items: VisibleFile[];
  excluded: ReadonlySet<string>;
  disabled: boolean;
  onToggle: (items: VisibleFile[], checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const cbRef = useRef<HTMLInputElement>(null);
  let selCount = 0;
  let selBytes = 0;
  for (const it of items) {
    if (!excluded.has(it.file.path)) {
      selCount++;
      selBytes += it.file.size;
    }
  }
  const allChecked = selCount === items.length && items.length > 0;
  const indeterminate = selCount > 0 && selCount < items.length;

  useEffect(() => {
    if (cbRef.current) cbRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <label className="flex w-full cursor-pointer items-center gap-2 rounded bg-bg-primary/70 px-2.5 py-1 text-xs">
      <input
        ref={cbRef}
        type="checkbox"
        checked={allChecked}
        disabled={disabled}
        onChange={() => onToggle(items, !allChecked)}
      />
      <span className="font-semibold text-text-primary tabular-nums">{date}</span>
      <span className="text-text-tertiary tabular-nums">
        {t("ingest.dayGroupCount", {
          selected: selCount,
          total: items.length,
          size: formatBytes(selBytes),
        })}
      </span>
    </label>
  );
}

const PreviewCard = memo(function PreviewCard({
  scanId,
  item,
  size,
  checked,
  focused,
  disabled,
  onClick,
  onDoubleClick,
}: {
  scanId: number;
  item: VisibleFile;
  size: number;
  checked: boolean;
  focused: boolean;
  disabled: boolean;
  onClick: (displayIdx: number, shift: boolean) => void;
  onDoubleClick: (displayIdx: number) => void;
}) {
  const { t } = useTranslation();
  const { file, scanIdx, displayIdx } = item;
  const isVideo = file.category === "video";
  const ext = file.fileName.includes(".")
    ? file.fileName.slice(file.fileName.lastIndexOf(".") + 1).toUpperCase()
    : "";
  const stem = file.fileName.includes(".")
    ? file.fileName.slice(0, file.fileName.lastIndexOf("."))
    : file.fileName;

  return (
    <div
      role="button"
      tabIndex={-1}
      style={{ width: size, height: size }}
      title={`${file.fileName} (${formatBytes(file.size)})`}
      onClick={(e) => onClick(displayIdx, e.shiftKey)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onDoubleClick(displayIdx);
      }}
      className={clsx(
        "group relative flex shrink-0 cursor-pointer flex-col overflow-hidden rounded-md border bg-surface transition-opacity select-none",
        focused
          ? "border-accent"
          : checked
            ? "border-select/60"
            : "border-border-color",
        !checked && "opacity-45",
        disabled && "cursor-default",
      )}
    >
      {/* Thumbnail */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-bg-primary p-1.5">
        <IngestThumbImage scanId={scanId} idx={scanIdx} />

        {/* Checkbox badge */}
        <span
          className={clsx(
            "absolute top-1.5 left-1.5 flex h-4 w-4 items-center justify-center rounded border text-white transition-colors",
            checked
              ? "border-select bg-select"
              : "border-white/50 bg-black/55",
          )}
        >
          {checked && <Check size={ICON.xs} strokeWidth={3} />}
        </span>

        {/* Format / video badge */}
        <div className="pointer-events-none absolute top-1.5 right-1.5 flex items-center gap-1">
          {isVideo && (
            <span className="flex h-4 w-4 items-center justify-center rounded bg-black/65 text-white/90">
              <Film size={ICON.xs} />
            </span>
          )}
          {ext && (
            <span className="rounded bg-black/65 px-1 py-px text-2xs font-semibold text-white/90">
              {ext}
            </span>
          )}
        </div>

        {/* Hover quick-view button */}
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            onDoubleClick(displayIdx);
          }}
          className="absolute right-1.5 bottom-1.5 flex h-6 w-6 items-center justify-center rounded bg-black/65 text-white/90 opacity-0 transition-opacity hover:bg-black/85 group-hover:opacity-100"
          aria-label={t("common.preview")}
        >
          <Eye size={ICON.xs} />
        </button>
      </div>

      {/* Filename footer */}
      <div className="flex items-center justify-between gap-1 px-1.5 py-1 text-2xs">
        <span className="truncate text-text-secondary">{stem}</span>
        <span className="shrink-0 tabular-nums text-text-tertiary">
          {formatBytes(file.size)}
        </span>
      </div>
    </div>
  );
});

function IngestThumbImage({ scanId, idx }: { scanId: number; idx: number }) {
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const retries = useRef(0);

  useEffect(() => {
    setAttempt(0);
    setLoaded(false);
    retries.current = 0;
    window.clearTimeout(timer.current);
    return () => window.clearTimeout(timer.current);
  }, [scanId, idx]);

  return (
    <img
      src={ingestThumbUrl(scanId, idx, attempt)}
      alt=""
      decoding="async"
      draggable={false}
      className={clsx(
        "max-h-full max-w-full rounded-sm object-contain transition-opacity duration-75",
        loaded ? "opacity-100" : "opacity-0",
      )}
      onLoad={() => {
        retries.current = 0;
        setLoaded(true);
      }}
      onError={() => {
        const delay = RETRY_DELAYS[Math.min(retries.current, RETRY_DELAYS.length - 1)];
        retries.current++;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setAttempt((a) => a + 1), delay);
      }}
    />
  );
}

function IngestLightbox({
  scanId,
  ordered,
  index,
  excluded,
  disabled,
  onChangeIndex,
  onToggle,
  onClose,
}: {
  scanId: number;
  ordered: VisibleFile[];
  index: number;
  excluded: ReadonlySet<string>;
  disabled: boolean;
  onChangeIndex: (idx: number) => void;
  onToggle: (displayIdx: number) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const item = ordered[index];
  const checked = !excluded.has(item.file.path);
  const [largeReady, setLargeReady] = useState(false);

  useEffect(() => {
    setLargeReady(false);
  }, [scanId, item.scanIdx]);

  // Pre-decode immediate neighbours (+1, -1) for instant lightbox flipping.
  useEffect(() => {
    const imgs: HTMLImageElement[] = [];
    for (const d of [1, -1]) {
      const n = ordered[index + d];
      if (!n) continue;
      const im = new Image();
      im.decoding = "async";
      im.src = ingestLargeUrl(scanId, n.scanIdx);
      void im.decode().catch(() => {});
      imgs.push(im);
    }
    return () => {
      imgs.length = 0;
    };
  }, [scanId, ordered, index]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " ") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        if (index > 0) onChangeIndex(index - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        if (index < ordered.length - 1) onChangeIndex(index + 1);
      } else if ((e.key === "Enter" || e.key === "x" || e.key === "X") && !disabled) {
        e.preventDefault();
        e.stopPropagation();
        onToggle(index);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, ordered.length, disabled, onChangeIndex, onToggle, onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/90 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* Top bar */}
      <div className="flex items-center justify-between gap-3 pb-3 text-sm text-white">
        <div className="flex min-w-0 items-center gap-3">
          <span className="truncate font-semibold">{item.file.fileName}</span>
          <span className="shrink-0 text-xs text-white/70 tabular-nums">
            {item.file.date} · {formatBytes(item.file.size)} · {index + 1} / {ordered.length}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant={checked ? "primary" : "secondary"}
            disabled={disabled}
            onClick={() => onToggle(index)}
          >
            {checked ? t("ingest.lightboxSelected") : t("ingest.lightboxExcluded")}
          </Button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-white/80 hover:bg-white/10 hover:text-white"
            aria-label={t("ingest.close")}
          >
            <X size={ICON.md} />
          </button>
        </div>
      </div>

      {/* Image stage */}
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {index > 0 && (
          <button
            type="button"
            onClick={() => onChangeIndex(index - 1)}
            className="absolute left-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white/90 hover:bg-black/80"
            aria-label={t("common.previous")}
          >
            <ChevronLeft size={ICON.lg} />
          </button>
        )}

        <div className="relative flex h-full w-full items-center justify-center">
          <img
            src={ingestThumbUrl(scanId, item.scanIdx)}
            alt=""
            draggable={false}
            className="max-h-full max-w-full object-contain"
          />
          <img
            key={`${scanId}-${item.scanIdx}`}
            src={ingestLargeUrl(scanId, item.scanIdx)}
            alt=""
            decoding="async"
            draggable={false}
            className={clsx(
              "absolute max-h-full max-w-full object-contain transition-opacity duration-100",
              largeReady ? "opacity-100" : "opacity-0",
            )}
            onLoad={(e) => {
              const im = e.currentTarget;
              void im.decode().catch(() => {}).then(() => setLargeReady(true));
            }}
          />
        </div>

        {index < ordered.length - 1 && (
          <button
            type="button"
            onClick={() => onChangeIndex(index + 1)}
            className="absolute right-2 z-10 flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white/90 hover:bg-black/80"
            aria-label={t("common.next")}
          >
            <ChevronRight size={ICON.lg} />
          </button>
        )}
      </div>

      {/* Bottom hint */}
      <div className="pt-2 text-center text-xs text-white/60">
        {t("ingest.lightboxHint")}
      </div>
    </div>
  );
}
