/** 罕见度等级，与引擎的 `core/rarity_tier.py` 一致 / Rarity levels, the same as the engine's `core/rarity_tier.py`. */
export const RARITY_TIERS = ["common", "occasional", "uncommon", "rare", "legendary"] as const;
export type RarityTier = (typeof RARITY_TIERS)[number];

/** 每一级的上限（不含），最后一级没有上限 / Upper bound (exclusive) of each level but the last. */
const LIMITS = [8, 25, 50, 75];

export function rarityTier(score: number): RarityTier {
  const i = LIMITS.findIndex((limit) => score < limit);
  return RARITY_TIERS[i < 0 ? LIMITS.length : i];
}

/** 0–100 的分数留一位小数，0–10 的自定义指数留两位 / One decimal for the 0–100 score, two for the 0–10 index. */
export function rarityNumbers(score: number | null, custom: number | null): string {
  return [score?.toFixed(1), custom?.toFixed(2)].filter(Boolean).join(" · ");
}
