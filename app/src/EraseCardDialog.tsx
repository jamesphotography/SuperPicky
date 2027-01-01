import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { ingestErase, ingestEraseCheck, type EraseCard, type EraseReport, type IngestReport } from "./api";
import { errorText } from "./errorText";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { eraseLosses, formatBytes } from "./ingest";
import { Button, ErrorBanner } from "./ui";

/**
 * 清空存储卡的确认框：写明是哪张卡、哪些文件没有安全副本，用户勾选「我已确认」后才能清空。
 * 勾选不会记住，每次都要重新确认。
 *
 * Confirms emptying the card: which card, and which files have no checked copy. The user must tick
 * "I have checked" every time; the tick is never remembered.
 */
export function EraseCardDialog({
  paths,
  report,
  onDone,
  onClose,
}: {
  paths: string[];
  report: IngestReport;
  onDone: (result: EraseReport) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [cards, setCards] = useState<EraseCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [erasing, setErasing] = useState(false);

  const explain = (e: unknown): string => {
    const raw = errorText(e);
    if (raw === "notCard") return t("ingest.erase.errNotCard");
    if (raw === "changed") return t("ingest.erase.errChanged");
    if (raw === "destOnCard") return t("ingest.erase.errDestOnCard");
    if (raw === "busy") return t("ingest.errBusy");
    if (raw.startsWith("foreign:")) return t("ingest.erase.errForeign", { names: raw.slice("foreign:".length) });
    return raw;
  };

  useEffect(() => {
    let live = true;
    ingestEraseCheck(paths).then(
      (c) => live && setCards(c),
      (e) => live && setError(explain(e)),
    );
    return () => {
      live = false;
    };
    // Checked once, when the dialog opens; the backend checks again before deleting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const erase = async () => {
    setErasing(true);
    try {
      onDone(await ingestErase(paths));
    } catch (e) {
      setError(explain(e));
      setErasing(false);
    }
  };

  const close = () => !erasing && onClose();
  const losses = eraseLosses(report);
  return (
    <DialogShell title={t("ingest.erase.title")} onClose={close} widthClass={DIALOG_WIDTH.confirm}>
      <div className="flex flex-col gap-3 text-sm">
        {error ? (
          <ErrorBanner message={error} />
        ) : !cards ? (
          <div className="text-text-tertiary">{t("ingest.erase.checking")}</div>
        ) : (
          <>
            <ul className="m-0 list-none space-y-1 p-0 text-text-primary">
              {cards.map((c) => (
                <li key={c.path}>
                  <span className="font-semibold">{c.name}</span>{" "}
                  <span className="text-text-secondary">
                    {t("ingest.erase.cardInfo", {
                      total: formatBytes(c.totalBytes),
                      count: c.files,
                      size: formatBytes(c.bytes),
                    })}
                  </span>
                </li>
              ))}
            </ul>
            <div className="text-text-secondary">{t("ingest.erase.body")}</div>
            {losses.length > 0 && (
              <div className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-warning">
                <div className="font-semibold">{t("ingest.erase.lossTitle")}</div>
                <ul className="mt-1 mb-0 list-disc space-y-0.5 pl-5">
                  {losses.map((l) => (
                    <li key={l.kind}>{t(`ingest.erase.loss.${l.kind}`, { count: l.count })}</li>
                  ))}
                </ul>
              </div>
            )}
            <label className="flex cursor-pointer items-start gap-2 text-text-primary">
              <input
                type="checkbox"
                className="mt-1"
                checked={confirmed}
                disabled={erasing}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              <span>{t("ingest.erase.confirm")}</span>
            </label>
          </>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="secondary" disabled={erasing} onClick={close}>
            {t("ingest.cancel")}
          </Button>
          {!error && (
            <Button
              variant="danger"
              icon={Trash2}
              disabled={!cards || !confirmed || erasing}
              onClick={() => void erase()}
            >
              {erasing ? t("ingest.erase.running") : t("ingest.erase.action")}
            </Button>
          )}
        </div>
      </div>
    </DialogShell>
  );
}
