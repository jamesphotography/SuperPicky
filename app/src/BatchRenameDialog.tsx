import { errorText } from "./errorText";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ArrowRight, Check, FileText, Replace } from "lucide-react";
import clsx from "clsx";
import {
  renameApply,
  renameReadTokens,
  type Entry,
  type ExtCase,
  type RenameReport,
  type RenameTokenItem,
  type SuperPickyRecord,
} from "./api";
import {
  BUILTIN_RENAME_PRESETS,
  DEFAULT_RENAME_OPTIONS,
  RENAME_TOKENS,
  buildRenamePreview,
  type ConflictMode,
  type RenameOptions,
  type RenameRowInput,
} from "./batchRename";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { flushMarks, getMark } from "./marks";
import { useEscape } from "./metadata/shared";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, ICON } from "./ui";

const LAST_OPTS_KEY = "bv.batchRenameOpts";

function loadSavedOpts(): RenameOptions {
  try {
    const raw = localStorage.getItem(LAST_OPTS_KEY);
    if (raw) {
      return { ...DEFAULT_RENAME_OPTIONS, ...JSON.parse(raw) };
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_RENAME_OPTIONS;
}

const FIELD_CLS =
  "rounded-lg border border-border-color bg-bg-primary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none";

export interface BatchRenameDialogProps {
  generation: number;
  indices: number[];
  entries: Entry[];
  spRecords: (SuperPickyRecord | null)[] | null;
  /** Runs before any file is renamed; throws when the photos may not be changed now. */
  beforeApply: () => Promise<void>;
  onClose: () => void;
  onRenamed: (report: RenameReport) => void;
}

export function BatchRenameDialog({
  generation,
  indices,
  entries,
  spRecords,
  beforeApply,
  onClose,
  onRenamed,
}: BatchRenameDialogProps) {
  const { t } = useTranslation();
  const [opts, setOpts] = useState<RenameOptions>(loadSavedOpts);
  const [showReplace, setShowReplace] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tokens, setTokens] = useState<RenameTokenItem[]>([]);
  const [existingByDir, setExistingByDir] = useState<Record<string, string[]>>({});
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const templateInputRef = useRef<HTMLInputElement>(null);

  useEscape(() => {
    if (!applying) onClose();
  });

  // Persist user's last template/options (except one-off find/replace)
  useEffect(() => {
    try {
      const { findText: _f, replaceText: _r, ...persistable } = opts;
      localStorage.setItem(LAST_OPTS_KEY, JSON.stringify(persistable));
    } catch {
      // ignore
    }
  }, [opts]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(null);
    const reqItems: [number, string[]][] = indices.map((i) => [i, entries[i]?.sidecars ?? []]);
    renameReadTokens(generation, reqItems)
      .then((res) => {
        if (!alive) return;
        setTokens(res.items);
        setExistingByDir(res.existingByDir);
        setLoading(false);
      })
      .catch((e) => {
        if (!alive) return;
        setLoadError(errorText(e));
        setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [generation, indices, entries]);

  const rowInputs = useMemo<RenameRowInput[]>(
    () =>
      tokens.map((tok) => ({
        token: tok,
        mtimeSec: entries[tok.index]?.mtime ?? 0,
        sp: spRecords?.[tok.index] ?? null,
        rating: getMark(tok.index).rating,
      })),
    [tokens, entries, spRecords],
  );

  const preview = useMemo(
    () => buildRenamePreview(rowInputs, existingByDir, opts),
    [rowInputs, existingByDir, opts],
  );

  const stats = useMemo(() => {
    let ready = 0;
    let suffixed = 0;
    let conflicts = 0;
    let invalid = 0;
    let unchanged = 0;
    let companions = 0;
    for (const r of preview) {
      if (r.status === "ok") {
        ready++;
        companions += r.companions.length;
      } else if (r.status === "suffixed") {
        ready++;
        suffixed++;
        companions += r.companions.length;
      } else if (r.status === "conflict") {
        conflicts++;
      } else if (r.status === "invalid") {
        invalid++;
      } else {
        unchanged++;
      }
    }
    return { ready, suffixed, conflicts, invalid, unchanged, companions };
  }, [preview]);

  const insertToken = (tok: string) => {
    const el = templateInputRef.current;
    if (!el) {
      setOpts((o) => ({ ...o, template: o.template + tok }));
      return;
    }
    const start = el.selectionStart ?? opts.template.length;
    const end = el.selectionEnd ?? opts.template.length;
    const next = opts.template.slice(0, start) + tok + opts.template.slice(end);
    setOpts((o) => ({ ...o, template: next }));
    window.requestAnimationFrame(() => {
      el.focus();
      const pos = start + tok.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const canApply = !loading && !applying && stats.ready > 0 && stats.invalid === 0;

  const handleApply = async () => {
    if (!canApply) return;
    setApplying(true);
    setApplyError(null);
    try {
      await beforeApply();
      await flushMarks();
      const applyItems = preview
        .filter((r) => r.status === "ok" || r.status === "suffixed")
        .map((r) => ({
          index: r.index,
          pairedExts: entries[r.index]?.sidecars ?? [],
          newStem: r.newStem,
          extCase: opts.extCase,
        }));
      const report = await renameApply(generation, applyItems, getSuperPickyConfig());
      onRenamed(report);
      onClose();
    } catch (e) {
      setApplyError(e === "cullUnfinished" ? t("batchRename.cullUnfinished") : errorText(e));
      setApplying(false);
    }
  };

  const activePresetId =
    BUILTIN_RENAME_PRESETS.find((p) => p.template === opts.template)?.id ?? "";

  return (
    <DialogShell
      title={t("batchRename.title")}
      onClose={() => {
        if (!applying) onClose();
      }}
      widthClass={DIALOG_WIDTH.panel}
      expandable
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 text-sm text-text-primary">
        {/* Template & Preset Bar */}
        <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={activePresetId}
              onChange={(e) => {
                const found = BUILTIN_RENAME_PRESETS.find((p) => p.id === e.target.value);
                if (found) setOpts((o) => ({ ...o, template: found.template }));
              }}
              className={clsx(FIELD_CLS, "w-52 shrink-0")}
            >
              <option value="">{t("batchRename.customTemplate")}</option>
              {BUILTIN_RENAME_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.labelKey ? t(p.labelKey) : p.name}
                </option>
              ))}
            </select>
            <input
              ref={templateInputRef}
              type="text"
              value={opts.template}
              onChange={(e) => setOpts((o) => ({ ...o, template: e.target.value }))}
              placeholder="{date}_{species}_{seq:0001}"
              className={clsx(FIELD_CLS, "flex-1 min-w-60 font-mono")}
            />
            <button
              type="button"
              onClick={() => setShowReplace((v) => !v)}
              className={clsx(
                "inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs transition-colors",
                showReplace || opts.findText
                  ? "border-accent bg-select text-text-primary font-medium"
                  : "border-border-color bg-bg-primary text-text-secondary hover:text-text-primary",
              )}
            >
              <Replace size={ICON.xs} />
              {t("batchRename.findReplaceToggle")}
            </button>
          </div>

          {/* Clickable EXIF / Bird Token Chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-text-tertiary mr-1">
              {t("batchRename.insertToken")}:
            </span>
            {RENAME_TOKENS.map((tok) => (
              <button
                key={tok}
                type="button"
                onClick={() => insertToken(tok)}
                title={t(`batchRename.tokenTip.${tok.replace(/[{}:0-9-]/g, "")}`, {
                  defaultValue: tok,
                })}
                className="rounded-md border border-border-color bg-bg-secondary px-2 py-1 font-mono text-xs text-text-secondary hover:bg-surface hover:text-text-primary transition-colors"
              >
                {tok}
              </button>
            ))}
          </div>

          {/* Sequence / Extension / Conflict controls */}
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border-color pt-3 text-xs text-text-secondary">
            <label className="flex items-center gap-1.5">
              <span>{t("batchRename.seqStart")}</span>
              <input
                type="number"
                min={0}
                value={opts.seqStart}
                onChange={(e) =>
                  setOpts((o) => ({ ...o, seqStart: Math.max(0, Number(e.target.value) || 0) }))
                }
                className="w-16 rounded border border-border-color bg-bg-primary px-2 py-1 text-xs text-text-primary"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span>{t("batchRename.seqStep")}</span>
              <input
                type="number"
                min={1}
                value={opts.seqStep}
                onChange={(e) =>
                  setOpts((o) => ({ ...o, seqStep: Math.max(1, Number(e.target.value) || 1) }))
                }
                className="w-14 rounded border border-border-color bg-bg-primary px-2 py-1 text-xs text-text-primary"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span>{t("batchRename.extCaseLabel")}</span>
              <select
                value={opts.extCase}
                onChange={(e) => setOpts((o) => ({ ...o, extCase: e.target.value as ExtCase }))}
                className="rounded border border-border-color bg-bg-primary px-2 py-1 text-xs text-text-primary"
              >
                <option value="keep">{t("batchRename.extKeep")}</option>
                <option value="lower">{t("batchRename.extLower")}</option>
                <option value="upper">{t("batchRename.extUpper")}</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span>{t("batchRename.conflictLabel")}</span>
              <select
                value={opts.conflictMode}
                onChange={(e) =>
                  setOpts((o) => ({ ...o, conflictMode: e.target.value as ConflictMode }))
                }
                className="rounded border border-border-color bg-bg-primary px-2 py-1 text-xs text-text-primary"
              >
                <option value="autoSuffix">{t("batchRename.conflictAutoSuffix")}</option>
                <option value="skip">{t("batchRename.conflictSkip")}</option>
              </select>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={opts.replaceSpaces}
                onChange={(e) => setOpts((o) => ({ ...o, replaceSpaces: e.target.checked }))}
              />
              {t("batchRename.replaceSpaces")}
            </label>
          </div>

          {/* Optional Find & Replace Row */}
          {showReplace && (
            <div className="flex flex-wrap items-center gap-3 border-t border-border-color pt-3 text-xs">
              <input
                type="text"
                value={opts.findText}
                onChange={(e) => setOpts((o) => ({ ...o, findText: e.target.value }))}
                placeholder={t("batchRename.findPlaceholder")}
                className={clsx(FIELD_CLS, "flex-1 min-w-40 py-1.5 text-xs")}
              />
              <ArrowRight size={ICON.xs} className="text-text-tertiary shrink-0" />
              <input
                type="text"
                value={opts.replaceText}
                onChange={(e) => setOpts((o) => ({ ...o, replaceText: e.target.value }))}
                placeholder={t("batchRename.replacePlaceholder")}
                className={clsx(FIELD_CLS, "flex-1 min-w-40 py-1.5 text-xs")}
              />
              <label className="flex items-center gap-1.5 text-text-secondary cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={opts.findCaseSensitive}
                  onChange={(e) => setOpts((o) => ({ ...o, findCaseSensitive: e.target.checked }))}
                />
                {t("batchRename.caseSensitive")}
              </label>
            </div>
          )}
        </div>

        {loadError && (
          <div className="rounded-lg border border-reject bg-surface px-4 py-3 text-sm text-reject">
            {loadError}
          </div>
        )}

        {/* Live Preview Table */}
        <div className="flex-1 min-h-56 overflow-y-auto rounded-xl border border-border-color bg-bg-primary/50">
          {loading ? (
            <div className="py-16 text-center text-sm text-text-tertiary">
              {t("batchRename.loadingTokens", { count: indices.length })}
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-sm">
              <thead className="sticky top-0 z-10 border-b border-border-color bg-bg-secondary text-xs text-text-tertiary">
                <tr>
                  <th className="w-10 px-3 py-2 font-medium">#</th>
                  <th className="px-3 py-2 font-medium">{t("batchRename.colOld")}</th>
                  <th className="w-6 px-1 py-2" />
                  <th className="px-3 py-2 font-medium">{t("batchRename.colNew")}</th>
                  <th className="w-24 px-3 py-2 text-right font-medium">
                    {t("batchRename.colStatus")}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-color">
                {preview.map((row, i) => (
                  <tr key={row.index} className="hover:bg-surface/60 transition-colors">
                    <td className="px-3 py-2 font-mono text-xs text-text-tertiary tabular">
                      {i + 1}
                    </td>
                    <td className="px-3 py-2 min-w-0 max-w-64">
                      <div className="truncate font-mono text-xs text-text-secondary" title={row.oldFileName}>
                        {row.oldFileName}
                      </div>
                      {row.companions.length > 0 && (
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {row.companions.map((c) => {
                            const dotIdx = c.lastIndexOf(".");
                            const badge = dotIdx >= 0 ? c.slice(dotIdx).toUpperCase() : c;
                            return (
                              <span
                                key={c}
                                title={c}
                                className="rounded bg-surface px-1 py-0.5 text-2xs text-text-tertiary"
                              >
                                +{badge.replace(/^\./, "")}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </td>
                    <td className="px-1 py-2 text-center text-text-tertiary">
                      <ArrowRight size={ICON.xs} />
                    </td>
                    <td className="px-3 py-2 min-w-0 max-w-72">
                      <div
                        className={clsx(
                          "truncate font-mono text-xs",
                          row.status === "conflict" || row.status === "invalid"
                            ? "text-reject"
                            : row.status === "unchanged"
                              ? "text-text-tertiary"
                              : "font-medium text-text-primary",
                        )}
                        title={row.newFileName}
                      >
                        {row.newFileName || "—"}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap text-xs">
                      {row.status === "ok" && (
                        <span className="text-success">{t("batchRename.statusOk")}</span>
                      )}
                      {row.status === "suffixed" && (
                        <span className="text-warning">{t("batchRename.statusSuffixed")}</span>
                      )}
                      {row.status === "unchanged" && (
                        <span className="text-text-tertiary">{t("batchRename.statusUnchanged")}</span>
                      )}
                      {row.status === "conflict" && (
                        <span className="inline-flex items-center gap-1 text-reject">
                          <AlertTriangle size={ICON.xs} />
                          {t("batchRename.statusConflict")}
                        </span>
                      )}
                      {row.status === "invalid" && (
                        <span className="text-reject">{t("batchRename.statusInvalid")}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {applyError && (
          <div className="rounded-lg border border-reject bg-surface px-4 py-2.5 text-sm text-reject">
            {applyError}
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-color pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
            <FileText size={ICON.sm} className="text-text-tertiary shrink-0" />
            <span>
              {t("batchRename.summary", {
                count: stats.ready,
                companions: stats.companions,
              })}
            </span>
            {stats.conflicts > 0 && (
              <span className="text-reject">
                · {t("batchRename.summaryConflicts", { count: stats.conflicts })}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <Button variant="ghost" onClick={onClose} disabled={applying}>
              {t("exifEditor.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleApply()}
              disabled={!canApply}
            >
              <Check size={ICON.sm} />
              {applying
                ? t("batchRename.applying")
                : t("batchRename.applyBtn", { count: stats.ready })}
            </Button>
          </div>
        </div>
      </div>
    </DialogShell>
  );
}
