/**
 * 「完成复核」：先确认把哪些照片移入废纸篓，再把留用的送去编辑或导出。
 * "Finish review": confirms which photos go to the trash, then offers to edit or export the kept ones.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import {
  reviewFinishCheck, type Editor, type ReviewFinishCheck, type Opened, type ReviewFinishReport,
} from "./api";
import { errorText } from "./errorText";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { FileOpProgressBar } from "./FileOpProgressBar";
import { formatBytes } from "./ingest";
import { useEscape } from "./metadata/shared";
import { batchName } from "./review";
import { finishPlan, type NextGroups } from "./reviewFinish";
import type { ReviewCull } from "./ReviewCard";
import { Button, ErrorBanner } from "./ui";

interface Props {
  review: NonNullable<Opened["review"]>;
  showHidden: boolean;
  /** 选鸟部分的文案；没有这部分时不传 / Texts of the culling part; left out without it. */
  cull?: ReviewCull;
  /** 还在读标记时为 null / Null while the marks are being read. */
  next: NextGroups | null;
  editors: Editor[];
  sendError: string | null;
  /** 正在复制到工作区的进度 / Progress of copying to the workspace. */
  sending: string | null;
  onCancelSend: () => void;
  onRun: (rejected: string[], noBird: string[]) => Promise<ReviewFinishReport>;
  onView: (what: "unseen" | "noBird") => void;
  onSend: (editor: Editor, indices: number[]) => void;
  onExport: (indices: number[]) => void;
  /** 上面又开了别的对话框，Esc 归它 / Another dialog is on top: Escape is its own. */
  covered: boolean;
  /** 这一批收尾了 / The batch is finished. */
  onDone: () => void;
  onClose: () => void;
}

