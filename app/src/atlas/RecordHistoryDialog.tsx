import { useState } from "react";
import { useTranslation } from "react-i18next";
import { History, Undo2, X } from "lucide-react";
import { Button, ErrorBanner, IconButton, ICON } from "../ui";
import { atlasErrorText, atlasUndoRecordBatch, type RecordBatch } from "./atlasApi";
import { useEscape } from "./escLayers";

interface Props {
  batches: readonly RecordBatch[];
  /** 撤销之后，图鉴内容变了 / The atlas changed by an undo. */
  onChanged: () => void;
  onClose: () => void;
}

/** 以前的批量收录，可以整批撤销 / Past batch records, each of which can be undone. */
export function RecordHistoryDialog({ batches, onChanged, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const [asking, setAsking] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEscape(true, () => {
    if (!undoing) onClose();
  });

  const undo = async (batchId: string) => {
    setUndoing(true);
    setError(null);
    try {
      await atlasUndoRecordBatch(batchId);
      setAsking(null);
    } catch (e) {
      setError(atlasErrorText(e, t));
    } finally {
      setUndoing(false);
      onChanged();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4"
      onMouseDown={(e) => e.target === e.currentTarget && !undoing && onClose()}
    >
      <div
        role="dialog"
        aria-label={t("atlas.batch.history")}
        className="flex max-h-[80vh] w-[40rem] max-w-full flex-col gap-3 rounded-xl border border-border-color bg-bg-secondary p-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-text-primary">
              <History size={ICON.md} className="shrink-0 text-pick" />
              {t("atlas.batch.history")}
            </h2>
            <p className="text-xs text-text-secondary">{t("atlas.batch.historyDesc")}</p>
          </div>
          <IconButton icon={X} label={t("atlas.close")} disabled={undoing} onClick={onClose} />
        </div>

        {error && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

        {batches.length === 0 && (
          <p className="py-8 text-center text-sm text-text-secondary">{t("atlas.batch.historyEmpty")}</p>
        )}
        <div className="min-h-0 overflow-y-auto">
          {batches.map((b) => (
            <div key={b.batchId} className="flex items-center gap-3 border-b border-border-color py-2.5 text-sm last:border-b-0">
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium text-text-primary">
                  {t("atlas.batch.historyRow", { photos: b.records, species: b.species })}
                </span>
                <span className="truncate text-xs text-text-tertiary" title={b.folder ?? undefined}>
                  {new Date(b.recordedAt).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })}
                  {b.folder && ` · ${b.folder}`}
                </span>
              </div>
              {asking === b.batchId ? (
                <>
                  {/* 「取消」放在「撤销」原来的位置，双击不会误删 / Cancel takes the place of Undo, so a double click removes nothing */}
                  <Button size="sm" variant="danger" disabled={undoing} onClick={() => void undo(b.batchId)}>
                    {t("atlas.batch.undoConfirm", { count: b.records })}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={undoing} onClick={() => setAsking(null)}>
                    {t("atlas.cancel")}
                  </Button>
                </>
              ) : (
                <Button size="sm" variant="ghost" icon={Undo2} disabled={undoing} onClick={() => setAsking(b.batchId)}>
                  {t("atlas.batch.undoShort")}
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
