/** 「待复核」卡片和工具栏上的已看进度 / The "To review" card, and the progress shown in the toolbar. */
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, X } from "lucide-react";
import { reviewRemove, type Opened, type ReviewBatch } from "./api";
import { errorText } from "./errorText";
import { batchName, countSeen, refreshReviews, useReviews, useSeenVersion } from "./review";
import { useSettings } from "./settings";
import { listenSafe } from "./tauriListen";
import { Button, ICON, IconButton } from "./ui";

/** 选鸟部分提供的按钮，文案也由它给 / The button of the culling part, with its own texts. */
export interface ReviewCull {
  label: string;
  busyLabel: string;
  /** 有任务在跑，现在不能开始 / A run is going on: none can be started. */
  running: boolean;
  /** 正在选这些文件夹里的某一个 / One of these folders is being culled. */
  isBusy(dirs: readonly string[]): boolean;
  run(dirs: string[]): void;
  /** 「完成复核」里用的文案 / Texts for "Finish review". */
  noBirdLabel: string;
  rescued(count: number): string;
  enginePicks(count: number): string;
  /** 筛选条件里只留「没有鸟」，或全部清掉 / Sets the culling filter to "no bird" only, or clears it. */
  showNoBird(only: boolean): void;
}

interface CardProps {
  onOpen: (id: number) => void;
  onFinish: (id: number) => void;
  /** 没有选鸟功能时不传 / Left out without culling. */
  cull?: ReviewCull;
}

export function ReviewCard({ onOpen, onFinish, cull }: CardProps) {
  const { t } = useTranslation();
  const batches = useReviews();
  const { showHidden, showExports } = useSettings();
  const running = cull?.running ?? false;
  useEffect(() => {
    const refresh = () => void refreshReviews(showHidden);
    refresh();
    // 切回窗口时可能刚接上硬盘或在别处删了照片 / Back in the window: a drive may be connected by now.
    window.addEventListener("focus", refresh);
    const stop = listenSafe("review-changed", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      stop();
    };
  }, [showHidden, showExports, running]);

  if (batches.length === 0) return null;
  return (
    <section className="flex shrink-0 flex-col gap-1.5 rounded-lg border border-border-color bg-surface px-3 py-2.5">
      <h2 className="text-xs font-semibold text-text-secondary">{t("review.title")}</h2>
      <ul className="flex max-h-40 flex-col gap-2 overflow-y-auto">
        {batches.map((b) => (
          <BatchRow
            key={b.id}
            batch={b}
            cull={cull}
            onOpen={() => onOpen(b.id)}
            onFinish={() => onFinish(b.id)}
            onRemoved={() => void refreshReviews(showHidden)}
          />
        ))}
      </ul>
    </section>
  );
}

interface RowProps {
  batch: ReviewBatch;
  cull?: ReviewCull;
  onOpen: () => void;
  onFinish: () => void;
  onRemoved: () => void;
}

function BatchRow({ batch: b, cull, onOpen, onFinish, onRemoved }: RowProps) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reachable = b.states.includes("ok");
  const problem = b.states.includes("offline")
    ? t(reachable ? "review.partOffline" : "review.offline")
    : b.states.includes("missing")
      ? t(reachable ? "review.partMissing" : "review.missing")
      : null;
  const toCull = b.culled ? undefined : cull;
  const usable = reachable && b.total > 0;
  const remove = () =>
    void reviewRemove(b.id)
      .then(onRemoved)
      .catch((e) => setError(errorText(e)));

  if (asking) {
    return (
      <li className="flex min-h-9 items-center gap-2 text-xs">
        <span className="min-w-0 flex-1 text-text-primary">{error ?? t("review.removeAsk", { name: batchName(b.dirs) })}</span>
        {/* 「保留」放在刚才「✕」的位置，双击不会误移除 / "Keep" sits where the ✕ was: a double click removes nothing. */}
        <Button size="sm" onClick={remove}>{t("review.remove")}</Button>
        <Button size="sm" onClick={() => setAsking(false)}>{t("review.keep")}</Button>
      </li>
    );
  }
  return (
    <li className="flex min-h-9 items-center gap-2" title={b.dirs.join("\n")}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex items-baseline gap-2.5 whitespace-nowrap">
          <span className="truncate text-sm font-medium text-text-primary">{batchName(b.dirs)}</span>
          {usable && (
            <span className="tabular text-xs text-text-secondary">
              {t("review.photos", { count: b.total })} · {b.seen >= b.total ? t("review.allSeen") : t("review.seen", { count: b.seen })}
            </span>
          )}
          {reachable && b.total === 0 && <span className="text-xs text-text-tertiary">{t("review.empty")}</span>}
          {problem && <span className="truncate text-xs text-warning">{problem}</span>}
        </div>
        {usable && (
          <div className="h-1 overflow-hidden rounded-full bg-bg-primary">
            <div className="h-full rounded-full bg-accent" style={{ width: `${(100 * b.seen) / b.total}%` }} />
          </div>
        )}
      </div>
      {cull?.isBusy(b.dirs) ? (
        <span className="shrink-0 text-xs text-text-secondary">{cull.busyLabel}</span>
      ) : (
        usable && (
          <>
            {toCull && (
              <Button
                size="sm"
                variant="primary"
                disabled={toCull.running}
                onClick={() => toCull.run(b.dirs.filter((_, i) => b.states[i] === "ok"))}
              >
                {toCull.label}
              </Button>
            )}
            <Button size="sm" variant={toCull ? undefined : "primary"} onClick={onOpen}>
              {t(b.seen === 0 ? "review.start" : b.seen >= b.total ? "review.open" : "review.continue")}
            </Button>
            <Button size="sm" onClick={onFinish}>{t("review.finish.action")}</Button>
          </>
        )
      )}
      <IconButton icon={X} label={t("review.removeHint")} onClick={() => setAsking(true)} />
    </li>
  );
}

export function ReviewProgress({ folder, onFinish }: { folder: Opened; onFinish: () => void }) {
  const { t } = useTranslation();
  const version = useSeenVersion();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- version invalidates countSeen
  const n = useMemo(() => countSeen(folder), [folder, version]);
  // 收尾之后还能回到这些照片，但不能再收尾一次 / A finished batch can still be on screen, but not be finished again.
  const listed = useReviews().some((b) => b.id === folder.review?.id);
  return (
    <>
      <span className="tabular flex h-8 items-center gap-1.5 px-2 text-xs whitespace-nowrap text-text-secondary" title={t("review.progressHint")}>
        <Eye size={ICON.sm} />
        {t("review.progress", { seen: n.seen, total: n.total })}
      </span>
      {listed && <Button size="sm" onClick={onFinish}>{t("review.finish.action")}</Button>}
    </>
  );
}
