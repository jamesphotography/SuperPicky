/**
 * Change the SuperPicky species of the selected photos. Pick the new species
 * by searching the species reference, or by asking SuperPicky to re-identify
 * the current photo; "every photo of this species" retags the whole species in
 * the batch (SuperPicky's whole-species merge). SuperPicky moves the files into
 * the new species folder and keeps report.db and the metadata in step; a burst
 * changes as a group.
 */
import { errorText } from "./errorText";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Plus, ScanSearch, Tag, X } from "lucide-react";
import clsx from "clsx";
import type { SpeciesRefInfo } from "./api";
import { recordCustomTag, removeCustomTag, useCustomTags } from "./customTags";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { speciesLabel, type ReidOutcome, type SpeciesCandidate, type SpeciesName } from "./spWriteback";
import { Button, ErrorBanner, ICON } from "./ui";

interface Props {
  /** Photos the change applies to. */
  count: number;
  /** 打开时就勾上「整种改掉」。Starts with "the whole species" ticked. */
  initialWhole?: boolean;
  /** Species of the current photo (may be empty). */
  current: { cn: string; en: string };
  onSearch: (q: string) => Promise<SpeciesRefInfo[]>;
  /** Re-identifies the current photo; omitted when SuperPicky cannot. */
  onReidentify?: () => Promise<ReidOutcome>;
  /** Writes the change; rejects with a message to show. */
  onApply: (species: SpeciesName, wholeSpecies: boolean) => Promise<void>;
  /** Marks the photos as not a bird; omitted when the engine cannot. */
  onMarkNoBird?: () => Promise<void>;
  onClose: () => void;
}

interface Choice extends SpeciesName {
  /** Shown in the list and the apply button. */
  label: string;
  confidence?: number | null;
  /** True when entered as a free-text custom (e.g. non-bird) tag rather than from the avian checklist. */
  isCustom?: boolean;
}