export function ReviewFinishDialog(p: Props) {
  const { t } = useTranslation();
  const [check, setCheck] = useState<ReviewFinishCheck | null>(null);
  const [choice, setChoice] = useState({ rejected: true, noBird: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 确认过了；没有清理时 `report` 为 null / Past the first step; `report` is null when nothing was cleaned up. */
  const [done, setDone] = useState<{ report: ReviewFinishReport | null } | null>(null);
  const { id } = p.review;

  useEffect(() => {
    let live = true;
    reviewFinishCheck(id, p.showHidden).then(
      (c) => live && setCheck(c),
      (e) => live && setError(errorText(e)),
    );
    return () => {
      live = false;
    };
    // Read once, when the dialog opens; the backend reads the flags again before moving anything.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => !busy && p.onClose();
  useEscape(close, !p.covered);

  const plan = check && finishPlan(check, choice);
  const hasNext = p.next === null || p.next.kept.length + p.next.quick.length > 0;
  const go = async () => {
    if (!plan) return;
    if (plan.count === 0) {
      if (hasNext) setDone({ report: null });
      else p.onDone();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setDone({ report: await p.onRun(plan.rejected, plan.noBird) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const box = (key: "rejected" | "noBird", label: string) => {
    const group = check![key];
    return (
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-text-primary">
        <input
          type="checkbox"
          checked={choice[key] && group.paths.length > 0}
          disabled={busy || group.paths.length === 0}
          onChange={(e) => setChoice({ ...choice, [key]: e.target.checked })}
        />
        <span className="min-w-0 flex-1">{label}</span>
        <span className="tabular shrink-0 text-text-secondary">
          {t("review.photos", { count: group.paths.length })} · {formatBytes(group.bytes)}
        </span>
      </label>
    );
  };

  const first = check && plan && (
    <>
      <div className="tabular text-text-primary">
        {batchName(p.review.dirs)} · {t("review.photos", { count: check.total })}
      </div>
      {check.unseen > 0 && (
        <div className="flex items-center justify-between gap-2 text-warning">
          <span>{t("review.finish.unseen", { count: check.unseen })}</span>
          <Button size="sm" disabled={busy} onClick={() => p.onView("unseen")}>{t("review.finish.goSee")}</Button>
        </div>
      )}
      <div className="flex flex-col gap-2 rounded-md border border-border-color px-3 py-2.5">
        <div className="text-xs font-semibold text-text-secondary">{t("review.finish.toTrash")}</div>
        <div className="flex min-h-7 items-center">{box("rejected", t("review.finish.rejected"))}</div>
        {p.cull && check.noBird.paths.length > 0 && (
          <div className="flex min-h-7 items-center gap-2">
            {box("noBird", p.cull.noBirdLabel)}
            <Button size="sm" disabled={busy} onClick={() => p.onView("noBird")}>{t("review.finish.view")}</Button>
          </div>
        )}
      </div>
      {p.cull && check.rescued > 0 && <div className="text-xs text-text-secondary">{p.cull.rescued(check.rescued)}</div>}
      {check.unreadable.map((u) => (
        <div key={u.dir} className="text-xs text-warning [overflow-wrap:anywhere]">
          {t("review.finish.unreadable", { count: u.photos, dir: u.dir })}
        </div>
      ))}
      <div className="text-text-secondary">{t("review.finish.stay", { count: plan.stay })}</div>
    </>
  );

  const report = done?.report;
  const second = done && (
    <>
      {report && (
        <div className="text-text-primary">
          {t("review.finish.trashed", { count: report.trashed })}
          {report.changed > 0 && <div className="text-xs text-text-secondary">{t("review.finish.changed", { count: report.changed })}</div>}
        </div>
      )}
      {report && report.failed.length > 0 && (
        <div className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <div className="font-semibold">{t("review.finish.failed", { count: report.failed.length })}</div>
          <ul className="mt-1 mb-0 max-h-32 list-none space-y-0.5 overflow-y-auto p-0 [overflow-wrap:anywhere]">
            {report.failed.map((f) => (
              <li key={f.remaining[0] ?? f.label} title={f.remaining.join("\n")}>{f.label}: {f.error}</li>
            ))}
          </ul>
        </div>
      )}
      {p.next === null ? (
        <div className="text-text-tertiary">{t("review.finish.reading")}</div>
      ) : (
        <>
          <NextRow
            label={t("review.finish.kept", { count: p.next.kept.length })}
            note={p.cull && p.next.enginePicks > 0 ? p.cull.enginePicks(p.next.enginePicks) : undefined}
            indices={p.next.kept}
            dialog={p}
          />
          <NextRow label={t("review.finish.quick", { count: p.next.quick.length })} indices={p.next.quick} dialog={p} />
        </>
      )}
      {p.sending && (
        <div className="flex items-center justify-between gap-2 text-xs text-text-secondary">
          <span>{p.sending}</span>
          <Button size="sm" variant="ghost" onClick={p.onCancelSend}>{t("send.cancel")}</Button>
        </div>
      )}
      {p.sendError && <ErrorBanner message={p.sendError} />}
      <div className="text-xs text-text-secondary">{t("review.finish.doneHint")}</div>
    </>
  );

  return (
    <DialogShell title={t("review.finish.title")} onClose={close} widthClass={DIALOG_WIDTH.confirm}>
      <div className="flex flex-col gap-3 text-sm">
        {error && <ErrorBanner message={error} />}
        {second || first || (!error && <div className="text-text-tertiary">{t("review.finish.reading")}</div>)}
        {busy && <FileOpProgressBar />}
        <div className="flex justify-end gap-2 pt-1">
          {done ? (
            <Button variant="primary" onClick={p.onDone}>{t("review.finish.done")}</Button>
          ) : (
            <>
              <Button disabled={busy} onClick={close}>{t("review.finish.cancel")}</Button>
              {plan && plan.count > 0 ? (
                <Button variant="danger" icon={Trash2} disabled={busy} onClick={() => void go()}>
                  {busy ? t("review.finish.running") : t("review.finish.trash", { count: plan.count })}
                </Button>
              ) : (
                <Button variant="primary" disabled={!plan} onClick={() => void go()}>
                  {t(hasNext ? "review.finish.skip" : "review.finish.skipDone")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </DialogShell>
  );
}

/** 一组照片和接下来能做的事 / A group of photos and what can be done with it. */
function NextRow({ label, note, indices, dialog }: { label: string; note?: string; indices: number[]; dialog: Props }) {
  const { t } = useTranslation();
  const [choosing, setChoosing] = useState(false);
  const { editors, onSend, onExport, sending } = dialog;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-7 items-center gap-2">
        <span className="min-w-0 flex-1 text-text-primary">
          {label} {note && <span className="text-text-secondary">{note}</span>}
        </span>
        {indices.length > 0 && (
          <>
            <Button size="sm" disabled={sending !== null} onClick={() => (editors.length === 1 ? onSend(editors[0], indices) : setChoosing(!choosing))}>
              {t("review.finish.send")}
            </Button>
            <Button size="sm" onClick={() => onExport(indices)}>{t("review.finish.export")}</Button>
          </>
        )}
      </div>
      {choosing && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {editors.length === 0 && <span className="text-xs text-text-tertiary">{t("send.noEditors")}</span>}
          {editors.map((ed, i) => (
            <Button
              key={`${ed.path}-${i}`}
              size="sm"
              title={ed.path}
              onClick={() => {
                setChoosing(false);
                onSend(ed, indices);
              }}
            >
              {ed.name}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
