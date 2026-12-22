import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./locales/en.json";
import zhCN from "./locales/zh-CN.json";
import zhTW from "./locales/zh-TW.json";
import { IS_MAC } from "../platform";
import { platformKeys } from "../platformText";

export const LANGUAGES = [
  { id: "zh-CN", label: "简体中文" },
  { id: "zh-TW", label: "繁體中文" },
  { id: "en", label: "English" },
] as const;
export type Language = (typeof LANGUAGES)[number]["id"];

const STORAGE_KEY = "bv.language";

/** zh-TW / zh-HK / zh-MO / zh-Hant → Traditional; other zh → Simplified. */
export function detectLanguage(tags: readonly string[] = navigator.languages): Language {
  for (const raw of tags) {
    const tag = raw.toLowerCase();
    if (tag.startsWith("zh")) {
      return /hant|-tw|-hk|-mo/.test(tag) ? "zh-TW" : "zh-CN";
    }
    if (tag.startsWith("en")) return "en";
  }
  return "en";
}

function initialLanguage(): Language {
  const saved = localStorage.getItem(STORAGE_KEY);
  return LANGUAGES.some((l) => l.id === saved) ? (saved as Language) : detectLanguage();
}

export function setLanguage(lang: Language) {
  localStorage.setItem(STORAGE_KEY, lang);
  void i18n.changeLanguage(lang);
}

i18n.on("languageChanged", (lng) => {
  // Drives the :lang() font stacks in styles.css.
  document.documentElement.lang = lng;
});

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: platformKeys(en, IS_MAC) },
    "zh-CN": { translation: platformKeys(zhCN, IS_MAC) },
    "zh-TW": { translation: platformKeys(zhTW, IS_MAC) },
  },
  lng: initialLanguage(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});
document.documentElement.lang = i18n.language;

export default i18n;
