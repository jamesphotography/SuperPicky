/**
 * 罕见度：等级（图标、颜色、名称）、0–100 分，和用户导入的 0–10 自定义指数。
 * Rarity: the level (glyph, colour, name), the 0–100 score, and the 0–10 index the user imported.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { open } from "@tauri-apps/plugin-dialog";
import clsx from "clsx";
import { customRarityCount, customRarityImport, customRarityLookup, searchSpeciesRef } from "../api";
import { errorText } from "../errorText";
import { RARITY_TIERS, rarityNumbers, rarityTier, type RarityTier } from "../rarity";

const COLOR: Record<RarityTier, string> = {
  common: "text-text-secondary",
  occasional: "text-success",
  uncommon: "text-warning",
  rare: "text-rare",
  legendary: "text-reject",
};

/** 每种鸟只查一次；导入新文件后全部重查 / Each species is asked for once, and again after an import. */
const known = new Map<string, number | null>();
let imports = 0;
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};

function useCustomRarity(cn: string | null, en: string | null): number | null {
  const version = useSyncExternalStore(subscribe, () => imports);
  const [, setLoaded] = useState(0);
  const key = `${cn ?? ""}|${en ?? ""}`;
  useEffect(() => {
    if ((!cn && !en) || known.has(key)) return;
    let live = true;
    customRarityLookup(cn, en)
      .catch(() => null)
      .then((index) => {
        if (version !== imports) return; // asked before an import
        known.set(key, index);
        if (live) setLoaded((n) => n + 1);
      });
    return () => {
      live = false;
    };
  }, [key, cn, en, version]);
  return known.get(key) ?? null;
}

/** 空心到实心的圆，越满越罕见 / A circle that fills up as the bird gets rarer. */
function Glyph({ tier }: { tier: RarityTier }) {
  const filled = RARITY_TIERS.indexOf(tier) * 25;
  return (
    <span
      aria-hidden
      className="size-2.5 shrink-0 rounded-full border border-current"
      style={{ backgroundImage: `conic-gradient(currentColor ${filled}%, transparent 0)` }}
    />
  );
}

/** 没有任何数据时返回 null / null when nothing is known. */
function useRarity(score: number | null, tier: RarityTier | null, cn: string | null, en: string | null) {
  const { t } = useTranslation();
  const custom = useCustomRarity(cn, en);
  if (tier === null && custom === null) return null;
  // On its own the 0–10 index would read as a 0–100 score.
  const label = tier ? t(`birdid.rarity.${tier}`) : t("sp.rarityCustom");
  const numbers = rarityNumbers(score, custom);
  const hint = [
    score !== null && t("sp.rarityScoreHint", { score: score.toFixed(1) }),
    custom !== null && t("sp.rarityCustomHint", { index: custom.toFixed(2) }),
  ]
    .filter(Boolean)
    .join("\n");
  return {
    hint,
    text: `${label} ${numbers}`.trim(),
    view: (
      <span className={clsx("inline-flex items-center gap-1", tier ? COLOR[tier] : "text-text-secondary")}>
        {tier && <Glyph tier={tier} />}
        <span>{label}</span>
        <span className="tabular">{numbers}</span>
      </span>
    ),
  };
}

/** 照片信息面板里的一行 / A row in the photo info panel. */
export function RarityRow({ score, cn, en, onCopy }: {
  score: number | null;
  cn: string | null;
  en: string | null;
  onCopy?: (text: string) => void;
}) {
  const { t } = useTranslation();
  const rarity = useRarity(score, score === null ? null : rarityTier(score), cn, en);
  if (!rarity) return null;
  return (
    <div className="col-span-2 flex items-baseline justify-between gap-1">
      <dt className="text-text-tertiary">{t("sp.rarity")}</dt>
      <dd
        onDoubleClick={() => onCopy?.(`${t("sp.rarity")}: ${rarity.text}`)}
        title={`${rarity.hint}\n${t("info.doubleClickCopy")}`}
        className="m-0 cursor-pointer rounded px-1 -mx-1 font-medium hover:bg-surface/80 transition-colors"
      >
        {rarity.view}
      </dd>
    </div>
  );
}

/** 鸟名查询里的标签。引擎只给等级，分数按学名从鸟种参考库取。
 *  The tag in the bird name lookup. The engine gives the level; the score comes from the species reference. */
export function RarityTag({ tier, cn, en, sci }: { tier: string | null; cn: string | null; en: string | null; sci: string | null }) {
  const { t } = useTranslation();
  const [found, setFound] = useState<{ sci: string; score: number | null } | null>(null);
  useEffect(() => {
    if (!sci) return;
    let live = true;
    searchSpeciesRef(sci).then(
      (list) => live && setFound({ sci, score: list.find((s) => s.sci === sci)?.gbifRarity ?? null }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [sci]);
  const level = RARITY_TIERS.find((x) => x === tier) ?? null;
  const ref = found?.sci === sci ? found.score : null;
  // The engine corrects some scores by hand; never show one that contradicts the level.
  const score = ref !== null && rarityTier(ref) === level ? ref : null;
  const rarity = useRarity(score, level, cn, en);
  if (!rarity) return null;
  return (
    <span title={rarity.hint || undefined} className="inline-flex items-center gap-1 rounded bg-bg-tertiary px-2 py-0.5 text-text-secondary">
      {t("speciesLookup.fieldRarity")}: {rarity.view}
    </span>
  );
}

const IMPORT_ERRORS = ["notADatabase", "missingTable", "empty", "copyFailed"];

/** 「选片」设置页里的导入入口 / The import on the culling settings page. */
export function CustomRaritySetting() {
  const { t, i18n } = useTranslation();
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    customRarityCount().then(setCount, () => setCount(0));
  }, []);

  const pick = async () => {
    const path = await open({ multiple: false, filters: [{ name: "SQLite", extensions: ["db", "sqlite"] }] });
    if (typeof path !== "string") return;
    setBusy(true);
    setMessage(null);
    try {
      const n = await customRarityImport(path);
      known.clear();
      imports += 1;
      listeners.forEach((f) => f());
      setCount(n);
      setMessage({ ok: true, text: t("settings.customRarityDone", { count: n }) });
    } catch (e) {
      const code = errorText(e);
      setMessage({ ok: false, text: IMPORT_ERRORS.includes(code) ? t(`settings.customRarityError.${code}`) : code });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-2 rounded-md border border-border-color bg-bg-primary/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-text-primary">{t("settings.customRarity")}</span>
        {count !== null && (
          <span className="text-xs text-text-tertiary">
            {count > 0 ? t("settings.customRarityOn", { count }) : t("settings.customRarityOff")}
          </span>
        )}
      </div>
      <p className="m-0 text-xs text-text-tertiary">{t("settings.customRarityDesc")}</p>
      {/* 微信群只对简体中文用户有用 / The WeChat group is for Simplified Chinese users only. */}
      {i18n.language === "zh-CN" && <p className="m-0 text-xs text-text-tertiary">有问题请到微信支持群交流</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => void pick()}
        className="self-start rounded-md border border-border-color px-3 py-1 text-xs text-text-primary hover:bg-hover-color disabled:opacity-50"
      >
        {t("settings.customRarityImport")}
      </button>
      {message && <p className={clsx("m-0 text-xs", message.ok ? "text-success" : "text-danger")}>{message.text}</p>}
    </section>
  );
}
