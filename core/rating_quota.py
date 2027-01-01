#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
评星 V2 核心:批内相对排序 + 配额制(纯函数,无 Qt/IO 依赖)。

设计(2026-07-09 审定,详见 docs/plans/2026-07-09-rating-v2-quota.md):
- 硬门槛保留绝对值:无鸟→-1;置信度<50%→0;归一化锐度<100→0;TOPIQ<3.5→0;
  关键点全不可见→1(角度不佳)。
- 综合分 Q = (1−美学占比)×头部清晰度 + 美学占比×TOPIQ批内百分位;
  头部清晰度 = 锐度、眼睛可见度、鸟喙可见度、有鸟置信度四项批内百分位的平均
  (2026-12-24 起;此前只用锐度。依据:用户 1000 张打分,默认占比下同日照片两两比较的
  一致率 67.5%→74.8%;40 对盲选 20 比 9 胜,11 对差不多),
  美学占比由用户设置(0–100%,默认 35%);0% 时不再用 TOPIQ 门槛淘汰。外加小幅加减分:飞鸟+0.06、精焦+0.04、脱焦−0.06、曝光问题−0.06。
- 配额定星:3★ = Q 前 quota3%(且归一化锐度≥300 兜底),2★ = 其后 quota2%,
  其余 1★;眼睛可见度<0.5 的照片星级封顶 2★;
  对焦点在鸟外(仲裁后仍为 WORST)→ 封顶 2★(不递补);同一连拍组 3★ 封顶 N 张。

