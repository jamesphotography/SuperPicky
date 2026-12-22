import { errorText } from "../errorText";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import type { Language } from "../i18n";
import { speciesName, statsSearchSpecies, statsSpeciesInfo, type SpeciesInfo, statsErrorText } from "./statsApi";

interface Props {
  open: boolean;
  onPick: (classId: number) => void;
  onClose: () => void;
  /** Species listed first (and shown before anything is typed), e.g. SuperPicky's other guess. */
  suggested?: readonly number[];
}

/** `first` ids to the top, the rest in order. */
function suggestedFirst(list: readonly SpeciesInfo[], first: readonly number[]): SpeciesInfo[] {
  return [...list.filter((s) => first.includes(s.classId)), ...list.filter((s) => !first.includes(s.classId))];
}

/** Modal species search (Chinese / English / pinyin / scientific name). ↑/↓/Enter pick, Esc or an outside click closes. */
export function SpeciesPicker({ open, onPick, onClose, suggested }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [q, setQ] = useState("");
  const [found, setFound] = useState<SpeciesInfo[]>([]);
  const [sugg, setSugg] = useState<SpeciesInfo[]>([]);
  const [cursor, setCursor] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  /** The query the current `results` belong to. */
  const settled = useRef("");
  const listRef = useRef<HTMLUListElement>(null);
  const suggKey = (suggested ?? []).join(",");
  const results = q.trim() ? suggestedFirst(found, suggested ?? []) : sugg;

  useEffect(() => {
    if (open) {
      setQ("");
      setFound([]);
      setCursor(0);
      setError(null);
    }
  }, [open]);

  useEffect(() => {
    if (!open || !suggKey) {
      setSugg([]);
      return;
    }
    let stale = false;
    const ids = suggKey.split(",").map(Number);
    statsSpeciesInfo(ids)
      .then((r) => !stale && setSugg(suggestedFirst(r, ids)))
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [open, suggKey]);

  useEffect(() => {
    if (!open) return;
    const query = q.trim();
    const mine = ++seq.current;
    if (!query) {
      settled.current = "";
      setFound([]);
      return;
    }
    const timer = window.setTimeout(() => {
      statsSearchSpecies(query)
        .then((r) => {
          if (mine !== seq.current) return;
          settled.current = query;
          setFound(r);
          setCursor(0);
          setError(null);
        })
        .catch((e) => mine === seq.current && setError(statsErrorText(e, t)));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [q, open]);

  useEffect(() => {
    listRef.current?.children[cursor]?.scrollIntoView({ block: "nearest" });
  }, [cursor]);

  if (!open) return null;

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      setCursor((c) => Math.min(results.length - 1, c + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setCursor((c) => Math.max(0, c - 1));
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      const query = q.trim();
      if (!query) {
        const hit = sugg[cursor];
        if (hit) onPick(hit.classId);
        return;
      }
      if (settled.current === query) {
        const hit = results[cursor];
        if (hit) onPick(hit.classId);
        return;
      }
      // The debounce has not fired yet: search now and pick from the fresh results only.
      const mine = ++seq.current;
      statsSearchSpecies(query)
        .then((r) => {
          if (mine !== seq.current) return;
          settled.current = query;
          setFound(r);
          setCursor(0);
          const first = suggestedFirst(r, suggested ?? [])[0];
          if (first) onPick(first.classId);
        })
        .catch((err) => mine === seq.current && setError(errorText(err)));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[12vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div role="dialog" data-species-picker="" aria-label={t("stats.picker.title")} className="flex max-h-[70vh] w-[34rem] max-w-[92vw] flex-col gap-2 rounded-lg bg-bg-secondary p-3 shadow-xl">
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("stats.picker.placeholder")}
          className="h-9 rounded-md bg-bg-primary px-3 text-sm outline-none focus:ring-1 focus:ring-accent"
        />
        {error && <p className="text-xs text-reject">{error}</p>}
        {q.trim() && results.length === 0 && !error && (
          <p className="px-1 text-sm text-text-secondary">{t("stats.picker.noResults")}</p>
        )}
        <ul ref={listRef} className="min-h-0 overflow-y-auto">
          {results.map((s, i) => (
            <li key={s.classId}>
              <button
                type="button"
                onMouseMove={() => setCursor(i)}
                onClick={() => onPick(s.classId)}
                className={clsx(
                  "flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left",
                  i === cursor ? "bg-card-active" : "hover:bg-card-active/60",
                )}
              >
                <span className="text-sm">
                  {speciesName(s, lang)}
                  {lang !== "en" && <span className="ml-2 text-text-secondary">{s.en}</span>}
                </span>
                <span className="text-xs text-text-tertiary">
                  {[s.sci, lang === "en" ? s.familyEn : (s.familyZh ?? s.familyEn)].filter(Boolean).join(" · ")}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
