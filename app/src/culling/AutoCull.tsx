/** 导入窗口里的「导入后自动选鸟」/ "Cull after importing" in the import window. */
import { useCallback, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Bird } from "lucide-react";
import type { IngestReport } from "../api";
import { importVerdict, type AutoCullResult } from "../autoCull";
import { updateIngestPrefs, useIngestPrefs } from "../ingest";
import { ICON } from "../ui";
import type { Culling } from "./types";

export interface AutoCull {
  /** 勾选项，放在「开始导入」旁 / The checkbox next to the start button. */
  option: ReactNode;
  /** 这次有没有开始选鸟，以及原因 / Whether culling started, and why not. */
  note: ReactNode;
  /** 导入开始：清掉上次的说明 / An import begins: the last note goes. */
  onStart: () => void;
  /** 导入结束；`flat` 是开始导入时的布局 / An import ended; `flat` is the layout it was started with. */
  onImported: (report: IngestReport, flat: boolean) => void;
}

type Note = AutoCullResult | { kind: "ask" | "noPhotos" | "planning" };

export function useAutoCull(
  culling: Pick<Culling, "cullImported" | "openWorkbench">,
  closeDialog: () => void,
): AutoCull {
  const { t } = useTranslation();
  const { autoCull } = useIngestPrefs();
  const [note, setNote] = useState<Note | null>(null);
  /**
   * 写入过照片但还没选的文件夹。重试只报告它自己写入的，所以要累计到开始选鸟为止。
   * Folders with new photos not culled yet. A retry reports only its own, so they add up until culling starts.
   */
  const pending = useRef({ dirs: new Set<string>(), flat: false });

  const cull = async () => {
    const { dirs, flat } = pending.current;
    pending.current = { dirs: new Set(), flat: false };
    setNote({ kind: "planning" });
    setNote(await culling.cullImported([...dirs], flat));
  };

  const onStart = useCallback(() => setNote(null), []);
  const onImported = (report: IngestReport, flat: boolean) => {
    if (!autoCull) return;
    const p = pending.current;
    for (const d of report.photoDirs) p.dirs.add(d);
    if (report.photoDirs.length > 0) p.flat ||= flat;
    const verdict = importVerdict(report, [...p.dirs]);
    if (verdict === "go") void cull();
    else setNote({ kind: verdict === "ask" ? "ask" : "noPhotos" });
  };

  const text = (n: Note): string => {
    switch (n.kind) {
      case "ask": return t("autoCull.ask");
      case "noPhotos": return t("autoCull.noPhotos");
      case "planning": return t("autoCull.planning");
      case "started": return t("autoCull.started", { count: n.photos });
      case "nothing": return t("autoCull.nothing");
      case "workbench": return t(`autoCull.reason.${n.reason}`);
    }
  };
  const showWorkbench = () => {
    culling.openWorkbench();
    closeDialog();
  };
  const action =
    note?.kind === "ask"
      ? { label: t("autoCull.cullAnyway"), run: () => void cull() }
      : note?.kind === "started"
        ? { label: t("autoCull.showProgress"), run: showWorkbench }
        : note?.kind === "workbench"
          ? { label: t("autoCull.showWorkbench"), run: showWorkbench }
          : null;

  return {
    option: (
      <label className="flex cursor-pointer items-center gap-2 text-xs text-text-primary" title={t("autoCull.optionHint")}>
        <input type="checkbox" checked={autoCull} onChange={(e) => updateIngestPrefs({ autoCull: e.target.checked })} />
        <span>{t("autoCull.option")}</span>
      </label>
    ),
    note: note && (
      <div role="status" className="flex items-center gap-2 text-xs text-text-secondary">
        <Bird size={ICON.sm} className="shrink-0 text-accent" />
        <span className="min-w-0">{text(note)}</span>
        {action && (
          <button type="button" onClick={action.run} className="shrink-0 text-accent hover:underline">
            {action.label}
          </button>
        )}
      </div>
    ),
    onStart,
    onImported,
  };
}