Rating V2 core: batch-relative ranking with quotas (pure functions, no Qt/IO).
Hard gates keep absolute semantics; the composite score Q ranks the gated
photos within the batch by head clarity (the mean batch percentile of
sharpness, eye visibility, beak visibility and bird confidence; sharpness
alone before 2026-12-24) and aesthetics (the share is a user setting, 35% by
default; at 0% the TOPIQ gate is off); stars are assigned by quota with absolute floors,
an eye-visibility cap, and a per-burst 3-star cap.
"""

import bisect
import math
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set

# ---- 常量(与审定方案一致)/ constants per approved design ----
MIN_CONFIDENCE = 0.50     # 置信度硬门槛 / confidence hard gate
MIN_SHARPNESS = 100.0     # 归一化锐度硬门槛 / normalized sharpness hard gate
MIN_TOPIQ = 3.5           # TOPIQ 硬门槛 / TOPIQ hard gate
KEYPOINT_VIS_MIN = 0.3    # 关键点可见判定阈值 / keypoint visibility threshold

# 美学占比默认值(0–1),其余归头部清晰度;用户可在设置里改(v2_aesthetics_weight)
# Default aesthetics share of Q (0-1), the rest is head clarity; user-adjustable
W_TOPIQ = 0.35
# 排名算法的版本,记进 report.db;改了会影响名次的公式就加 1,旧文件夹只补选新照片前会提示
# 1 = 只看锐度与美学(没有记录的旧结果都算 1);2 = 头部清晰度与美学
# Ranking formula version, recorded in report.db; bump it when the ranking changes so that
# culling only new photos in an older folder is flagged. 1 = sharpness + aesthetics (also any
# result without a record); 2 = head clarity + aesthetics
RATING_FORMULA = 2
# 头部清晰度的四项指标,等权 / the four equally weighted parts of head clarity
CLARITY_FIELDS = ("norm_sharpness", "best_eye", "beak_vis", "confidence")
BONUS_FLYING = 0.06       # 飞鸟加分 / flying bonus
BONUS_FOCUS_BEST = 0.04   # 精焦加分 / head-focus bonus
PENALTY_FOCUS_WORST = -0.06   # 脱焦减分 / focus-outside penalty
PENALTY_EXPOSURE = -0.06      # 曝光问题减分 / exposure issue penalty

EYE_CAP_THRESHOLD = 0.5   # 眼睛可见度低于此值 → 星级封顶 2★ / eye-visibility star cap
QUOTA3_SHARP_FLOOR = 300.0    # 3★ 绝对兜底:归一化锐度下限 / absolute floor for 3★

# V2 对焦仲裁门槛(issue #107):相机对焦点判为失焦/脱焦、但鸟头实测(ISO 归一化)锐度
# 达到此值时,认定 EXIF 对焦点记录有偏差,按合焦处理、不扣分。V1 用用户的锐度滑块;
# V2 里技能档位只决定配额,故固定为预设「大师」档的 520,与滑块解耦。
# 2026-10-04 实拍复核(Z 9,3D 跟踪):对焦点落在鸟旁树枝上的 557/573 肉眼清晰→不扣分,
# 对焦点在空处的 388 明显糊、423 略软→仍按脱焦扣分。
# V2 focus arbitration threshold (issue #107): a missed-focus verdict is
# overruled when the measured head sharpness reaches this value. Fixed (the
# "master" preset) so V2 results no longer depend on the V1 sharpness slider.
FOCUS_ARBITRATION_SHARPNESS = 520.0

DEFAULT_QUOTA3 = 30.0     # 3★ 默认配额 %(= 推荐档 intermediate)/ default 3-star quota
DEFAULT_QUOTA2 = 30.0     # 2★ 默认配额 %(接在 3★ 之后)/ 2-star quota after 3★
DEFAULT_BURST_CAP3 = 2    # 连拍组内 3★ 上限 / per-burst 3-star cap

# 鸟种保底星级(用户 2026-11-07 拍板):多数人删 0★/1★、留 2★/3★,所以每个已确认
# 的鸟种在 2★ 及以上至少要有一张,否则删片时整个鸟种就丢了。
# Species floor (decided 2026-11-07): most users delete 0-1★ and keep 2-3★, so
# every confirmed species must keep at least one photo at 2★ or above.
SPECIES_FLOOR_RATING = 2

# 技能等级 → 3★ 配额映射 / skill level → 3-star quota
# 2026-07-24 重定手感:档位越低给分越宽松(新手 40 / 初级 30 / 大师 20)。
# 注意这是配额上限而非实得比例——3★ 仍受 QUOTA3_SHARP_FLOOR 绝对兜底、
# 眼睛可见度封顶与连拍组上限约束,实际占比通常显著低于配额面值。
# Quota *ceilings*, not realised shares: the absolute sharpness floor, the
# eye-visibility cap and the per-burst cap all trim the actual 3-star count.
SKILL_QUOTA3 = {
    "beginner": 40.0,
    "intermediate": 30.0,
    "master": 20.0,
}

# 技能等级 → 2★ 配额映射(接在 3★ 之后;1★ = 100 − 3★ − 2★ 为算术余量)
# 三档统一 30%,故 1★ 余量分别为 30 / 40 / 50。
# skill level → 2-star quota (after 3★; 1★ is the remainder 100 − 3★ − 2★)
SKILL_QUOTA2 = {
    "beginner": 30.0,
    "intermediate": 30.0,
    "master": 30.0,
}


@dataclass
class PhotoMetricsV2:
    """
    单张照片进入 V2 定星的全部指标(循环阶段采集,后置阶段消费)。

    All metrics one photo carries into V2 star assignment; collected during
    the per-photo loop and consumed in the post-pass.
    """
    key: str                          # 唯一键(original_prefix)/ unique key
    detected: bool = False
    confidence: float = 0.0
    norm_sharpness: float = 0.0       # ISO 归一化后的头部锐度 / ISO-normalized head sharpness
    topiq: Optional[float] = None     # 鸟裁剪区 TOPIQ / bird-crop TOPIQ
    best_eye: float = 0.0             # 双眼最高可见度 / best eye visibility
    beak_vis: float = 0.0             # 鸟喙可见度 / beak visibility
    is_flying: bool = False
    focus_status: str = ""            # 'BEST'/'GOOD'/'BAD'/'WORST'/''(无数据)
    has_exposure_issue: bool = False
    burst_id: Optional[int] = None    # 连拍组 / burst group
    species: Optional[str] = None     # 鸟种(识鸟结果;None=未识别/未开识鸟)/ species key
    # 鸟种是否已确认(识鸟置信度达到用户门槛、会写入鸟种);低置信度候选为 False。
    # 只有确认的鸟种参与「鸟种保底」——浏览器里看得到的鸟种才需要保底。
    # Whether the species is confirmed (Bird ID at/above the user's threshold, so
    # it is stored); low-confidence candidates are False. Only confirmed species
    # get the species floor — those are the species the browser shows.
    species_confirmed: bool = False


@dataclass
class RatingV2Result:
    """V2 定星结果 / V2 star assignment result."""
    rating: int                       # -1/0/1/2/3
    q_score: Optional[float] = None   # 综合分(硬门槛淘汰者为 None)/ composite Q
    reason_key: str = ""              # i18n 原因键 / i18n reason key
    reason_args: dict = field(default_factory=dict)


def _percentile_fn(values: List[float]):
    """返回 v→批内百分位(0-1) 的查询函数 / batch percentile lookup."""
    s = sorted(values)
    n = len(s)

    def pct(v: float) -> float:
        return bisect.bisect_left(s, v) / n if n else 0.0

    return pct


def _clarity_fn(pool: List[PhotoMetricsV2]):
    """
    返回 照片→头部清晰度(0-1) 的查询函数:CLARITY_FIELDS 各项批内百分位的平均。

    参数:
        pool: 排序池(含增量参考照片)/ ranking pool, incremental references included

    Return a photo → head clarity (0-1) lookup: the mean of the photo's batch
    percentiles over CLARITY_FIELDS.
    """
    def value(p: PhotoMetricsV2, name: str) -> float:
        # report.db 的置信度只存两位小数,增量参考照片从库里读回,故统一取两位再比
        # report.db stores confidence with two decimals; compare at that precision
        v = getattr(p, name)
        return round(v, 2) if name == "confidence" else v

    pcts = [(name, _percentile_fn([value(p, name) for p in pool])) for name in CLARITY_FIELDS]

    def clarity(photo: PhotoMetricsV2) -> float:
        return sum(pct(value(photo, name)) for name, pct in pcts) / len(pcts)

    return clarity


def compute_q(photo: PhotoMetricsV2, clarity, pct_topiq, aes_weight: float = W_TOPIQ) -> float:
    """
    计算单张照片的综合质量分 Q。

    参数:
        photo: 照片指标
        clarity: 照片→头部清晰度(0-1),见 _clarity_fn / head clarity lookup
        pct_topiq: 美学分→批内百分位 / aesthetics percentile lookup
        aes_weight: 美学占比(0–1),其余归头部清晰度 / aesthetics share, the rest is head clarity

    返回:
        float: Q 分(理论范围约 -0.12 ~ 1.10)
    """
    q = (1 - aes_weight) * clarity(photo)
    q += aes_weight * pct_topiq(photo.topiq if photo.topiq is not None else 0.0)
    if photo.is_flying:
        q += BONUS_FLYING
    if photo.focus_status == "BEST":
        q += BONUS_FOCUS_BEST
    elif photo.focus_status == "WORST":
        q += PENALTY_FOCUS_WORST
    if photo.has_exposure_issue:
        q += PENALTY_EXPOSURE
    return q


def gate_photo(
    photo: PhotoMetricsV2,
    min_confidence: float = MIN_CONFIDENCE,
    aes_weight: float = W_TOPIQ,
) -> Optional[RatingV2Result]:
    """
    硬门槛判定。返回 None 表示通过全部门槛(进入排序);否则返回终局结果。

    参数:
        photo: 照片指标
        min_confidence: 置信度门槛(跟随用户 AI 置信度设置,默认 0.5)
        aes_weight: 美学占比(0–1);为 0(只看锐度)时不用美学分淘汰照片

    Hard-gate check. None means the photo passes every gate and enters the
    ranking pool; otherwise the returned result is final. min_confidence
    follows the user's AI-confidence setting. With aes_weight 0 (sharpness
    only) the aesthetics gate is off.
    """
    if not photo.detected:
        return RatingV2Result(-1, reason_key="rating_engine.reject_no_bird")
    if photo.confidence < min_confidence:
        return RatingV2Result(
            0, reason_key="rating_engine.low_confidence",
            reason_args={"confidence": photo.confidence, "threshold": min_confidence})
    if photo.best_eye < KEYPOINT_VIS_MIN and photo.beak_vis < KEYPOINT_VIS_MIN:
        return RatingV2Result(1, reason_key="rating_engine.angle_poor")
    if photo.norm_sharpness < MIN_SHARPNESS:
        return RatingV2Result(
            0, reason_key="rating_engine.low_sharpness",
            reason_args={"val": photo.norm_sharpness, "threshold": MIN_SHARPNESS})
    if aes_weight > 0 and photo.topiq is not None and photo.topiq < MIN_TOPIQ:
        return RatingV2Result(
            0, reason_key="rating_engine.low_aesthetics",
            reason_args={"val": photo.topiq, "threshold": MIN_TOPIQ})
    return None


def needs_focus_check(
    preliminary_rating: int,
    v2_enabled: bool,
    photo: Optional[PhotoMetricsV2],
    min_confidence: float = MIN_CONFIDENCE,
    aes_weight: float = W_TOPIQ,
) -> bool:
    """
    这张照片要不要做对焦检查（补读相机对焦点 + 判断落在鸟头/鸟身/鸟外）。

    V1：只对预评分 ≥1★ 的照片做，省掉 0★ 照片的 exiftool 调用。
    V2：再加上所有能进 V2 排名（过全部硬门槛）的照片。V2 的锐度门槛只有 100，
    此前一律沿用 V1 预评分，锐度介于 100 与用户 V1 锐度门槛之间的照片从不检查
    对焦——拿不到精焦加分、也不扣脱焦分，对焦状态与色标一律成了「合焦」。
    两者取并集，原来会检查的照片（如角度不佳的 1★）照旧检查。

    参数:
        preliminary_rating: V1 预评分（不含对焦、飞鸟）
        v2_enabled: 是否启用 V2 评星
        photo: V2 硬门槛所需指标（对焦字段不参与判断）；未检测到鸟时为 None
        min_confidence: 有鸟置信度门槛（跟随用户 AI 置信度设置）
        aes_weight: 美学占比（0–1），见 gate_photo / aesthetics share, see gate_photo

    返回:
        bool: 是否需要检查对焦

    Whether to read and verify the camera focus point: V1's preliminary
    >= 1 star, plus (under V2) every photo that passes V2's hard gates.
    """
    if preliminary_rating >= 1:
        return True
    if not v2_enabled or photo is None or not photo.detected:
        return False
    return gate_photo(photo, min_confidence=min_confidence, aes_weight=aes_weight) is None


def assign_ratings(
    photos: List[PhotoMetricsV2],
    quota3: float = DEFAULT_QUOTA3,
    quota2: float = DEFAULT_QUOTA2,
    burst_cap3: int = DEFAULT_BURST_CAP3,
    min_confidence: float = MIN_CONFIDENCE,
    species_floor: bool = True,
    reference_photos: Optional[List[PhotoMetricsV2]] = None,
    existing_floor_species: Optional[Set[str]] = None,
    aes_weight: float = W_TOPIQ,
) -> Dict[str, RatingV2Result]:
    """
    对一批照片统一定星(V2 主入口)。

    参数:
        photos: 待定星照片指标列表
        quota3: 3★ 配额百分比(如 20 → Q 前 20%)
        quota2: 2★ 配额百分比(接在 3★ 之后)
        burst_cap3: 同一连拍组内 3★ 上限,0 表示不限制
        species_floor: 是否执行鸟种保底(见 apply_species_floor)
        reference_photos: 增量模式下的历史参考池（仅参与分位与组内配额参照，不改写历史结果）
        existing_floor_species: 历史库中已拥有 >=2★ 照片的鸟种集合（跳过二次保底）
        aes_weight: 美学占比(0–1),其余归头部清晰度 / aesthetics share, the rest is head clarity

    返回:
        Dict[key, RatingV2Result]: 待定星照片的星级与原因

    Assign stars for the batch (V2 entry point). Hard-gated photos get
    final -1/0/1 immediately; the rest are ranked by Q and starred by quota,
    then the eye-visibility cap and the per-burst 3-star cap are applied.
    Optional ``reference_photos`` and ``existing_floor_species`` supply read-only
    historical context during incremental runs without modifying older entries.
    """
    results: Dict[str, RatingV2Result] = {}
    pool: List[PhotoMetricsV2] = []
    target_keys: Set[str] = {p.key for p in photos}

    for p in photos:
        gated = gate_photo(p, min_confidence=min_confidence, aes_weight=aes_weight)
        if gated is not None:
            results[p.key] = gated
        else:
            pool.append(p)

    if not pool:
        # 全部被硬门槛淘汰时也要做鸟种保底 / the species floor still applies
        if species_floor:
            apply_species_floor(
                photos, results, existing_floor_species=existing_floor_species
            )
        return results

    ref_pool: List[PhotoMetricsV2] = []
    if reference_photos:
        for ref in reference_photos:
            if ref.key in target_keys:
                continue
            if gate_photo(ref, min_confidence=min_confidence, aes_weight=aes_weight) is None:
                ref_pool.append(ref)

    ranking_pool = pool + ref_pool
    clarity = _clarity_fn(ranking_pool)
    # 只给题注用:锐度本身的本批位置 / caption only: where the sharpness itself stands
    pct_sharp = _percentile_fn([p.norm_sharpness for p in ranking_pool])
    pct_topiq = _percentile_fn(
        [(p.topiq if p.topiq is not None else 0.0) for p in ranking_pool]
    )

    scored = sorted(
        ((compute_q(p, clarity, pct_topiq, aes_weight), p) for p in ranking_pool),
        key=lambda x: -x[0])

    # V4.6: 按鸟种分组执行配额——排序仍用全局 Q(小样本鸟种的种内百分位
    # 噪声太大),但配额在组内切:每组 3★ 数 = ceil(组内张数 × quota3%),
    # 小样本鸟种天然保底最好的 1 张(仍受锐度兜底/眼睛封顶约束)。
    # 识鸟关闭或全部未识别时 species 均为 None → 单组,退化为全局配额。
    # V4.6: quotas are applied per species — ranking still uses the global Q
    # (within-species percentiles are too noisy for small groups), but each
    # species gets ceil(group_size × quota3%) 3-star slots, so a rare species
    # keeps its best shot (still subject to the sharpness floor / eye cap).
    # With Bird ID off every species is None → one group → global quota.
    groups: Dict[Optional[str], List[tuple]] = {}
    for q, p in scored:  # scored 已按 Q 降序,组内顺序随之有序
        groups.setdefault(p.species, []).append((q, p))

    for members in groups.values():
        gn = len(members)
        c3 = math.ceil(gn * quota3 / 100.0)
        c2 = math.ceil(gn * quota2 / 100.0)
        for gidx, (q, p) in enumerate(members):
            if p.key not in target_keys:
                continue
            if gidx < c3 and p.norm_sharpness >= QUOTA3_SHARP_FLOOR:
                star = 3
                reason_key = "rating_v2.top_quota"
            elif gidx < c3:
                # 名次进了 3★ 配额，但锐度没到 3★ 绝对兜底 → 2★。
                # 单独给原因，题注才能说清「为什么同种第一却只有 2★」。
                # Ranked into the 3★ quota but below the absolute sharpness
                # floor; a distinct reason lets the caption explain it.
                star = 2
                reason_key = "rating_v2.floor_capped"
            elif gidx < c3 + c2:
                star = 2
                reason_key = "rating_v2.mid_quota"
            else:
                star = 1
                reason_key = "rating_v2.rest_quota"
            # 眼睛可见度封顶(保留现行降档精神)/ eye-visibility cap
            if p.best_eye < EYE_CAP_THRESHOLD and star > 2:
                star = 2
                reason_key = "rating_v2.eye_capped"
            # 对焦点在鸟外且鸟头不够清晰(仲裁后仍为 WORST)→ 封顶 2★,空出的 3★ 名额不递补
            # Focus outside the bird and head not sharp enough (still WORST after
            # arbitration) -> cap at 2 stars; the freed 3-star slot is not backfilled
            if p.focus_status == "WORST" and star > 2:
                star = 2
                reason_key = "rating_v2.focus_capped"
            # reason_args 供题注使用(core/rating_caption.py):组内名次/张数、
            # 本批(排序池)百分位与配额;percent 为旧键,保留兼容。
            # reason_args feed the caption: in-group rank/size, pool
            # percentiles and quotas; "percent" is the legacy key.
            results[p.key] = RatingV2Result(
                star, q_score=q, reason_key=reason_key,
                reason_args={
                    "percent": math.ceil((gidx + 1) * 100 / gn),
                    "rank": gidx + 1,
                    "group_size": gn,
                    "pct_sharp": pct_sharp(p.norm_sharpness),
                    "pct_topiq": (pct_topiq(p.topiq) if p.topiq is not None else None),
                    "quota3": quota3,
                    "quota2": quota2,
                    "sharp_floor3": QUOTA3_SHARP_FLOOR,
                    "pool_size": len(ranking_pool),
                })

    # 连拍组内 3★ 封顶:每组只留 Q 最高的前 N 张,其余降 2★
    # Per-burst 3-star cap: keep the top-N by Q, demote the rest to 2★
    if burst_cap3 > 0:
        burst_threes: Dict[int, List[str]] = {}
        for q, p in scored:
            if p.key in results and p.burst_id is not None and results[p.key].rating == 3:
                burst_threes.setdefault(p.burst_id, []).append(p.key)
        for keys in burst_threes.values():
            for key in keys[burst_cap3:]:  # scored 已按 Q 降序,故切片即淘汰尾部
                results[key].rating = 2
                results[key].reason_key = "rating_v2.burst_capped"
                results[key].reason_args["burst_cap"] = burst_cap3

    if species_floor:
        apply_species_floor(
            photos, results, existing_floor_species=existing_floor_species
        )

    return results


def picked_indices(pool: List[dict], top_percent: float, aes_weight: float = W_TOPIQ) -> Set[int]:
    """
    挑出精选照片：美学与锐度都排在前 top_percent 的；只看锐度（0）或只看美学（1）
    时只比那一项。

    参数:
        pool: 3★ 照片，每项含 nima（美学分）与 sharpness
        top_percent: 取前多少（0–1），至少 1 张
        aes_weight: 美学占比（0–1）

    返回:
        Set[int]: 入选照片在 pool 里的下标

    Pick the photos in the top share by both aesthetics and sharpness; with
    aes_weight 0 or 1 only the one that counts is compared. Returns indices
    into pool, so entries without a file stay distinct.
    """
    count = max(1, int(len(pool) * top_percent))

    def top(key: str) -> Set[int]:
        return set(sorted(range(len(pool)), key=lambda i: pool[i][key], reverse=True)[:count])

    if aes_weight <= 0:
        return top("sharpness")
    if aes_weight >= 1:
        return top("nima")
    return top("nima") & top("sharpness")


def apply_species_floor(
    photos: List[PhotoMetricsV2],
    results: Dict[str, RatingV2Result],
    floor: int = SPECIES_FLOOR_RATING,
    existing_floor_species: Optional[Set[str]] = None,
) -> List[str]:
    """
    鸟种保底:每个已确认的鸟种在 floor 星及以上至少留一张,不够就把该种最好的
    一张提到 floor 星(只升不降,3★ 规则不受影响)。

    为什么需要:按鸟种配额本已给每种留了名额,但以下情况仍会让某个鸟种只剩
    0★/1★,用户删 0★/1★ 时整个鸟种就丢了(2026-10 实拍 119 个文件夹×鸟种中有 5 个):
      - 该种所有照片都没过硬门槛(有鸟置信度低于用户设置、美学 < 3.5 等);
      - 低置信度的同种候选与确认照片一起排名,把确认的那张挤到 1★,而候选不写
        鸟种,浏览器里这个鸟种就只剩 1★。

    「最好的一张」:先比当前星级,再比综合分 Q(过门槛者才有),再比锐度、美学、
    有鸟置信度。

    Species floor: every confirmed species keeps at least one photo at
    `floor` stars or above; otherwise its best photo is raised to `floor`
    (raise only; 3★ rules untouched). Needed because a species can still end
    at 0-1★ when all its photos fail hard gates, or when low-confidence
    candidates ranked with it push the confirmed photo down — and users who
    delete 0-1★ would lose the species. Best = current stars, then Q, then
    sharpness, aesthetics and detection confidence.

    参数 / Parameters:
        photos (List[PhotoMetricsV2]): 全批照片(含被硬门槛淘汰的)/ all photos, gated included.
        results (Dict[str, RatingV2Result]): 定星结果,原地修改 / ratings, modified in place.
        floor (int): 保底星级 / floor rating.
        existing_floor_species (Optional[Set[str]]): 历史库已达保底星级的鸟种集合 / species already >= floor in DB.

    返回 / Returns:
        List[str]: 被提级的照片键 / keys of raised photos.
    """
    groups: Dict[str, List[PhotoMetricsV2]] = {}
    for p in photos:
        if p.detected and p.species and p.species_confirmed and p.key in results:
            groups.setdefault(p.species, []).append(p)

    def _best_key(p: PhotoMetricsV2) -> tuple:
        r = results[p.key]
        return (r.rating,
                r.q_score if r.q_score is not None else float("-inf"),
                p.norm_sharpness,
                p.topiq if p.topiq is not None else 0.0,
                p.confidence)

    raised: List[str] = []
    for species_key, members in groups.items():
        if existing_floor_species and species_key in existing_floor_species:
            continue
        if max(results[m.key].rating for m in members) >= floor:
            continue
        best = max(members, key=_best_key)
        r = results[best.key]
        r.reason_args = dict(r.reason_args or {},
                             prev_rating=r.rating,
                             prev_reason_key=r.reason_key,
                             species_size=len(members))
        r.rating = floor
        r.reason_key = "rating_v2.species_floor"
        raised.append(best.key)
    return raised


def get_quota3_for_skill(level_key: str, config=None) -> float:
    """
    技能等级 → 3★ 配额。custom 从 config.custom_quota3 读取。

    Map skill level to the 3-star quota; "custom" reads config.custom_quota3.
    """
    if level_key == "custom" and config is not None:
        return float(getattr(config, "custom_quota3", DEFAULT_QUOTA3))
    return SKILL_QUOTA3.get(level_key, DEFAULT_QUOTA3)


def get_quota2_for_skill(level_key: str, config=None) -> float:
    """
    技能等级 → 2★ 配额。custom 从 config.custom_quota2 读取。

    Map skill level to the 2-star quota; "custom" reads config.custom_quota2.
    """
    if level_key == "custom" and config is not None:
        return float(getattr(config, "custom_quota2", DEFAULT_QUOTA2))
    return SKILL_QUOTA2.get(level_key, DEFAULT_QUOTA2)
