import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, Cpu, RefreshCw, Search, Terminal } from "lucide-react";
import clsx from "clsx";
import {
  exiftoolInspect,
  exiftoolProbe,
  type ExifField,
  type ExifInspectResult,
  type ExifToolStatus,
} from "./api";
import { filterInspectFields } from "./exifEditor";
import { Button, ICON } from "./ui";

const IS_MAC = navigator.userAgent.includes("Mac");

interface Props {
  generation: number;
  indices: number[];
  entryNames: string[];
}

export function ExifInspectorTab({ generation, indices, entryNames }: Props) {
  const { t } = useTranslation();
  const [selectedPos, setSelectedPos] = useState(0);
  const [probe, setProbe] = useState<ExifToolStatus | null>(null);
  const [probeSeq, setProbeSeq] = useState(0);
  const [data, setData] = useState<ExifInspectResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeGroup, setActiveGroup] = useState<string>("ALL");
  const [query, setQuery] = useState("");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const targetIdx = indices[Math.min(selectedPos, Math.max(0, indices.length - 1))];

  useEffect(() => {
    setSelectedPos(0);
  }, [generation, indices]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setData(null);

    void exiftoolProbe()
      .then(async (status) => {
        if (!alive) return;
        setProbe(status);
        if (!status.available || targetIdx === undefined) {
          setLoading(false);
          return;
        }
        const res = await exiftoolInspect(generation, targetIdx);
        if (!alive) return;
        setData(res);
        setLoading(false);
      })
      .catch((e) => {
        if (!alive) return;
        setError(String(e));
        setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [generation, targetIdx, probeSeq]);

  const filteredFields = useMemo<ExifField[]>(
    () => (data ? filterInspectFields(data.groups, activeGroup, query) : []),
    [data, activeGroup, query],
  );

  const copyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1400);
    });
  };

  const installCmd = IS_MAC
    ? "brew install exiftool"
    : "winget install OliverBetz.ExifTool";

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-text-tertiary">
        {t("exifEditor.inspectLoading")}
      </div>
    );
  }

  if (probe && !probe.available) {
    return (
      <div className="rounded-xl border border-border-color bg-bg-primary/60 p-6 space-y-4">
        <div className="flex items-start gap-3">
          <Terminal size={ICON.lg} className="shrink-0 text-warning mt-0.5" />
          <div className="space-y-1.5">
            <div className="text-base font-semibold text-text-primary">
              {t("exifEditor.exiftoolMissingTitle")}
            </div>
            <p className="text-sm leading-relaxed text-text-secondary">
              {t("exifEditor.exiftoolMissingDesc")}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 rounded-lg border border-border-color bg-bg-secondary px-3.5 py-2.5 font-mono text-sm text-text-primary">
          <span className="truncate">{installCmd}</span>
          <button
            type="button"
            onClick={() => copyText("install", installCmd)}
            className="shrink-0 inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-text-secondary hover:bg-surface hover:text-text-primary"
          >
            {copiedKey === "install" ? (
              <>
                <Check size={ICON.xs} className="text-success" />
                {t("send.copied")}
              </>
            ) : (
              <>
                <Copy size={ICON.xs} />
                {t("exifEditor.copy")}
              </>
            )}
          </button>
        </div>
        <div className="flex justify-end">
          <Button variant="secondary" onClick={() => setProbeSeq((s) => s + 1)}>
            <RefreshCw size={ICON.sm} />
            {t("exifEditor.retryProbe")}
          </Button>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-reject bg-surface px-4 py-3 text-sm text-reject">
        {error}
      </div>
    );
  }

  if (!data) return null;

  return (
    <div className="space-y-4">
      {/* Top bar: multi-photo switcher + ExifTool version badge */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {indices.length > 1 ? (
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="shrink-0 text-sm text-text-secondary">
              {t("exifEditor.inspectPhoto")}:
            </span>
            <select
              value={selectedPos}
              onChange={(e) => {
                setSelectedPos(Number(e.target.value));
                setActiveGroup("ALL");
              }}
              className="flex-1 min-w-44 rounded-lg border border-border-color bg-bg-primary px-3 py-1.5 text-sm text-text-primary focus:border-accent focus:outline-none"
            >
              {indices.map((idx, pos) => (
                <option key={idx} value={pos}>
                  {entryNames[pos] ?? `#${idx + 1}`}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="text-sm text-text-secondary">
            {t("exifEditor.totalTags", { count: data.totalTags })}
          </div>
        )}
        <div className="flex items-center gap-2">
          {probe?.version && (
            <span className="inline-flex items-center gap-1 rounded-md bg-bg-primary px-2 py-1 text-xs text-text-tertiary border border-border-color">
              <Cpu size={ICON.xs} />
              ExifTool {probe.version}
            </span>
          )}
          <button
            type="button"
            onClick={() =>
              copyText(
                "all-json",
                JSON.stringify(
                  Object.fromEntries(filteredFields.map((f) => [`${f.group}:${f.tag}`, f.value])),
                  null,
                  2,
                ),
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-color bg-bg-primary px-2.5 py-1 text-xs text-text-secondary hover:bg-surface hover:text-text-primary transition-colors"
          >
            {copiedKey === "all-json" ? (
              <>
                <Check size={ICON.xs} className="text-success" />
                {t("send.copied")}
              </>
            ) : (
              <>
                <Copy size={ICON.xs} />
                {t("exifEditor.copyJson")}
              </>
            )}
          </button>
        </div>
      </div>

      {/* Birding / Camera MakerNotes Highlights */}
      {data.highlights.length > 0 && (
        <div className="rounded-xl border border-border-color bg-bg-primary/60 p-4 space-y-2.5">
          <div className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
            {t("exifEditor.highlightsTitle")}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
            {data.highlights.map((h) => {
              const k = `hl:${h.key}`;
              return (
                <button
                  key={h.key}
                  type="button"
                  onClick={() => copyText(k, h.value)}
                  title={`${h.group}:${h.tag} — ${t("exifEditor.clickToCopy")}`}
                  className="flex flex-col items-start gap-0.5 rounded-lg border border-border-color bg-bg-secondary/80 px-3 py-2 text-left hover:bg-surface transition-colors"
                >
                  <span className="flex w-full items-center justify-between gap-1 text-xs text-text-tertiary">
                    <span className="truncate">{t(`exifEditor.hl.${h.key}`, { defaultValue: h.tag })}</span>
                    {copiedKey === k && <Check size={ICON.xs} className="shrink-0 text-success" />}
                  </span>
                  <span className="w-full truncate text-sm font-medium text-text-primary">
                    {h.value}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Search + Group Filter Pills */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search
            size={ICON.sm}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-tertiary"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("exifEditor.inspectSearchPlaceholder")}
            className="w-full rounded-lg border border-border-color bg-bg-primary pl-9 pr-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveGroup("ALL")}
            className={clsx(
              "rounded-md px-2.5 py-1 text-xs transition-colors",
              activeGroup === "ALL"
                ? "bg-select text-text-primary font-medium"
                : "border border-border-color bg-bg-primary text-text-secondary hover:text-text-primary",
            )}
          >
            {t("exifEditor.groupAll")} ({data.totalTags})
          </button>
          {data.groups.map((g) => (
            <button
              key={g.name}
              type="button"
              onClick={() => setActiveGroup(g.name)}
              className={clsx(
                "rounded-md px-2.5 py-1 text-xs transition-colors",
                activeGroup === g.name
                  ? "bg-select text-text-primary font-medium"
                  : "border border-border-color bg-bg-primary text-text-secondary hover:text-text-primary",
              )}
            >
              {g.name} ({g.fields.length})
            </button>
          ))}
        </div>
      </div>

      {/* Full Tag Table */}
      <div className="rounded-xl border border-border-color bg-bg-primary/50 overflow-hidden">
        {filteredFields.length === 0 ? (
          <div className="py-10 text-center text-sm text-text-tertiary">
            {t("exifEditor.inspectNoMatch")}
          </div>
        ) : (
          <div className="divide-y divide-border-color">
            {filteredFields.map((f, i) => {
              const rowKey = `${f.group}:${f.tag}:${i}`;
              return (
                <div
                  key={rowKey}
                  className="group flex items-start gap-3 px-3.5 py-2 text-sm hover:bg-surface/60 transition-colors"
                >
                  <div className="w-48 shrink-0 min-w-0">
                    <div className="truncate font-mono text-xs text-text-secondary" title={f.tag}>
                      {f.tag}
                    </div>
                    {activeGroup === "ALL" && (
                      <div className="text-2xs text-text-tertiary">{f.group}</div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1 break-words text-sm text-text-primary">
                    {f.value}
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(rowKey, f.value)}
                    title={t("exifEditor.clickToCopy")}
                    className="shrink-0 rounded p-1 text-text-tertiary opacity-0 group-hover:opacity-100 hover:bg-surface hover:text-text-primary transition-opacity"
                  >
                    {copiedKey === rowKey ? (
                      <Check size={ICON.xs} className="text-success" />
                    ) : (
                      <Copy size={ICON.xs} />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
