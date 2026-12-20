# -*- coding: utf-8 -*-
"""
鸟名查询与物种详情核心逻辑（无 Qt 依赖）。

从 `ui/birdname_search_widget.py` 抽离，供旧 PySide6 鸟名查询窗口与
5.0 引擎命令 `species search` / `species info` 共用，确保搜索排序、
拼音、eBird 代码、北美四字母代码、英文别名、罕见度分档、自定义罕见指数、
IUCN、国家保护等级与简介规则单一事实源。

本模块**不得 import 任何 Qt 模块**。

Qt-free core species search and detail lookup shared by the legacy
BirdNameSearchWidget and the 5.0 engine `species search` / `species info`
commands. Must never import Qt.
"""

from __future__ import annotations

import os
import sqlite3
from typing import Any, Dict, List, Optional

from core import china_protection as _china
from core.custom_rarity import lookup_index as lookup_custom_rarity
from core.rarity_tier import (
    format_rarity_values,
    gbif_score_to_tier,
    get_score_override,
)
from config import get_install_scoped_resource_path
from tools.i18n import get_i18n
from tools.pinyin_names import pinyin_for
from tools.zh_convert import species_cn, zh_text

_RARITY_TIER_KEYS = ("common", "occasional", "uncommon", "rare", "legendary")


def get_birdname_db_path() -> str:
    """
    获取鸟名数据库 `ioc/birdname.db` 路径。

    返回 / Returns:
        str: 数据库绝对路径。
    """
    return str(get_install_scoped_resource_path(os.path.join("ioc", "birdname.db")))


def get_bird_reference_db_path() -> str:
    """
    获取参考库 `birdid/data/bird_reference.sqlite` 路径（罕见度 / IUCN / 简介）。

    返回 / Returns:
        str: 参考库绝对路径。
    """
    return str(
        get_install_scoped_resource_path(
            os.path.join("birdid", "data", "bird_reference.sqlite")
        )
    )


def create_reference_db_manager(ref_path: Optional[str] = None) -> Optional[Any]:
    """
    尝试创建 `BirdDatabaseManager`；缺库或加载失败时静默返回 None。

    参数 / Parameters:
        ref_path (Optional[str]): 可选参考库路径，默认走安装目录解析。

    返回 / Returns:
        Optional[BirdDatabaseManager]: 管理器实例，失败时 None。
    """
    try:
        path = ref_path or get_bird_reference_db_path()
        if not os.path.exists(path):
            return None
        from birdid.bird_database_manager import BirdDatabaseManager

        return BirdDatabaseManager(path)
    except Exception:
        return None


def get_default_version_id(db_path: Optional[str] = None) -> Optional[int]:
    """
    按共享排序规则取默认名录版本的 `version_id`（优先覆盖面与最新版本）。

    参数 / Parameters:
        db_path (Optional[str]): 可选 `birdname.db` 路径。

    返回 / Returns:
        Optional[int]: 默认版本 ID，缺库或无版本时为 None。
    """
    path = db_path or get_birdname_db_path()
    if not os.path.exists(path):
        return None
    from tools.birdname_versions import load_versions, order_versions

    versions = order_versions(load_versions(path))
    if not versions:
        return None
    return int(versions[0]["version_id"])


