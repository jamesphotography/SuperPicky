import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Language } from "../i18n";
import { atlasCardFonts, atlasErrorText, atlasSetShareAuthor, atlasShareAuthor, type FontFamily } from "./atlasApi";
import { loadOwnFont } from "./cardFonts";
import { cardLanguage, fontsFor, ownName, type HanFace, type LatinFace, type TextOptions } from "./shareCard";
import type { TextLook } from "./shareCardPaint";

export type ShareText = ReturnType<typeof useShareText>;

/** 分享卡和影集上的文字：用哪种语言、哪些字体读好了、署名是什么。
 *  The words on a card or a reel: their language, the faces that are ready, and the signature. */
export function useShareText(
  options: TextOptions,
  /** 字体用不了时换回款式自带的 / Called to go back to the style's own face when a font cannot be used. */
  onChange: (next: Partial<TextOptions>) => void,
  onError: (message: string) => void,
) {
  const { t, i18n } = useTranslation();
  const ui = i18n.language as Language;
  /** 可以和界面不同 / It may differ from the interface. */
  const lang = cardLanguage(options.lang, ui);
  const tc = useMemo(() => i18n.getFixedT(lang), [i18n, lang]);
  const [fonts, setFonts] = useState<readonly FontFamily[]>([]);
  const hanFonts = useMemo(() => fontsFor("han", fonts, lang, ui), [fonts, lang, ui]);
  const latinFonts = useMemo(() => fontsFor("latin", fonts, lang, ui), [fonts, lang, ui]);
  /** 正在用的字体；自己的字体读好了才换上 / The faces in use; the user's own take over once loaded. */
  const [faces, setFaces] = useState<{ han: HanFace; latin: LatinFace }>({ han: "auto", latin: "auto" });
  const [font, setFont] = useState<string | null>(null);
  const [typedAuthor, setTyped] = useState("");
  /** 用户改过署名才写回；没读到的旧署名不能被空值盖掉。
   *  Only an edited name is written back, so one that failed to load is never replaced by nothing. */
  const named = useRef(false);

  useEffect(() => {
    let alive = true;
    const family = getComputedStyle(document.body).fontFamily;
    // 没读进来的字重会先画成别的字体 / A weight not loaded yet would be painted in another face.
    void Promise.all([400, 500, 600, 700].map((w) => document.fonts.load(`${w} 20px ${family}`)))
      .catch(() => {})
      .then(() => alive && setFont(family));
    // 列不出来也能用，只是少了自己的字体 / Everything still works without the list.
    atlasCardFonts()
      .then((all) => alive && setFonts(all))
      .catch(() => {});
    atlasShareAuthor()
      .then((a) => alive && !named.current && setTyped(a ?? ""))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const { han, latin } = options;
    const load = async (key: "han" | "latin", name: string | null) => {
      if (!name) return true;
      try {
        await loadOwnFont(name);
        return true;
      } catch {
        if (alive) {
          onChange({ [key]: "auto" });
          onError(t("atlas.share.fontFailed", { name }));
        }
        return false;
      }
    };
    void Promise.all([load("han", ownName(han)), load("latin", ownName(latin))]).then(
      (ok) => alive && ok.every(Boolean) && setFaces({ han, latin }),
    );
    return () => {
      alive = false;
    };
    // 只在换字体时重来 / Only a change of font matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.han, options.latin]);

  const author = typedAuthor.trim();
  const look = useMemo<TextLook | null>(
    () => (font === null ? null : { font, han: faces.han, latin: faces.latin, size: options.size }),
    [font, faces, options.size],
  );
  return {
    lang,
    tc,
    hanFonts,
    latinFonts,
    /** 界面字体读好前是 null / Null until the interface font is ready. */
    look,
    author,
    typedAuthor,
    setAuthor: (name: string) => {
      named.current = true;
      setTyped(name);
    },
    keepAuthor: async () => {
      if (!named.current) return;
      await atlasSetShareAuthor(author || null).catch((e) => onError(atlasErrorText(e, t)));
    },
  };
}
