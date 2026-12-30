import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import clsx from "clsx";
import type { Language } from "../i18n";
import { atlasErrorText, atlasSearchSpecies, speciesName, type SpeciesInfo } from "./atlasApi";

interface Props {
  open: boolean;
  onPick: (sp: SpeciesInfo) => void;
  onClose: () => void;
  /** Optional quick suggestions shown before typing (e.g. AI Top-3). */
  suggested?: readonly SpeciesInfo[];
}

/** Modal species search (Chinese / English / pinyin / scientific name). */
export function SpeciesPicker({ open, onPick, onClose, suggested }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as Language;
  const [q, setQ] = useState("");
  const [found, setFound] = useState<SpeciesInfo[]>([]);
  const [cursor, setCursor] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const settled = useRef("");
  const listRef = useRef<HTMLUListElement>(null);

  const sugg = suggested ?? [];
  const results = q.trim() ? found : sugg;

  useEffect(() => {
    if (open) {
      setQ("");
      setFound([]);
      setCursor(0);
      setError(null);
      settled.current = "";
    }
  }, [open]);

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
      atlasSearchSpecies(query)
        .then((r) => {
          if (mine !== seq.current) return;
          settled.current = query;
          setFound(r);
          setCursor(0);
          setError(null);
        })
        .catch((e) => mine === seq.current && setError(atlasErrorText(e, t)));
    }, 140);
    return () => window.clearTimeout(timer);
  }, [q, open, t]);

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
      setCursor((c) => Math.min(Math.max(0, results.length - 1), c + 1));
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
        if (hit) onPick(hit);
        return;
      }
      if (settled.current === query) {
        const hit = results[cursor];
        if (hit) onPick(hit);
        return;
      }
      const mine = ++seq.current;
      atlasSearchSpecies(query)
        .then((r) => {
          if (mine !== seq.current) return;
          settled.current = query;
          setFound(r);
          setCursor(0);
          if (r[0]) onPick(r[0]);
        })
        .catch((err) => mine === seq.current && setError(atlasErrorText(err, t)));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 pt-[12vh]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        data-species-picker=""
        aria-label={t("atlas.picker.title")}
        className="flex max-h-[70vh] w-[34rem] max-w-[92vw] flex-col gap-2 rounded-lg border border-border-color bg-bg-secondary p-3 shadow-xl"
      >
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("atlas.picker.placeholder")}
          className="h-9 rounded-md bg-bg-primary px-3 text-sm text-text-primary outline-none focus:ring-1 focus:ring-accent"
        />
        {error && <p className="text-xs text-reject">{error}</p>}
        {q.trim() && results.length === 0 && !error && (
          <p className="px-1 text-sm text-text-secondary">{t("atlas.picker.noResults")}</p>
        )}
        <ul ref={listRef} className="min-h-0 overflow-y-auto">
          {results.map((s, i) => (
            <li key={s.classId}>
              <button
                type="button"
                onMouseMove={() => setCursor(i)}
                onClick={() => onPick(s)}
                className={clsx(
                  "flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left",
                  i === cursor ? "bg-card-active" : "hover:bg-card-active/60",
                )}
              >
                <span className="text-sm text-text-primary">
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
