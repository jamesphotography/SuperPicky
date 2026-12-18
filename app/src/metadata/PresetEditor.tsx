import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { MetaPreset } from "./presets";
import { Field, inputBadCls, inputCls } from "./shared";

export function parseKeywords(text: string): string[] {
  return text
    .split(/[,;，；]/)
    .map((s) => s.trim())
    .filter((s) => s);
}

interface Props {
  preset: MetaPreset;
  onChange: (p: MetaPreset) => void;
  onBlur: () => void;
  nameRef?: React.Ref<HTMLInputElement>;
}

export function PresetEditor({ preset, onChange, onBlur, nameRef }: Props) {
  const { t } = useTranslation();
  const [kw, setKw] = useState(preset.keywords.join(", "));
  const set = <K extends keyof MetaPreset>(k: K, v: MetaPreset[K]) => onChange({ ...preset, [k]: v });
  const text = (k: "creator" | "credit" | "copyright" | "copyrightUrl" | "usageTerms" | "email" | "website" | "phone" | "city" | "country", hint?: string) => (
    <Field label={t(`ingest.meta.${k}`)} hint={hint}>
      <input className={inputCls} value={preset[k]} onChange={(e) => set(k, e.target.value)} onBlur={onBlur} />
    </Field>
  );
  const nameBad = preset.name.trim() === "";
  return (
    <div className="flex flex-col gap-3">
      <Field label={t("ingest.meta.name")} hint={nameBad ? t("ingest.meta.nameRequired") : undefined}>
        <input
          ref={nameRef}
          className={`${inputCls} ${nameBad ? inputBadCls : ""}`}
          value={preset.name}
          onChange={(e) => set("name", e.target.value)}
          onBlur={onBlur}
        />
      </Field>
      <fieldset className="flex flex-col gap-2 rounded-md border border-border-color p-2.5">
        <legend className="px-1 text-xs font-semibold text-text-tertiary">{t("ingest.meta.groupAuthor")}</legend>
        {text("creator")}
        {text("credit")}
        {text("copyright", t("ingest.meta.copyrightHint"))}
        {text("copyrightUrl")}
        {text("usageTerms")}
      </fieldset>
      <fieldset className="flex flex-col gap-2 rounded-md border border-border-color p-2.5">
        <legend className="px-1 text-xs font-semibold text-text-tertiary">{t("ingest.meta.groupContact")}</legend>
        {text("email")}
        {text("website")}
        {text("phone")}
        <div className="grid grid-cols-2 gap-2">
          {text("city")}
          {text("country")}
        </div>
      </fieldset>
      <fieldset className="flex flex-col gap-2 rounded-md border border-border-color p-2.5">
        <legend className="px-1 text-xs font-semibold text-text-tertiary">{t("ingest.meta.groupKeywords")}</legend>
        <Field label={t("ingest.meta.keywords")} hint={t("ingest.meta.keywordsHint")}>
          <input
            className={inputCls}
            value={kw}
            onChange={(e) => {
              setKw(e.target.value);
              set("keywords", parseKeywords(e.target.value));
            }}
            onBlur={onBlur}
          />
        </Field>
      </fieldset>
    </div>
  );
}
