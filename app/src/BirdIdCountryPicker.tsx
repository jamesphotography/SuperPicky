/**
 * 选鸟首页识鸟国家 / 省州紧凑选择器：
 * 默认展示「自动（GPS）+ 用户常用国家 + 更多国家…」，点「更多国家」支持实时搜索全部国家；
 * 选过一次的新国家会立即前置到常用国家第 1 位，并与引擎 `birdid_country_shortlist` 持久化一致。
 *
 * Compact Bird-ID country & region picker for the culling workbench:
 * Shows Auto (GPS), the user's shortlist, and a "More countries…" searchable view.
 * Picking any new country promotes it to the top of the shortlist immediately.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, ChevronDown, MapPin, Search } from "lucide-react";
import clsx from "clsx";
import type { EngineCountryList, EngineRegionList } from "./api";
import {
  countryDisplayName,
  filterCountries,
  otherCountries,
  type BirdIdLocation,
} from "./birdidLocation";
import { Popover, ICON } from "./ui";

interface Props {
  countries: EngineCountryList;
  regions: EngineRegionList | null;
  value: BirdIdLocation;
  disabled?: boolean;
  onChange: (next: BirdIdLocation) => void;
}

interface MenuBodyProps {
  countries: EngineCountryList;
  selectedCountry: string | null;
  onSelect: (code: string | null) => void;
}

/**
 * 国家下拉弹窗内部视图：默认显示常用国家，点击「更多国家…」切到可搜索的全部国家列表。
 * Popover content: shortlist by default, switching to a searchable full list via "More countries…".
 */
function CountryMenuBody({ countries, selectedCountry, onSelect }: MenuBodyProps) {
  const { t } = useTranslation();
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (showAll) {
      inputRef.current?.focus();
    }
  }, [showAll]);

  const rest = useMemo(() => otherCountries(countries), [countries]);
  const filteredAll = useMemo(
    () => (query.trim() ? filterCountries(countries.countries, query) : rest),
    [countries.countries, rest, query],
  );

  if (showAll) {
    return (
      <div className="flex flex-col gap-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setShowAll(false);
              setQuery("");
            }}
            className="flex items-center gap-1 rounded px-1 py-0.5 text-text-secondary transition-colors hover:bg-surface hover:text-text-primary"
          >
            <ArrowLeft size={ICON.xs} />
            <span>{t("workbench.countryBackCommon")}</span>
          </button>
          <span className="text-2xs text-text-tertiary">{t("engineSettings.allCountries")}</span>
        </div>
        <div className="relative flex items-center">
          <Search size={ICON.xs} className="pointer-events-none absolute left-2 text-text-tertiary" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("workbench.countrySearchPlaceholder")}
            aria-label={t("workbench.countrySearchPlaceholder")}
            className="w-full rounded-md border border-border-color bg-bg-primary py-1 pr-2 pl-7 text-xs text-text-primary outline-none focus:border-accent"
          />
        </div>
        <div className="flex max-h-60 flex-col gap-0.5 overflow-y-auto" role="listbox">
          {filteredAll.length === 0 ? (
            <div className="py-4 text-center text-text-tertiary">
              {t("workbench.countryNoMatch")}
            </div>
          ) : (
            filteredAll.map((c) => {
              const active = selectedCountry === c.code;
              return (
                <button
                  key={c.code}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onSelect(c.code)}
                  className={clsx(
                    "flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors",
                    active
                      ? "bg-card-active text-text-primary"
                      : "text-text-secondary hover:bg-surface hover:text-text-primary",
                  )}
                >
                  <span className="min-w-0 truncate">{c.name}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="font-mono text-2xs text-text-tertiary">{c.code}</span>
                    {active && <Check size={ICON.xs} className="text-accent" />}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1 text-xs">
      <button
        type="button"
        role="option"
        aria-selected={selectedCountry === null}
        onClick={() => onSelect(null)}
        className={clsx(
          "flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors",
          selectedCountry === null
            ? "bg-card-active text-text-primary"
            : "text-text-secondary hover:bg-surface hover:text-text-primary",
        )}
      >
        <span className="min-w-0 truncate">{countries.auto_label}</span>
        {selectedCountry === null && <Check size={ICON.xs} className="shrink-0 text-accent" />}
      </button>

      {countries.shortlist.length > 0 && (
        <>
          <div className="my-0.5 border-t border-border-color" />
          <div className="px-2 py-0.5 text-2xs font-medium text-text-tertiary">
            {t("engineSettings.commonCountries")}
          </div>
          <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto" role="listbox">
            {countries.shortlist.map((c) => {
              const active = selectedCountry === c.code;
              return (
                <button
                  key={c.code}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => onSelect(c.code)}
                  className={clsx(
                    "flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left transition-colors",
                    active
                      ? "bg-card-active text-text-primary"
                      : "text-text-secondary hover:bg-surface hover:text-text-primary",
                  )}
                >
                  <span className="min-w-0 truncate">{c.name}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <span className="font-mono text-2xs text-text-tertiary">{c.code}</span>
                    {active && <Check size={ICON.xs} className="text-accent" />}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}

      {rest.length > 0 && (
        <>
          <div className="my-0.5 border-t border-border-color" />
          <button
            type="button"
            onClick={() => setShowAll(true)}
            className="flex items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-accent transition-colors hover:bg-surface"
          >
            <span className="flex items-center gap-1.5">
              <Search size={ICON.xs} />
              <span>{t("workbench.countryMore")}</span>
            </span>
          </button>
        </>
      )}
    </div>
  );
}

export function BirdIdCountryPicker({ countries, regions, value, disabled = false, onChange }: Props) {
  const { t } = useTranslation();
  const currentLabel = countryDisplayName(countries, value.country) ?? countries.auto_label;

  return (
    <div className="flex items-center gap-1.5 text-xs">
      <Popover
        align="left"
        className="w-72"
        trigger={(open, toggle) => (
          <button
            type="button"
            disabled={disabled}
            aria-expanded={open}
            aria-haspopup="listbox"
            title={t("workbench.countryLabel")}
            onClick={() => {
              if (!disabled) toggle();
            }}
            className={clsx(
              "flex items-center gap-1.5 rounded-md border border-border-color bg-surface px-2 py-0.5 text-xs transition-colors",
              disabled
                ? "cursor-not-allowed opacity-50"
                : open
                  ? "border-accent text-text-primary"
                  : "text-text-primary hover:border-text-tertiary",
            )}
          >
            <MapPin size={ICON.xs} className="shrink-0 text-text-tertiary" />
            <span className="max-w-44 truncate">{currentLabel}</span>
            <ChevronDown size={ICON.xs} className="shrink-0 text-text-tertiary" />
          </button>
        )}
      >
        {(close) => (
          <CountryMenuBody
            countries={countries}
            selectedCountry={value.country}
            onSelect={(code) => {
              onChange({ country: code, region: null });
              close();
            }}
          />
        )}
      </Popover>

      {value.country && regions && (
        <select
          disabled={disabled}
          value={value.region ?? ""}
          aria-label={t("workbench.regionLabel")}
          onChange={(e) => onChange({ country: value.country, region: e.target.value || null })}
          className="rounded-md border border-border-color bg-surface px-1.5 py-0.5 text-xs text-text-primary"
        >
          <option value="">{regions.entire_label}</option>
          {regions.regions.map((r) => (
            <option key={r.code} value={r.code}>
              {r.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
