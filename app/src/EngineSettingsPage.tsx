import { errorText } from "./errorText";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight, Loader2, RotateCcw } from "lucide-react";
import {
  superpickyConfigGet,
  superpickyConfigRestore,
  superpickyConfigSet,
  superpickyCountries,
  superpickyRegions,
  type EngineCountryList,
  type EngineRegionList,
  type EngineSettingField,
  type EngineSettingSection,
  type EngineSettingsChange,
} from "./api";
import { CompletionSoundPicker } from "./CompletionSoundPicker";
import { conditionHolds, encodeValue, pageSections, SHOWN_PAGES, snapToStep, valuesOf } from "./engineSettings";
import { engineConfigJobs, notifyEngineConfigChanged } from "./engineConfigSaver";
import { getSuperPickyConfig } from "./superpickyRunner";
import { Button, ErrorBanner, ICON, SegmentedControl, Slider, Switch } from "./ui";

const selectCls =
  "h-7 min-w-0 max-w-full rounded bg-bg-primary px-1.5 text-xs text-text-primary outline-none ring-1 ring-border-color focus:ring-accent disabled:opacity-40";

/** Sliders save this long after the last move; other controls save at once. */
const SLIDER_SAVE_DELAY_MS = 400;

/**
 * SuperPicky's culling settings, drawn from the engine's own description (`config get`):
 * labels, help, ranges, choices and show/enable rules all come from the engine, so a new
 * engine setting appears here without a Birdsville change. Every edit is saved by the
 * engine (`config set`, which applies its linkage rules) and the page reloads from it.
 */