def search_birds(
    query: str,
    *,
    version_id: Optional[int] = None,
    db_path: Optional[str] = None,
    limit: int = 50,
    lang: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """
    在 `birdname.db` 中搜索鸟名：支持中/英文/学名、简体拼音与首字母、
    繁体台湾名、英文别名、eBird 代码前缀、北美四字母代码，并按匹配度与模型种优先排序。

    参数 / Parameters:
        query (str): 用户输入的搜索词。
        version_id (Optional[int]): 名录版本 ID；None 时自动使用默认版本。
        db_path (Optional[str]): 可选数据库路径。
        limit (int): 最大返回条数（默认 50）。
        lang (Optional[str]): 界面语言（默认取 `get_i18n().current_lang`）。

    返回 / Returns:
        List[Dict[str, Any]]: 命中的鸟种行字典列表。
    """
    text = (query or "").strip()
    if not text:
        return []
    path = db_path or get_birdname_db_path()
    if not os.path.exists(path):
        return []
    vid = version_id if version_id is not None else get_default_version_id(path)
    if vid is None:
        return []

    limit = max(1, min(int(limit), 200))
    current_lang = lang if lang is not None else get_i18n().current_lang

    from tools.birdname_versions import (
        catalog_code_search,
        catalog_pinyin_search,
        catalog_search_extras,
    )
    from tools.zh_convert import tw_search_clause

    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        cursor = conn.cursor()
        alias_where, model_order = catalog_search_extras(conn)
        tw_where, tw_params, exact_cn = tw_search_clause(text, conn, lang=current_lang)
        code = catalog_code_search(conn, text)
        py = catalog_pinyin_search(text, lang=current_lang)

        sql = f"""
            SELECT * FROM birds
            WHERE version_id = ? AND (
                chinese_name LIKE ? OR
                english_name LIKE ? OR
                latin_name LIKE ?{py.where}{alias_where}{tw_where}{code.where}
            )
            ORDER BY
                CASE
                    WHEN chinese_name = ? THEN 1
                    WHEN english_name = ? THEN 2{py.rank}{code.rank}
                    WHEN chinese_name LIKE ? THEN 5
                    WHEN english_name LIKE ? THEN 6{code.prefix_rank}
                    ELSE 7
                END,
                {model_order}chinese_name
            LIMIT ?
        """
        params = (
            vid,
            f"%{text}%",
            f"%{text}%",
            f"%{text}%",
            *py.where_params,
            *((f"%{text}%",) if alias_where else ()),
            *tw_params,
            *code.where_params,
            exact_cn,
            text,
            *py.rank_params,
            *code.rank_params,
            f"{text}%",
            f"{text}%",
            *code.prefix_rank_params,
            limit,
        )
        cursor.execute(sql, params)
        rows = cursor.fetchall()
        results: List[Dict[str, Any]] = []
        for row in rows:
            keys = set(row.keys())
            item: Dict[str, Any] = {
                "bird_id": row["bird_id"],
                "chinese_name": row["chinese_name"],
                "english_name": row["english_name"],
                "latin_name": row["latin_name"],
                "pinyin_name": row["pinyin_name"],
                "abbreviation": row["abbreviation"],
                "in_model": row["in_model"] if "in_model" in keys else None,
            }
            for opt_col in (
                "traditional_name",
                "ebird_code",
                "alpha4",
                "order_en",
                "family_en",
                "order_zh",
                "family_zh",
                "search_aliases",
            ):
                if opt_col in keys:
                    item[opt_col] = row[opt_col]
            results.append(item)
        return results
    finally:
        conn.close()


def classify_match(row: Dict[str, Any], query: str) -> str:
    """
    判定搜索词命中的字段类别，返回 `"cn" | "en" | "sci" | "pinyin" | "ebird" | "4letter"`。

    参数 / Parameters:
        row (Dict[str, Any]): `search_birds` 返回的一行字典。
        query (str): 原始搜索词。

    返回 / Returns:
        str: 命中字段类别标签。
    """
    q = (query or "").strip()
    ql = q.lower()
    if not ql:
        return "en"

    cn = (row.get("chinese_name") or "").lower()
    tw = (row.get("traditional_name") or "").lower()
    en = (row.get("english_name") or "").lower()
    sci = (row.get("latin_name") or "").lower()
    ebird = (row.get("ebird_code") or "").lower()
    alpha4 = (row.get("alpha4") or "").lower()
    aliases = (row.get("search_aliases") or "").lower()
    py = (row.get("pinyin_name") or "").lower()
    abbr = (row.get("abbreviation") or "").lower()

    if len(ql) == 4 and ql.isalpha() and alpha4 and ql == alpha4:
        return "4letter"
    if ebird and (ql == ebird or (len(ql) >= 4 and ebird.startswith(ql))):
        return "ebird"
    if (cn and ql in cn) or (tw and ql in tw):
        return "cn"
    if (en and ql in en) or (aliases and ql in aliases):
        return "en"
    if sci and ql in sci:
        return "sci"
    q_nospace = ql.replace(" ", "")
    if (py and (ql in py or (q_nospace and q_nospace in py.replace(" ", "")))) or (abbr and ql in abbr):
        return "pinyin"
    return "en"


def _fetch_intro_en(scientific_name: str, ref_path: Optional[str] = None) -> Optional[str]:
    """
    从参考库 `BirdCountInfo.wikipedia_intro_en` 读取英文简介。

    参数 / Parameters:
        scientific_name (str): 学名。
        ref_path (Optional[str]): 可选参考库路径。

    返回 / Returns:
        Optional[str]: 英文简介文本，无则返回 None。
    """
    if not scientific_name:
        return None
    path = ref_path or get_bird_reference_db_path()
    if not os.path.exists(path):
        return None
    try:
        con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
        try:
            row = con.execute(
                "SELECT wikipedia_intro_en FROM BirdCountInfo WHERE scientific_name = ? LIMIT 1",
                (scientific_name.strip(),),
            ).fetchone()
            if row and row[0] and str(row[0]).strip():
                return str(row[0]).strip()
        finally:
            con.close()
    except sqlite3.Error:
        pass
    return None


def get_species_detail(
    bird_data: Dict[str, Any],
    *,
    db_manager: Optional[Any] = None,
    lang: Optional[str] = None,
) -> Dict[str, Any]:
    """
    汇总单个鸟种的展示详情（罕见度分档、自定义指数、IUCN、国家保护等级、拼音、简介、科/目）。

    参数 / Parameters:
        bird_data (Dict[str, Any]): 鸟名记录字典（含 chinese_name / english_name / latin_name 等）。
        db_manager (Optional[Any]): 参考库管理器；为 None 时自动降级（仍查保护等级/拼音/自定义指数）。
        lang (Optional[str]): 界面语言（默认取 `get_i18n().current_lang`）。

    返回 / Returns:
        Dict[str, Any]: 完整详情字典，供旧窗口与 `species info --json` 共用。
    """
    current_lang = lang if lang is not None else get_i18n().current_lang
    is_en = current_lang.startswith("en")
    is_zh_cn = current_lang == "zh_CN"

    cn_raw = (bird_data.get("chinese_name") or "").strip()
    en_raw = (bird_data.get("english_name") or "").strip()
    latin = (bird_data.get("latin_name") or "").strip()

    info: Optional[Dict[str, Any]] = None
    if db_manager is not None and latin:
        try:
            info = db_manager.get_extra_info_by_scientific_name(latin)
        except Exception:
            info = None

    score = info.get("gbif_rarity_100") if info else None
    if score is None and latin:
        score = get_score_override(latin)
    custom_idx = lookup_custom_rarity(cn_raw, en_raw)
    score_text = format_rarity_values(score, custom_idx)
    tier_idx = gbif_score_to_tier(score) if score is not None else None
    rarity_tier = _RARITY_TIER_KEYS[tier_idx] if tier_idx is not None else None

    iucn = (info.get("iucn_category") if info else None) or None

    prot_level = _china.get_level(latin, cn_raw, en_raw)
    prot_label = _china.label(prot_level, current_lang)
    prot_color = _china.color(prot_level) if prot_label else None

    pinyin = (pinyin_for(cn_raw) or None) if (is_zh_cn and cn_raw) else None
    cn_display = species_cn(cn_raw, lang=current_lang) if cn_raw else None

    ref_path = getattr(db_manager, "db_path", None) if db_manager is not None else None
    if is_en:
        intro = _fetch_intro_en(latin, ref_path=ref_path)
    else:
        desc_zh = ((info.get("short_description_zh") if info else None) or "").strip()
        intro = zh_text(desc_zh, lang=current_lang) if desc_zh else None

    if is_en:
        family = (bird_data.get("family_en") or "").strip() or None
        order = (bird_data.get("order_en") or "").strip() or None
    else:
        fam_raw = (bird_data.get("family_zh") or bird_data.get("family_en") or "").strip()
        ord_raw = (bird_data.get("order_zh") or bird_data.get("order_en") or "").strip()
        family = zh_text(fam_raw, lang=current_lang) if fam_raw else None
        order = zh_text(ord_raw, lang=current_lang) if ord_raw else None

    ebird_code = (bird_data.get("ebird_code") or "").strip() or None

    return {
        "key": latin or cn_raw or en_raw,
        "cn_name": cn_display,
        "en_name": en_raw or None,
        "scientific_name": latin or None,
        "family": family,
        "order": order,
        "gbif_rarity_100": score,
        "custom_rarity": custom_idx,
        "rarity_score_text": score_text,
        "rarity_tier_index": tier_idx,
        "rarity_tier": rarity_tier,
        "iucn": iucn,
        "intro": intro,
        "china_protection_level": prot_level,
        "china_protection": prot_label,
        "china_protection_color": prot_color,
        "pinyin": pinyin,
        "ebird_code": ebird_code,
    }


def find_bird_by_key(
    key: str,
    *,
    version_id: Optional[int] = None,
    db_path: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    按 `key`（学名）在 `birdname.db` 默认版本中精确查找鸟种行。

    参数 / Parameters:
        key (str): 鸟种键（学名，忽略首尾空白，精确匹配优先，不区分大小写兜底）。
        version_id (Optional[int]): 名录版本 ID；None 时取默认版本。
        db_path (Optional[str]): 可选数据库路径。

    返回 / Returns:
        Optional[Dict[str, Any]]: 命中的鸟种行字典，未找到返回 None。
    """
    target = (key or "").strip()
    if not target:
        return None
    path = db_path or get_birdname_db_path()
    if not os.path.exists(path):
        return None
    vid = version_id if version_id is not None else get_default_version_id(path)
    if vid is None:
        return None

    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute(
            "SELECT * FROM birds WHERE version_id = ? AND latin_name = ? LIMIT 1",
            (vid, target),
        ).fetchone()
        if row is None:
            row = conn.execute(
                "SELECT * FROM birds WHERE version_id = ? AND LOWER(latin_name) = LOWER(?) LIMIT 1",
                (vid, target),
            ).fetchone()
        if row is None:
            return None
        return dict(row)
    finally:
        conn.close()


def search_species_json(
    query: str,
    *,
    limit: int = 30,
    lang: Optional[str] = None,
    db_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    `species search <query> --json` 输出组装。

    参数 / Parameters:
        query (str): 搜索词。
        limit (int): 最大返回条数（默认 30）。
        lang (Optional[str]): 界面语言。
        db_path (Optional[str]): 可选数据库路径。

    返回 / Returns:
        Dict[str, Any]: `{"query": ..., "results": [...]}`。
    """
    current_lang = lang if lang is not None else get_i18n().current_lang
    is_zh_cn = current_lang == "zh_CN"
    rows = search_birds(query, limit=limit, lang=current_lang, db_path=db_path)
    items: List[Dict[str, Any]] = []
    for row in rows:
        cn_raw = (row.get("chinese_name") or "").strip()
        en_raw = (row.get("english_name") or "").strip()
        sci = (row.get("latin_name") or "").strip()
        cn_display = species_cn(cn_raw, lang=current_lang) if cn_raw else None
        pinyin = (pinyin_for(cn_raw) or None) if (is_zh_cn and cn_raw) else None
        items.append(
            {
                "key": sci or cn_raw or en_raw,
                "cn_name": cn_display,
                "en_name": en_raw or None,
                "scientific_name": sci or None,
                "ebird_code": (row.get("ebird_code") or "").strip() or None,
                "pinyin": pinyin,
                "match": classify_match(row, query),
            }
        )
    return {"query": query, "results": items}


def species_info_json(
    key: str,
    *,
    lang: Optional[str] = None,
    db_path: Optional[str] = None,
    ref_path: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    `species info <key> --json` 输出组装；未找到返回 None。

    参数 / Parameters:
        key (str): 鸟种键（学名）。
        lang (Optional[str]): 界面语言。
        db_path (Optional[str]): 可选 `birdname.db` 路径。
        ref_path (Optional[str]): 可选 `bird_reference.sqlite` 路径。

    返回 / Returns:
        Optional[Dict[str, Any]]: 详情字典，未找到返回 None。
    """
    current_lang = lang if lang is not None else get_i18n().current_lang
    row = find_bird_by_key(key, db_path=db_path)
    if row is None:
        return None
    db_manager = create_reference_db_manager(ref_path)
    detail = get_species_detail(row, db_manager=db_manager, lang=current_lang)
    return {
        "key": detail["key"],
        "cn_name": detail["cn_name"],
        "en_name": detail["en_name"],
        "scientific_name": detail["scientific_name"],
        "family": detail["family"],
        "order": detail["order"],
        "rarity_tier": detail["rarity_tier"],
        "iucn": detail["iucn"],
        "intro": detail["intro"],
        "china_protection": detail["china_protection"],
        "pinyin": detail["pinyin"],
        "ebird_code": detail["ebird_code"],
    }
