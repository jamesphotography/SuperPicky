import { errorText } from "./errorText";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Bird, Check, Copy, Loader2, Search, ShieldAlert, X } from "lucide-react";
import {
  superpickySpeciesInfo,
  superpickySpeciesSearch,
  type SpeciesInfo,
  type SpeciesSearchItem,
} from "./api";
import { DIALOG_WIDTH, DialogShell } from "./FileOpsDialogs";
import { getSuperPickyConfig } from "./superpickyRunner";
import { ErrorBanner, ICON } from "./ui";

interface Props {
  /** 可选：打开时预填的搜索词（例如从识鸟面板候选行跳转）。Optional initial search query. */
  initialQuery?: string | null;
  /** 可选：打开时直接定位并加载详情的鸟种 key（学名）。Optional initial species key to open directly. */
  initialKey?: string | null;
  onClose: () => void;
}

/**
 * 鸟名查询对话框：顶部搜索框（300 ms 防抖、过期结果丢弃），左侧结果列表，
 * 右侧物种详情（中/英/学名均可点击复制，附拼音 / 保护等级 / 罕见度 / IUCN / 科目 / 简介）。
 *
 * Bird-name lookup dialog: debounced search (300 ms, stale responses dropped),
 * left result list, right detail pane with click-to-copy on every name.
 */