export function EngineSettingsPage() {
  const { t, i18n } = useTranslation();
  const [sections, setSections] = useState<EngineSettingSection[] | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState(false);
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({});
  const timers = useRef<Record<string, { id: number; run: () => void }>>({});

  const config = useCallback(
    () => getSuperPickyConfig(i18n.language),
    [i18n.language],
  );

  const reload = useCallback(async () => {
    try {
      const got = await superpickyConfigGet(config());
      setUnsupported(got === null);
      setSections(got);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [config]);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload]);

  useEffect(() => {
    const pending = timers.current;
    // Closing the window within the slider delay must still save the value.
    return () =>
      Object.values(pending).forEach(({ id, run }) => {
        window.clearTimeout(id);
        run();
      });
  }, []);

  /** Tells the user which settings the engine adjusted or changed along with this one. */
  const describeChange = (change: EngineSettingsChange, all: EngineSettingSection[]) => {
    const labels = new Map(all.flatMap((s) => s.fields.map((f) => [f.key, f.label] as const)));
    const keys = [...Object.keys(change.clamped ?? {}), ...Object.keys(change.linked ?? {})];
    const names = [...new Set(keys)].map((k) => labels.get(k) ?? k);
    setNotice(names.length > 0 ? t("engineSettings.adjusted", { fields: names.join(i18n.language === "en" ? ", " : "、") }) : null);
  };

  const save = async (field: EngineSettingField, value: unknown) => {
    try {
      const change = await engineConfigJobs(() =>
        superpickyConfigSet([[field.key, encodeValue(field, value)]], config()),
      );
      notifyEngineConfigChanged();
      if (sections) describeChange(change, sections);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
    await reload();
  };

  /** Shows the new value at once, then saves it (sliders after a short pause). */
  const edit = (field: EngineSettingField, value: unknown, delayed = false) => {
    setSections((prev) =>
      prev
        ? prev.map((s) => ({ ...s, fields: s.fields.map((f) => (f.key === field.key ? { ...f, value } : f)) }))
        : prev,
    );
    window.clearTimeout(timers.current[field.key]?.id);
    delete timers.current[field.key];
    if (delayed) {
      const run = () => {
        delete timers.current[field.key];
        void save(field, value);
      };
      timers.current[field.key] = { id: window.setTimeout(run, SLIDER_SAVE_DELAY_MS), run };
    } else {
      void save(field, value);
    }
  };

  const restore = async () => {
    setRestoreConfirm(false);
    try {
      await engineConfigJobs(() => superpickyConfigRestore(config()));
      notifyEngineConfigChanged();
      setNotice(t("engineSettings.restored"));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
    await reload();
  };

  if (loading && !sections) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-text-tertiary">
        <Loader2 size={ICON.sm} className="animate-spin" />
        {t("engineSettings.loading")}
      </div>
    );
  }
  if (unsupported) {
    return <p className="m-0 text-xs text-warning">{t("engineSettings.unsupported")}</p>;
  }
  if (!sections) {
    return <ErrorBanner message={error ?? t("engineSettings.loadFailed")} />;
  }

  const values = valuesOf(sections);
  const isOpen = (s: EngineSettingSection) => openSections[s.id] ?? !s.collapsed;

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-xs text-text-tertiary">{t("engineSettings.intro")}</p>
      {error && <ErrorBanner compact message={error} onDismiss={() => setError(null)} />}
      {notice && <p className="m-0 rounded-md bg-info/10 px-3 py-1.5 text-xs text-info">{notice}</p>}

      {SHOWN_PAGES.map((page) => {
        const list = pageSections(sections, page, values);
        if (list.length === 0) return null;
        return (
          <div key={page} className="flex flex-col gap-3">
            {page !== "common" && (
              <span className="text-xs font-semibold uppercase tracking-wide text-text-tertiary">
                {t(`engineSettings.page.${page}`, { defaultValue: page })}
              </span>
            )}
            {list.map((s) => (
              <section key={s.id} className="flex flex-col gap-2.5 rounded-md border border-border-color bg-bg-primary/40 p-3">
                <button
                  type="button"
                  className="flex items-center gap-1 text-left text-sm font-medium text-text-primary"
                  onClick={() => setOpenSections((o) => ({ ...o, [s.id]: !isOpen(s) }))}
                >
                  {isOpen(s) ? <ChevronDown size={ICON.sm} /> : <ChevronRight size={ICON.sm} />}
                  {s.title}
                </button>
                {isOpen(s) &&
                  s.fields.map((f) => (
                    <Fragment key={f.key}>
                      <EngineField field={f} enabled={conditionHolds(f.enabled_when, values)} onEdit={edit} />
                      {/* 自定义音频由外壳管理，跟在引擎的开关下面 / The shell's own file choice, under the engine's switch */}
                      {f.key === "completion_sound_enabled" && <CompletionSoundPicker />}
                    </Fragment>
                  ))}
              </section>
            ))}
          </div>
        );
      })}

      <div className="flex items-center justify-end gap-2">
        {restoreConfirm ? (
          <>
            <span className="text-xs text-warning">{t("engineSettings.restoreConfirm")}</span>
            <Button size="sm" variant="ghost" onClick={() => setRestoreConfirm(false)}>
              {t("batches.cancel")}
            </Button>
            <Button size="sm" variant="primary" icon={RotateCcw} onClick={() => void restore()}>
              {t("engineSettings.restore")}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" icon={RotateCcw} onClick={() => setRestoreConfirm(true)}>
            {t("engineSettings.restore")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** One engine setting, drawn by its type. */
function EngineField({
  field,
  enabled,
  onEdit,
}: {
  field: EngineSettingField;
  enabled: boolean;
  onEdit: (field: EngineSettingField, value: unknown, delayed?: boolean) => void;
}) {
  const help = field.help ? (
    <span className="whitespace-pre-line text-xs text-text-tertiary">{field.help}</span>
  ) : null;

  if (field.type === "bool") {
    return (
      <div className="flex flex-col gap-0.5">
        <Switch checked={field.value === true} disabled={!enabled} onChange={(v) => onEdit(field, v)} label={field.label} />
        {help && <span className="pl-11">{help}</span>}
      </div>
    );
  }

  if (field.type === "int" || field.type === "float") {
    const value = typeof field.value === "number" ? field.value : Number(field.value ?? 0);
    const decimals = field.type === "float" ? (String(field.step ?? 0.1).split(".")[1] ?? "").length : 0;
    return (
      <div className={`flex flex-col gap-1 ${enabled ? "" : "pointer-events-none opacity-40"}`}>
        <div className="flex items-center justify-between gap-2 text-sm">
          <span className="text-text-secondary">{field.label}</span>
          <span className="tabular text-xs text-text-primary">
            {value.toFixed(decimals)}
            {field.unit ?? ""}
          </span>
        </div>
        <Slider
          value={value}
          min={field.min ?? 0}
          max={field.max ?? 100}
          step={field.step ?? (field.type === "int" ? 1 : 0.1)}
          label={field.label}
          className="w-full [&_input]:w-full"
          onChange={(v) => onEdit(field, snapToStep(v, field), true)}
        />
        {help}
      </div>
    );
  }

  if (field.type === "enum") {
    const choices = field.choices ?? [];
    const short = choices.length <= 4 && choices.every((c) => c.label.length <= 10);
    return (
      <div className={`flex flex-col gap-1 ${enabled ? "" : "opacity-40"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="text-text-secondary">{field.label}</span>
          {short ? (
            <SegmentedControl
              options={choices.map((c) => ({ id: c.value, label: c.label }))}
              value={String(field.value)}
              onChange={(v) => enabled && onEdit(field, v)}
            />
          ) : (
            <select
              className={selectCls}
              value={String(field.value)}
              disabled={!enabled}
              onChange={(e) => onEdit(field, e.target.value)}
            >
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          )}
        </div>
        {help}
      </div>
    );
  }

  if (field.type === "string_list") {
    const selected = new Set(Array.isArray(field.value) ? (field.value as string[]) : []);
    const toggle = (v: string, on: boolean) => {
      // Keep the engine's choice order.
      const next = (field.choices ?? []).map((c) => c.value).filter((c) => (c === v ? on : selected.has(c)));
      onEdit(field, next);
    };
    return (
      <div className={`flex flex-col gap-1.5 ${enabled ? "" : "opacity-40"}`}>
        <span className="text-sm text-text-secondary">{field.label}</span>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 pl-1">
          {(field.choices ?? []).map((c) => (
            <label key={c.value} className="flex items-center gap-1.5 text-xs text-text-secondary">
              <input
                type="checkbox"
                className="accent-accent"
                checked={selected.has(c.value)}
                disabled={!enabled}
                onChange={(e) => toggle(c.value, e.target.checked)}
              />
              {c.label}
            </label>
          ))}
        </div>
        {help}
      </div>
    );
  }

  if (field.type === "country_region") {
    return (
      <div className={`flex flex-col gap-1 ${enabled ? "" : "opacity-40"}`}>
        <span className="text-sm text-text-secondary">{field.label}</span>
        <LocationPicker
          value={(field.value as { country: string | null; region: string | null } | null) ?? { country: null, region: null }}
          disabled={!enabled}
          onChange={(v) => onEdit(field, v)}
        />
        {help}
      </div>
    );
  }

  return null;
}

/**
 * Country and region for Bird ID on photos without GPS. "Auto" (no country) lets the
 * engine read the location from each photo; the lists and names come from the engine.
 */
function LocationPicker({
  value,
  disabled,
  onChange,
}: {
  value: { country: string | null; region: string | null };
  disabled: boolean;
  onChange: (v: { country: string | null; region: string | null }) => void;
}) {
  const { t, i18n } = useTranslation();
  const [countries, setCountries] = useState<EngineCountryList | null>(null);
  const [regions, setRegions] = useState<EngineRegionList | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    void superpickyCountries(getSuperPickyConfig(i18n.language))
      .then((c) => !stale && setCountries(c))
      .catch((e) => !stale && setError(errorText(e)));
    return () => {
      stale = true;
    };
  }, [i18n.language]);

  const hasRegions = countries?.countries.find((c) => c.code === value.country)?.has_regions ?? false;
  useEffect(() => {
    setRegions(null);
    if (!value.country || !hasRegions) return;
    let stale = false;
    void superpickyRegions(value.country, getSuperPickyConfig(i18n.language))
      .then((r) => !stale && setRegions(r))
      .catch((e) => !stale && setError(errorText(e)));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value.country, hasRegions, i18n.language]);

  if (error) return <span className="text-xs text-reject">{error}</span>;
  if (!countries) {
    return <Loader2 size={ICON.sm} className="animate-spin text-text-tertiary" />;
  }
  return (
    <div className="flex flex-wrap gap-2">
      <select
        className={selectCls}
        value={value.country ?? ""}
        disabled={disabled}
        onChange={(e) => onChange({ country: e.target.value || null, region: null })}
      >
        <option value="">{countries.auto_label}</option>
        {countries.shortlist.length > 0 && (
          <optgroup label={t("engineSettings.commonCountries")}>
            {countries.shortlist.map((c) => (
              <option key={`s-${c.code}`} value={c.code}>
                {c.name}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label={t("engineSettings.allCountries")}>
          {countries.countries.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </optgroup>
      </select>
      {value.country && regions && (
        <select
          className={selectCls}
          value={value.region ?? ""}
          disabled={disabled}
          onChange={(e) => onChange({ country: value.country, region: e.target.value || null })}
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
