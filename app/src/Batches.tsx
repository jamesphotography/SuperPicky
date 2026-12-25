import { errorText } from "./errorText";
import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowRight, Check, FolderOpen, RefreshCw, Trash2, Upload, X } from "lucide-react";
import clsx from "clsx";
import {
  batchDiscard,
  batchPlan,
  batchWriteBack,
  reveal,
  type BatchInfo,
  type WriteItem,
  type WriteReport,
} from "./api";
import { DIALOG_WIDTH } from "./FileOpsDialogs";
import { assertPhotosFree } from "./photoLocks";
import { IS_MAC } from "./platform";
import { formatBytes, refreshBatches } from "./sendto";
import { Button, ErrorBanner, IconButton, ICON } from "./ui";

function formatTime(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isDopConflict(item: WriteItem): boolean {
  return typeof item.kind === "object" && item.kind.dop.conflict;
}

interface Props {
  batches: BatchInfo[];
  onClose: () => void;
  /** Called after any files were written back to `sourceRoot`, so the app can reload if needed. */
  onWrittenBack: (sourceRoot: string) => void;
}

export function BatchesDialog({ batches, onClose, onWrittenBack }: Props) {
  const { t } = useTranslation();
  const [writingBatch, setWritingBatch] = useState<BatchInfo | null>(null);
  const [discarding, setDiscarding] = useState<BatchInfo | null>(null);

  useEffect(() => {
    void refreshBatches();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        if (discarding) setDiscarding(null);
        else if (writingBatch) setWritingBatch(null);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [discarding, writingBatch, onClose]);

  if (writingBatch) {
    return (
      <WriteBackView
        batch={writingBatch}
        onBack={() => {
          setWritingBatch(null);
          void refreshBatches();
        }}
        onWrittenBack={onWrittenBack}
      />
    );
  }

  if (discarding) {
    return (
      <DiscardConfirm
        batch={discarding}
        onCancel={() => setDiscarding(null)}
        onConfirmed={async () => {
          await batchDiscard(discarding.path);
          setDiscarding(null);
          await refreshBatches();
        }}
      />
    );
  }

  return (
    <ModalShell title={t("batches.title")} onClose={onClose} widthClass={DIALOG_WIDTH.panel}>
      {batches.length === 0 ? (
        <div className="py-10 text-center text-sm text-text-tertiary">{t("batches.empty")}</div>
      ) : (
        <div className="flex max-h-[65vh] flex-col gap-2 overflow-y-auto pr-1">
          {batches.map((b) => (
            <div
              key={b.path}
              className="flex flex-col gap-2 rounded-lg border border-border-color bg-bg-primary/60 p-3"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-semibold text-text-primary">{b.name}</span>
                    {b.editor && (
                      <span className="shrink-0 rounded bg-bg-tertiary px-1.5 py-0.5 text-xs text-text-secondary">
                        {b.editor}
                      </span>
                    )}
                  </div>
                  {b.broken ? (
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-reject">
                      <AlertTriangle size={ICON.sm} />
                      <span>{t("batches.broken")}</span>
                    </div>
                  ) : (
                    <>
                      <div className="mt-0.5 truncate text-xs text-text-secondary" title={b.sourceRoot ?? undefined}>
                        {b.sourceRoot}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-text-tertiary">
                        <span>{formatTime(b.createdMs)}</span>
                        <span>{t("batches.photos", { count: b.photos })}</span>
                        <span className={clsx(b.outputs > 0 && "font-medium text-pick")}>
                          {t("batches.outputs", { count: b.outputs })}
                        </span>
                        <span>{formatBytes(b.bytes)}</span>
                      </div>
                    </>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {!b.broken && (
                    <Button size="sm" variant="primary" icon={Upload} onClick={() => setWritingBatch(b)}>
                      {t("batches.writeBack")}
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void reveal(b.path)}>
                    {t(IS_MAC ? "send.reveal" : "send.revealExplorer")}
                  </Button>
                  {!b.broken && (
                    <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDiscarding(b)}>
                      {t("batches.discard")}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </ModalShell>
  );
}

function WriteBackView({
  batch,
  onBack,
  onWrittenBack,
}: {
  batch: BatchInfo;
  onBack: () => void;
  onWrittenBack: (sourceRoot: string) => void;
}) {
  const { t } = useTranslation();
  const [sourceOverride, setSourceOverride] = useState<string | null>(null);
  const [items, setItems] = useState<WriteItem[] | null>(null);
  const [sourceMissing, setSourceMissing] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [overwrite, setOverwrite] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<WriteReport | null>(null);

  const effectiveSource = sourceOverride ?? batch.sourceRoot ?? "";

  const loadPlan = useCallback(
    async (srcOverride: string | null) => {
      setPlanError(null);
      setSourceMissing(false);
      setItems(null);
      try {
        const res = await batchPlan(batch.path, srcOverride);
        setItems(res);
      } catch (e) {
        const msg = String(e);
        if (msg === "sourceMissing") setSourceMissing(true);
        else setPlanError(errorText(e));
      }
    },
    [batch.path],
  );

  useEffect(() => {
    void loadPlan(sourceOverride);
  }, [loadPlan, sourceOverride]);

  const chooseSource = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir === "string") setSourceOverride(dir);
  };

  const toggleOverwrite = (rel: string) => {
    setOverwrite((prev) => {
      const next = new Set(prev);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return next;
    });
  };

  const runWrite = async () => {
    setBusy(true);
    setPlanError(null);
    try {
      if (effectiveSource) assertPhotosFree([effectiveSource]);
      const res = await batchWriteBack(batch.path, sourceOverride, [...overwrite]);
      setReport(res);
      if (res.written.length > 0 && effectiveSource) {
        onWrittenBack(effectiveSource);
      }
      await refreshBatches();
      if (!res.removed) {
        await loadPlan(sourceOverride);
      }
    } catch (e) {
      setPlanError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const pendingCount = items ? items.filter((i) => !i.done).length : 0;

  return (
    <ModalShell title={`${t("batches.confirmTitle")} — ${batch.name}`} onClose={onBack} widthClass={DIALOG_WIDTH.panel}>
      <div className="flex flex-col gap-3">
        {sourceMissing && (
          <ErrorBanner
            message={t("batches.sourceMissing", { path: effectiveSource })}
            actions={
              <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void chooseSource()}>
                {t("batches.chooseSource")}
              </Button>
            }
          />
        )}

        {planError && <ErrorBanner message={planError} />}

        {report &&
          (report.failed.length > 0 ? (
            <ErrorBanner
              copyText={[
                t("batches.reportPartial", {
                  written: report.written.length,
                  failed: report.failed.length,
                }),
                ...report.failed.map(([rel, err]) => `${rel}: ${err}`),
              ].join("\n")}
            >
              <div className="font-medium">
                {t("batches.reportPartial", {
                  written: report.written.length,
                  failed: report.failed.length,
                })}
              </div>
              {report.skippedConflicts.length > 0 && (
                <div>{t("batches.reportSkipped", { count: report.skippedConflicts.length })}</div>
              )}
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs">
                {report.failed.map(([rel, err]) => (
                  <li key={rel}>
                    <span className="font-mono">{rel}</span>: {err}
                  </li>
                ))}
              </ul>
            </ErrorBanner>
          ) : (
            <div className="flex flex-col gap-1.5 rounded-md bg-pick/15 p-3 text-sm text-pick">
              {report.removed ? (
                <div className="flex items-center gap-1.5 font-medium">
                  <Check size={ICON.md} />
                  <span>{t("batches.reportDone", { count: report.written.length })}</span>
                </div>
              ) : (
                report.skippedConflicts.length > 0 && (
                  <div>{t("batches.reportSkipped", { count: report.skippedConflicts.length })}</div>
                )
              )}
            </div>
          ))}

        {!report?.removed && items && items.length === 0 && (
          <div className="rounded-md bg-bg-primary/60 px-4 py-6 text-center text-sm text-text-secondary">
            {t("batches.noOutputs")}
          </div>
        )}

        {!report?.removed && items && items.length > 0 && (
          <div className="max-h-[45vh] overflow-y-auto rounded-md border border-border-color">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 bg-bg-tertiary text-text-secondary">
                <tr>
                  <th className="px-3 py-2 font-medium">{t("batches.colSource")}</th>
                  <th className="w-6 px-1 py-2" />
                  <th className="px-3 py-2 font-medium">{t("batches.colTarget")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-color">
                {items.map((item) => {
                  const conflict = isDopConflict(item);
                  return (
                    <tr key={item.rel} className={clsx(item.done && "opacity-50")}>
                      <td className="px-3 py-2 align-top">
                        <div className="font-mono text-text-primary">{item.rel}</div>
                        <div className="mt-0.5 text-xs text-text-tertiary">
                          {formatBytes(item.size)}
                          {item.done && ` · ${t("batches.done")}`}
                        </div>
                      </td>
                      <td className="px-1 py-2 align-top text-text-tertiary">
                        <ArrowRight size={ICON.sm} className="mt-0.5" />
                      </td>
                      <td className="px-3 py-2 align-top">
                        <div className="break-all font-mono text-text-secondary">{item.to}</div>
                        {conflict && !item.done && (
                          <label className="mt-1 inline-flex cursor-pointer items-center gap-1.5 text-xs text-warning">
                            <input
                              type="checkbox"
                              checked={overwrite.has(item.rel)}
                              onChange={() => toggleOverwrite(item.rel)}
                            />
                            <span>{t("batches.conflictWarn")}</span>
                          </label>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onBack} disabled={busy}>
            {report?.removed ? t("batches.close") : t("batches.cancel")}
          </Button>
          {!report?.removed && items && items.length > 0 && pendingCount > 0 && (
            <Button
              variant="primary"
              icon={report?.failed.length ? RefreshCw : Upload}
              disabled={busy || sourceMissing}
              onClick={() => void runWrite()}
            >
              {busy
                ? t("batches.writing")
                : report?.failed.length
                  ? t("batches.retry")
                  : t("batches.startWrite")}
            </Button>
          )}
        </div>
      </div>
    </ModalShell>
  );
}

function DiscardConfirm({
  batch,
  onCancel,
  onConfirmed,
}: {
  batch: BatchInfo;
  onCancel: () => void;
  onConfirmed: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  return (
    <ModalShell title={t("batches.discardTitle")} onClose={onCancel} widthClass={DIALOG_WIDTH.confirm}>
      <div className="flex flex-col gap-3 text-sm">
        <div className="text-text-secondary">{batch.name}</div>
        <div className="text-text-secondary">{t("batches.discardBody")}</div>
        {batch.outputs > 0 && (
          <div className="flex items-center gap-2 rounded-md bg-reject/15 p-2.5 font-medium text-reject">
            <AlertTriangle size={ICON.md} className="shrink-0" />
            <span>{t("batches.discardOutputsWarn", { count: batch.outputs })}</span>
          </div>
        )}
        {err && <ErrorBanner compact message={err} />}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onCancel} disabled={busy}>
            {t("batches.cancel")}
          </Button>
          <Button
            variant="primary"
            icon={Trash2}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setErr(null);
              try {
                await onConfirmed();
              } catch (e) {
                setErr(errorText(e));
                setBusy(false);
              }
            }}
          >
            {t("batches.confirmDiscard")}
          </Button>
        </div>
      </div>
    </ModalShell>
  );
}

function ModalShell({
  title,
  onClose,
  widthClass,
  children,
}: {
  title: string;
  onClose: () => void;
  widthClass: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={clsx(
          "flex w-full flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl",
          widthClass,
        )}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="truncate text-md font-semibold text-text-primary">{title}</h2>
          <IconButton icon={X} label={t("batches.close")} size="sm" onClick={onClose} />
        </div>
        {children}
      </div>
    </div>
  );
}
