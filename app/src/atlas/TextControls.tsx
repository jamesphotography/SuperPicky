import { useTranslation } from "react-i18next";
import { SegmentedControl } from "../ui";
import { CARD_SIZES, HAN_FACES, LATIN_FACES, ownFace, ownName, type CardSize, type HanFace, type LatinFace, type TextOptions } from "./shareCard";
import type { ShareText } from "./useShareText";

export const FIELD = "h-8 w-full rounded-md border border-border-color bg-bg-primary px-2 text-sm text-text-primary outline-none focus:border-accent";

interface FaceSelectProps<T extends HanFace | LatinFace> {
  label: string;
  faces: readonly { id: T; label: string }[];
  fonts: readonly { name: string; label: string }[];
  value: T;
  disabled: boolean;
  onChange: (face: T) => void;
}

function FaceSelect<T extends HanFace | LatinFace>({ label, faces, fonts, value, disabled, onChange }: FaceSelectProps<T>) {
  const { t } = useTranslation();
  const own = ownName(value);
  return (
    <label className="flex min-w-0 flex-col gap-1 text-xs text-text-secondary">
      {label}
      <select className={FIELD} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        <optgroup label={t("atlas.share.suggested")}>
          {faces.map((face) => (
            <option key={face.id} value={face.id}>
              {face.label}
            </option>
          ))}
        </optgroup>
        <optgroup label={t("atlas.share.myFonts")}>
          {/* 列表还没读来，或换了卡片语言，选中的也要看得见 / The chosen one shows even while it is not listed. */}
          {own && !fonts.some((f) => f.name === own) && <option value={value}>{own}</option>}
          {fonts.map((f) => (
            <option key={f.name} value={ownFace(f.name)}>
              {f.label}
            </option>
          ))}
        </optgroup>
      </select>
    </label>
  );
}

interface Props {
  options: TextOptions;
  words: ShareText;
  disabled: boolean;
  onChange: (next: Partial<TextOptions>) => void;
}

/** 文字的语言、大小和字体，分享卡和影集共用 / Language, size and faces of the words, for cards and reels alike. */
export function TextControls({ options, words, disabled, onChange }: Props) {
  const { t } = useTranslation();
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold text-text-secondary">{t("atlas.share.text")}</h3>
      <SegmentedControl<"zh" | "en">
        value={words.lang === "en" ? "en" : "zh"}
        onChange={(next) => !disabled && onChange({ lang: next })}
        options={[
          { id: "zh", label: t("atlas.share.zh") },
          { id: "en", label: t("atlas.share.en") },
        ]}
      />
      <SegmentedControl<CardSize>
        value={options.size}
        onChange={(size) => !disabled && onChange({ size })}
        options={CARD_SIZES.map((id) => ({ id, label: t(`atlas.share.${id}`) }))}
      />
      <div className="grid grid-cols-2 gap-2">
        <FaceSelect<HanFace>
          label={t("atlas.share.hanFace")}
          fonts={words.hanFonts}
          faces={HAN_FACES.map((id) => ({ id, label: t(`atlas.share.${id}`) }))}
          value={options.han}
          disabled={disabled}
          onChange={(han) => onChange({ han })}
        />
        <FaceSelect<LatinFace>
          label={t("atlas.share.latinFace")}
          fonts={words.latinFonts}
          faces={LATIN_FACES.map((id) => ({ id, label: t(`atlas.share.${id}`) }))}
          value={options.latin}
          disabled={disabled}
          onChange={(latin) => onChange({ latin })}
        />
      </div>
    </section>
  );
}

interface AuthorProps {
  words: ShareText;
  disabled: boolean;
  onChange?: () => void;
}

/** 署名，分享卡和影集用同一个 / The signature, one for cards and reels alike. */
export function AuthorField({ words, disabled, onChange }: AuthorProps) {
  const { t } = useTranslation();
  return (
    <label className="flex flex-col gap-1 text-xs text-text-secondary">
      {t("atlas.share.author")}
      <input
        className={FIELD}
        value={words.typedAuthor}
        disabled={disabled}
        maxLength={60}
        placeholder={t("atlas.share.authorHint")}
        onChange={(e) => {
          words.setAuthor(e.target.value);
          onChange?.();
        }}
        onBlur={() => void words.keepAuthor()}
      />
    </label>
  );
}