export function BirdNameLookup({ initialQuery = null, initialKey = null, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const isEnglish = i18n.language.startsWith("en");

  const [query, setQuery] = useState(initialQuery ?? initialKey ?? "");
  const [searching, setSearching] = useState(false);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [results, setResults] = useState<SpeciesSearchItem[]>([]);

  const [selectedKey, setSelectedKey] = useState<string | null>(initialKey ?? null);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoErr, setInfoErr] = useState<string | null>(null);
  const [info, setInfo] = useState<SpeciesInfo | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 搜索框 300 ms 防抖，丢弃过期回答。
  // 300 ms debounced search; stale answers are dropped.
  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setSearchErr(null);
      setSearching(false);
      return;
    }
    let stale = false;
    setSearching(true);
    setSearchErr(null);
    const timer = window.setTimeout(() => {
      void superpickySpeciesSearch(trimmed, 30, getSuperPickyConfig(i18n.language)).then(
        (res) => {
          if (stale) return;
          setResults(res.results);
          setSearching(false);
          // 如果当前未选中或原选中不在结果中，且结果非空，自动选中第一条（若不是由 initialKey 定位）
          setSelectedKey((cur) => {
            if (cur && res.results.some((r) => r.key === cur)) return cur;
            return cur ?? (res.results[0]?.key ?? null);
          });
        },
        (e) => {
          if (stale) return;
          setResults([]);
          setSearchErr(errorText(e));
          setSearching(false);
        },
      );
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query, i18n.language]);

  // 选中鸟种后拉取 species info 详情（过期回答丢弃）。
  // Fetch species info when selectedKey changes (stale answers dropped).
  useEffect(() => {
    if (!selectedKey) {
      setInfo(null);
      setInfoErr(null);
      setInfoLoading(false);
      return;
    }
    let stale = false;
    setInfoLoading(true);
    setInfoErr(null);
    void superpickySpeciesInfo(selectedKey, getSuperPickyConfig(i18n.language)).then(
      (res) => {
        if (stale) return;
        setInfo(res);
        setInfoLoading(false);
      },
      (e) => {
        if (stale) return;
        setInfo(null);
        setInfoErr(errorText(e));
        setInfoLoading(false);
      },
    );
    return () => {
      stale = true;
    };
  }, [selectedKey, i18n.language]);

  const copyValue = (field: string, value: string) => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((cur) => (cur === field ? null : cur));
      }, 1400);
    });
  };

  const rarityLabel = (tier: string | null): string | null => {
    if (!tier) return null;
    const key = `birdid.rarity.${tier}`;
    const tr = t(key);
    return tr === key ? tier : tr;
  };

  const matchLabel = (kind: string): string => {
    const key = `speciesLookup.match.${kind}`;
    const tr = t(key);
    return tr === key ? kind : tr;
  };

  const primaryOf = (item: SpeciesSearchItem): string =>
    isEnglish
      ? item.en_name || item.cn_name || item.scientific_name || item.key
      : item.cn_name || item.en_name || item.scientific_name || item.key;

  const secondaryOf = (item: SpeciesSearchItem): string | null =>
    isEnglish
      ? item.scientific_name || item.cn_name
      : item.en_name || item.scientific_name;

  return (
    <DialogShell title={t("speciesLookup.title")} onClose={onClose} widthClass={DIALOG_WIDTH.xxl} expandable>
      <div className="flex h-[min(80vh,48rem)] flex-col gap-3">
        {/* 顶部搜索框 / Top search bar */}
        <div className="relative flex items-center">
          <Search
            size={ICON.sm}
            className="pointer-events-none absolute left-2.5 text-text-tertiary"
          />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("speciesLookup.placeholder")}
            className="w-full rounded-md border border-border-color bg-bg-primary py-1.5 pl-8 pr-8 text-sm text-text-primary placeholder:text-text-tertiary focus:border-select focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSelectedKey(null);
                inputRef.current?.focus();
              }}
              title={t("speciesLookup.clear")}
              className="absolute right-2 rounded p-0.5 text-text-tertiary hover:text-text-primary"
            >
              <X size={ICON.sm} />
            </button>
          )}
        </div>

        {searchErr && <ErrorBanner compact message={searchErr} />}

        {/* 左右双栏：左结果列表 + 右详情 / Two-column layout */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 md:grid-cols-12">
          {/* 左侧列表 / Left result list */}
          <div className="flex min-h-0 flex-col gap-1 overflow-y-auto rounded-md border border-border-color bg-bg-primary/40 p-1.5 md:col-span-5">
            {searching && (
              <div className="flex items-center gap-1.5 px-2 py-2 text-xs text-text-tertiary">
                <Loader2 size={ICON.xs} className="animate-spin" />
                <span>{t("speciesLookup.searching")}</span>
              </div>
            )}

            {!searching && !query.trim() && (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 px-3 text-center text-xs text-text-tertiary">
                <Bird size={ICON.md} />
                <span>{t("speciesLookup.prompt")}</span>
              </div>
            )}

            {!searching && query.trim() && results.length === 0 && !searchErr && (
              <div className="flex h-full items-center justify-center px-3 text-center text-xs text-text-tertiary">
                {t("speciesLookup.noMatch")}
              </div>
            )}

            {results.map((item) => {
              const active = item.key === selectedKey;
              const primary = primaryOf(item);
              const secondary = secondaryOf(item);
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => setSelectedKey(item.key)}
                  className={`flex w-full flex-col gap-0.5 rounded-md border px-2.5 py-2 text-left text-xs transition-colors ${
                    active
                      ? "border-select bg-select/15"
                      : "border-transparent bg-bg-primary/60 hover:border-border-color hover:bg-bg-tertiary/60"
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium text-text-primary">{primary}</span>
                    <span className="shrink-0 rounded bg-bg-tertiary px-1 py-0.5 text-xs text-text-tertiary">
                      {matchLabel(item.match)}
                    </span>
                  </div>
                  {item.pinyin && (
                    <span className="truncate text-text-tertiary">{item.pinyin}</span>
                  )}
                  <div className="flex items-center justify-between gap-2 text-text-secondary">
                    <span className={`truncate ${isEnglish ? "italic" : ""}`}>{secondary}</span>
                    {item.ebird_code && (
                      <span className="shrink-0 font-mono text-text-tertiary">{item.ebird_code}</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* 右侧详情 / Right detail pane */}
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto rounded-md border border-border-color bg-bg-primary/40 p-3 md:col-span-7">
            {infoLoading && (
              <div className="flex h-full items-center justify-center gap-2 text-xs text-text-tertiary">
                <Loader2 size={ICON.sm} className="animate-spin" />
                <span>{t("speciesLookup.loadingDetail")}</span>
              </div>
            )}

            {!infoLoading && infoErr && <ErrorBanner compact message={infoErr} />}

            {!infoLoading && !info && !infoErr && (
              <div className="flex h-full items-center justify-center text-xs text-text-tertiary">
                {t("speciesLookup.selectHint")}
              </div>
            )}

            {!infoLoading && info && (
              <>
                {/* 可点击复制的名字区 / Click-to-copy names */}
                <div className="flex flex-col gap-1.5 border-b border-border-color pb-2.5">
                  {info.cn_name && (
                    <CopyableNameRow
                      label={t("speciesLookup.fieldCn")}
                      value={info.cn_name}
                      sub={info.pinyin}
                      copied={copiedField === "cn"}
                      onCopy={() => copyValue("cn", info.cn_name!)}
                    />
                  )}
                  {info.en_name && (
                    <CopyableNameRow
                      label={t("speciesLookup.fieldEn")}
                      value={info.en_name}
                      copied={copiedField === "en"}
                      onCopy={() => copyValue("en", info.en_name!)}
                    />
                  )}
                  {info.scientific_name && (
                    <CopyableNameRow
                      label={t("speciesLookup.fieldSci")}
                      value={info.scientific_name}
                      italic
                      copied={copiedField === "sci"}
                      onCopy={() => copyValue("sci", info.scientific_name!)}
                    />
                  )}
                </div>

                {/* 标签行：保护等级 / 罕见度 / IUCN / eBird 代码 / Badges */}
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {info.china_protection && (
                    <span className="inline-flex items-center gap-1 rounded bg-reject/15 px-2 py-0.5 font-medium text-reject">
                      <ShieldAlert size={ICON.xs} />
                      {info.china_protection}
                    </span>
                  )}
                  {rarityLabel(info.rarity_tier) && (
                    <span className="rounded bg-bg-tertiary px-2 py-0.5 text-text-secondary">
                      {t("speciesLookup.fieldRarity")}: {rarityLabel(info.rarity_tier)}
                    </span>
                  )}
                  {info.iucn && (
                    <span className="rounded bg-info/15 px-2 py-0.5 font-mono text-info">
                      IUCN {info.iucn}
                    </span>
                  )}
                  {info.ebird_code && (
                    <button
                      type="button"
                      onClick={() => copyValue("ebird", info.ebird_code!)}
                      title={t("speciesLookup.clickToCopy")}
                      className="inline-flex items-center gap-1 rounded bg-bg-tertiary px-2 py-0.5 font-mono text-text-secondary hover:text-text-primary"
                    >
                      <span>eBird: {info.ebird_code}</span>
                      {copiedField === "ebird" ? <Check size={ICON.xs} className="text-success" /> : <Copy size={ICON.xs} />}
                    </button>
                  )}
                </div>

                {/* 分类信息：目 / 科 / Taxonomy */}
                {(info.order || info.family) && (
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
                    {info.order && (
                      <span>
                        <span className="text-text-tertiary">{t("speciesLookup.fieldOrder")}: </span>
                        {info.order}
                      </span>
                    )}
                    {info.family && (
                      <span>
                        <span className="text-text-tertiary">{t("speciesLookup.fieldFamily")}: </span>
                        {info.family}
                      </span>
                    )}
                  </div>
                )}

                {/* 简介 / Intro */}
                <div className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-text-tertiary">
                    {t("speciesLookup.fieldIntro")}
                  </span>
                  <p className="m-0 whitespace-pre-wrap text-xs leading-relaxed text-text-secondary">
                    {info.intro || "—"}
                  </p>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </DialogShell>
  );
}

function CopyableNameRow({
  label,
  value,
  sub,
  italic = false,
  copied,
  onCopy,
}: {
  label: string;
  value: string;
  sub?: string | null;
  italic?: boolean;
  copied: boolean;
  onCopy: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onCopy}
      title={t("speciesLookup.clickToCopy")}
      className="group flex w-full items-baseline justify-between gap-2 rounded px-1.5 py-1 text-left transition-colors hover:bg-bg-tertiary/70"
    >
      <div className="min-w-0 flex-1">
        <span className="mr-2 text-xs text-text-tertiary">{label}</span>
        <span className={`text-sm font-semibold text-text-primary ${italic ? "italic font-normal" : ""}`}>
          {value}
        </span>
        {sub && <span className="ml-2 text-xs text-text-tertiary">{sub}</span>}
      </div>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs text-text-tertiary group-hover:text-text-primary">
        {copied ? (
          <>
            <Check size={ICON.xs} className="text-success" />
            <span className="text-success">{t("send.copied")}</span>
          </>
        ) : (
          <Copy size={ICON.xs} />
        )}
      </span>
    </button>
  );
}