export function SpeciesEditDialog({ count, initialWhole = false, current, onSearch, onReidentify, onApply, onMarkNoBird, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Choice[]>([]);
  const [candidates, setCandidates] = useState<Choice[] | null>(null);
  const [reidBusy, setReidBusy] = useState(false);
  const [chosen, setChosen] = useState<Choice | null>(null);
  const [whole, setWhole] = useState(initialWhole);
  const [busy, setBusy] = useState(false);
  /** 「这不是鸟」点第一下只问，点第二下才写。 / The first click asks, the second one writes. */
  const [askNoBird, setAskNoBird] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const customTags = useCustomTags();
  const searchSeq = useRef(0);
  const currentLabel = speciesLabel(lang, current.cn, current.en);
  const trimmedQuery = query.trim();
  const customChoice: Choice | null = trimmedQuery
    ? { cn: trimmedQuery, en: trimmedQuery, latin: "", label: trimmedQuery, isCustom: true }
    : null;

  useEffect(() => {
    const q = query.trim();
    const seq = ++searchSeq.current;
    if (!q) {
      setResults([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void onSearch(q)
        .then((list) => {
          if (seq !== searchSeq.current) return;
          setResults(
            list.slice(0, 30).map((s) => ({
              cn: s.zh ?? "",
              en: s.en,
              latin: s.sci ?? "",
              label: speciesLabel(lang, s.zh ?? "", s.en, s.zhTw),
            })),
          );
        })
        .catch(() => seq === searchSeq.current && setResults([]));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query, onSearch, lang]);

  const reidentify = async () => {
    if (!onReidentify) return;
    setReidBusy(true);
    setError(null);
    try {
      const out = await onReidentify();
      if (out.status === "unsupported") throw new Error(out.detail ?? t("spSpecies.unsupported"));
      const photo = out.photos[0];
      if (!photo?.ok) throw new Error(photo?.error ?? out.detail ?? t("spSpecies.reidNone"));
      setCandidates(
        photo.candidates.map((c: SpeciesCandidate) => ({
          ...c,
          label: speciesLabel(lang, c.cn, c.en),
        })),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setReidBusy(false);
    }
  };

  const apply = async () => {
    if (!chosen) return;
    setBusy(true);
    setError(null);
    try {
      await onApply({ cn: chosen.cn, en: chosen.en, latin: chosen.latin }, whole);
      if (chosen.isCustom) {
        recordCustomTag(chosen.label);
      }
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const markNoBird = async () => {
    if (!onMarkNoBird) return;
    if (!askNoBird) {
      setAskNoBird(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onMarkNoBird();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      setAskNoBird(false);
    }
  };

  const row = (c: Choice, key: string) => (
    <li key={key}>
      <button
        type="button"
        className={clsx(
          "flex w-full items-baseline justify-between gap-2 rounded px-2 py-1 text-left text-sm hover:bg-bg-tertiary",
          chosen && chosen.latin === c.latin && chosen.en === c.en && "bg-accent/20 text-text-primary",
        )}
        onClick={() => setChosen(c)}
      >
        <span className="truncate">
          {c.label}
          {c.latin && <span className="ml-2 text-xs text-text-tertiary italic">{c.latin}</span>}
        </span>
        {c.confidence != null && (
          <span className="tabular shrink-0 text-xs text-text-tertiary">{Math.round(c.confidence)}%</span>
        )}
      </button>
    </li>
  );

  return (
    <DialogShell title={whole ? t("spSpecies.editWhole", { name: currentLabel }) : t("spSpecies.title", { count })} onClose={busy ? () => {} : onClose} widthClass={DIALOG_WIDTH.form}>
      <div className="flex flex-col gap-3 text-sm">
        <p className="m-0 text-text-secondary">
          {t("spSpecies.current")}: <span className="font-semibold text-text-primary">{currentLabel || "—"}</span>
        </p>
        <div className="flex gap-2">
          <input
            autoFocus
            className="min-w-0 flex-1 rounded-md border border-border-color bg-bg-primary px-2 py-1.5 text-sm text-text-primary outline-none focus:border-accent"
            placeholder={t("spSpecies.searchPlaceholder")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {onReidentify && (
            <Button variant="ghost" icon={ScanSearch} onClick={() => void reidentify()} disabled={reidBusy || busy}>
              {reidBusy ? t("spSpecies.reidentifying") : t("spSpecies.reidentify")}
            </Button>
          )}
        </div>
        {customTags.length > 0 && (
          <div className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1 text-2xs font-semibold tracking-wider text-text-tertiary uppercase">
              <Tag size={ICON.xs} />
              {t("spSpecies.customTagCloud")}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {customTags.map((tag) => {
                const selected = Boolean(
                  chosen?.isCustom && chosen.label.toLowerCase() === tag.label.toLowerCase(),
                );
                return (
                  <span
                    key={tag.label}
                    className={clsx(
                      "group inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs transition-colors",
                      selected
                        ? "border-accent bg-accent/20 text-text-primary"
                        : "border-border-color bg-bg-primary/60 text-text-secondary hover:border-accent/60 hover:text-text-primary",
                    )}
                  >
                    <button
                      type="button"
                      className="cursor-pointer"
                      onClick={() =>
                        setChosen({
                          cn: tag.label,
                          en: tag.label,
                          latin: "",
                          label: tag.label,
                          isCustom: true,
                        })
                      }
                    >
                      {tag.label}
                    </button>
                    <button
                      type="button"
                      aria-label={t("spSpecies.removeCustomTag", { name: tag.label })}
                      title={t("spSpecies.removeCustomTag", { name: tag.label })}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeCustomTag(tag.label);
                      }}
                      className="rounded-full p-0.5 text-text-tertiary opacity-60 hover:bg-surface hover:text-text-primary hover:opacity-100"
                    >
                      <X size={ICON.xs} />
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
        )}
        {candidates && (
          <div className="flex flex-col gap-1">
            <span className="text-2xs font-semibold tracking-wider text-text-tertiary uppercase">
              {t("spSpecies.candidates")}
            </span>
            {candidates.length === 0 ? (
              <span className="text-text-tertiary">{t("spSpecies.reidNone")}</span>
            ) : (
              <ul className="m-0 list-none p-0">{candidates.map((c, i) => row(c, `c${i}`))}</ul>
            )}
          </div>
        )}
        {(results.length > 0 || customChoice) && (
          <ul className="m-0 max-h-56 list-none overflow-y-auto rounded-md border border-border-color bg-bg-primary/60 p-1">
            {results.map((c, i) => row(c, `r${i}`))}
            {customChoice && (
              <li className={results.length > 0 ? "mt-1 border-t border-border-color/60 pt-1" : undefined}>
                <button
                  type="button"
                  className={clsx(
                    "flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-bg-tertiary",
                    chosen?.isCustom &&
                      chosen.label.toLowerCase() === customChoice.label.toLowerCase() &&
                      "bg-accent/20 text-text-primary",
                  )}
                  onClick={() => setChosen(customChoice)}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Plus size={ICON.xs} className="shrink-0 text-accent" />
                    <span className="truncate">
                      {t("spSpecies.useCustomTag", { name: customChoice.label })}
                    </span>
                  </span>
                  <span className="shrink-0 rounded-sm bg-surface px-1.5 py-0.5 text-2xs text-text-tertiary">
                    {t("spSpecies.customTagBadge")}
                  </span>
                </button>
              </li>
            )}
          </ul>
        )}
        {/* 整种合并要有来源鸟种；没认出鸟种时改为说明怎么多选批量改。 / A whole-species merge needs a source species; without one, explain multi-select instead. */}
        {currentLabel ? (
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={whole} disabled={busy} onChange={(e) => setWhole(e.target.checked)} />
            <span>{t("spSpecies.wholeSpecies", { name: currentLabel })}</span>
          </label>
        ) : (
          count === 1 && <p className="m-0 text-text-secondary">{t("spSpecies.multiSelectHint")}</p>
        )}
        <p className="m-0 text-xs text-text-tertiary">{t("spSpecies.note")}</p>
        {askNoBird && <p className="m-0 text-xs text-warning">{t("spSpecies.noBirdNote")}</p>}
        {error && <ErrorBanner copyText={error}>{error}</ErrorBanner>}
        <div className="flex justify-end gap-2 pt-1">
          {onMarkNoBird && (
            <Button variant={askNoBird ? "secondary" : "ghost"} className="mr-auto" onClick={() => void markNoBird()} disabled={busy}>
              {askNoBird ? t("spSpecies.noBirdConfirm", { count }) : t("spSpecies.noBird")}
            </Button>
          )}
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("batches.cancel")}
          </Button>
          <Button variant="primary" icon={Pencil} onClick={() => void apply()} disabled={!chosen || busy}>
            {busy
              ? t("spSpecies.applying")
              : chosen
                ? t("spSpecies.apply", { name: chosen.label })
                : t("spSpecies.pick")}
          </Button>
        </div>
      </div>
    </DialogShell>
  );
}
