# -*- coding: utf-8 -*-
"""
选片开始前的摘要（无 Qt 依赖）——`process DIR --plan` 与旧主窗口开始确认框共用。

Birdsville 的选片对话框在用户点「开始」前调用 `process DIR --plan --jsonl`，显示：
照片数与格式、要不要搬文件、各星级进哪个目录、识鸟国家、连拍 / 格式筛选 / 存储卡
等提示；危险目录或没有照片时给出原因、禁用「开始」。

**只读**：不建 .superpicky、不写 report.db、不改设置、不动任何文件。

口径与命令行 `process` 一致：只看所选文件夹本身（不进子文件夹）的照片，按当前的
格式筛选规则（#126）计数（core.incremental_cull.classify_photo_names，与 PhotoProcessor
同一套规则）。旧主窗口会把有照片的子文件夹逐个处理（批量模式），那是另一回事。

可移动盘检测、格式筛选说明、连拍说明、目录清单这几段原来写在 ui/main_window.py
里，现在搬到这里，主窗口改为调用它们，两边只有一份逻辑。

Pre-run summary (Qt-free) shared by `process DIR --plan` and the legacy main
window's start confirmation. Read-only. Counts only the chosen folder's
top-level photos under the active format filter, exactly as CLI `process`.
"""

from __future__ import annotations

import os
import sys
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple

Translator = Callable[..., str]

# plan 返回的直接子文件夹列表上限 / Max direct subfolders returned by build_plan
MAX_PLAN_SUBFOLDERS = 200


# ---------------------------------------------------------------------------
# 从主窗口搬来的几段逻辑 / Pieces moved out of the main window
# ---------------------------------------------------------------------------

def is_removable_path(path: Optional[str]) -> bool:
    """
    目录是否在可移动磁盘（存储卡 / U 盘）上。检测失败时保守返回 False，不挡正常使用。

    - Windows：GetDriveTypeW == DRIVE_REMOVABLE
    - macOS：真实路径在 /Volumes/ 下

    参数:
    path (Optional[str]): 要检测的目录

    返回:
    bool: 在可移动磁盘上为 True

    Whether the folder sits on a removable drive (card / USB stick); False on
    any detection error so it never blocks legitimate use.
    """
    if not path:
        return False
    try:
        if sys.platform == "win32":
            import ctypes

            drive = os.path.splitdrive(os.path.abspath(path))[0]
            if not drive:
                return False
            drive_removable = 2
            return ctypes.windll.kernel32.GetDriveTypeW(drive + "\\") == drive_removable
        if sys.platform == "darwin":
            return os.path.realpath(path).startswith("/Volumes/")
    except Exception:
        return False
    return False


def format_filter_note(cfg: Any, t: Translator, is_english: bool) -> str:
    """
    文件格式筛选生效时的一句说明（如「…只处理 Canon、DNG…」），没开筛选返回空串（#126）。

    参数:
    cfg: AdvancedConfig 实例
    t (Translator): 翻译函数
    is_english (bool): 是否英文界面（决定分隔符）

    返回:
    str: 说明；未启用筛选时为空串

    The note describing the active format filter, or "" when not filtering.
    """
    from core.format_filter import BRAND_LABELS

    if cfg.format_filter_mode != "selected":
        return ""
    groups = cfg.format_filter_groups
    if not groups:
        # 一个格式都没勾：整句提示「不会处理任何照片」/ nothing checked
        return t("dialogs.note_format_filter_none")
    names = [BRAND_LABELS.get(g) or t(f"settings.culling_formats_{g}") for g in groups]
    sep = ", " if is_english else "、"
    return t("dialogs.note_format_filter", formats=sep.join(names))


def burst_note(cfg: Any, t: Translator, organize: bool = True) -> str:
    """
    连拍说明。只有真会整理文件（要整理、非平铺、开了「连拍归入文件夹」）时才说合并进
    文件夹；否则只识别连拍分组、不移动文件（#145）。张数取实际配置 burst_min_count。

    参数:
    cfg: AdvancedConfig 实例
    t (Translator): 翻译函数
    organize (bool): 这一次是否整理文件（命令行 --no-organize 时为 False）

    返回:
    str: 说明

    The burst note: claims files are merged into a folder only when files are
    actually organized; otherwise bursts are only grouped (#145).
    """
    from core.folder_layout import LAYOUT_FLAT

    moves = organize and cfg.folder_layout != LAYOUT_FLAT and cfg.burst_group_folders
    key = "dialogs.note_burst" if moves else "dialogs.note_burst_detect_only"
    return t(key, count=cfg.burst_min_count)


def folder_rows(layout: str, birdid_on: bool, t: Translator) -> List[Dict[str, Any]]:
    """
    各星级进哪个目录（平铺布局返回空列表）。目录名用 compute_target_folder 现算，
    与实际搬文件同源；分隔符统一显示为 "/"。

    参数:
    layout (str): folder_layout 设置
    birdid_on (bool): 是否开自动识鸟（决定 2 星以上是否按鸟种分目录）
    t (Translator): 翻译函数

    返回:
    List[Dict[str, Any]]: `{"rating": 3, "label": "3星", "path": "<鸟种>/3星_优选"}` 列表，
        依次为 3 / 2 / 1 / 0 星

    The target folder per rating (empty for the flat layout), computed by the
    same compute_target_folder the move uses, shown with "/" separators.
    """
    from core.folder_layout import LAYOUT_FLAT, compute_target_folder, normalize_layout

    layout = normalize_layout(layout)
    if layout == LAYOUT_FLAT:
        return []
    other_birds = t("logs.folder_other_birds")
    species = t("dialogs.file_organization_species") if birdid_on else None
    rows = [
        (t("dialogs.file_organization_star", n=3), 3),
        (t("dialogs.file_organization_star", n=2), 2),
        (t("dialogs.file_organization_star", n=1), 1),
        (t("dialogs.file_organization_reject"), 0),
    ]
    return [
        {"rating": rating, "label": label,
         "path": compute_target_folder(rating, species, layout, other_birds).replace(os.sep, "/")}
        for label, rating in rows
    ]


# ---------------------------------------------------------------------------
# 摘要 / The plan
# ---------------------------------------------------------------------------

def _count_photos(directory: str, allowed_exts: Any,
                  organized: Iterable[str]) -> Tuple[int, Dict[str, int], int]:
    """
    按格式筛选规则数照片：所选文件夹顶层的，加上重选前会移回顶层的（与 PhotoProcessor 同口径）。

    参数:
    directory (str): 目录
    allowed_exts: 允许的小写扩展名集合；None 表示全部
    organized (Iterable[str]): 会移回顶层的文件名；与顶层或彼此同名的只算一次

    返回:
    Tuple[int, Dict[str, int], int]: (照片张数, 按主文件扩展名计数, 顶层被格式筛选跳过的文件数)

    Count the top-level photos plus those moved back before culling again, under
    the format filter, as PhotoProcessor does. Same names count once. Returns
    (count, count per primary extension, top-level files skipped by the filter).
    """
    from core.incremental_cull import classify_photo_names

    try:
        top = {n for n in os.listdir(directory) if os.path.isfile(os.path.join(directory, n))}
    except OSError:
        top = set()
    filtered_out = len(classify_photo_names(top, allowed_exts).filtered_out)
    scan = classify_photo_names(top.union(organized), allowed_exts)
    by_format: Dict[str, int] = {}
    for ext in scan.raw_dict.values():
        key = ext.lstrip(".").upper()
        by_format[key] = by_format.get(key, 0) + 1
    standalone = [n for n in scan.files_tbr if os.path.splitext(n)[0] not in scan.raw_dict]
    for name in standalone:
        key = os.path.splitext(name)[1].lstrip(".").upper()
        by_format[key] = by_format.get(key, 0) + 1
    total = len(scan.raw_dict) + len(standalone)
    return total, dict(sorted(by_format.items())), filtered_out


def _organized_names(directory: str, db_paths: Dict[str, Tuple[str, str]]) -> Set[str]:
    """
    选过片的文件夹里，重选前会从子文件夹移回顶层的文件名。

    两个来源合在一起，与重置（core.directory_reset）一致：report.db 里记着、文件还在的；
    以及按目录结构认出的星级 / 鸟种目录里的全部文件——照片选完后被改过名时记录对不上，
    只能靠后者。

    参数:
    directory (str): 选片目录
    db_paths (Dict[str, Tuple[str, str]]): report.db 里每张照片的 (original_path, current_path)

    返回:
    Set[str]: 文件名（不含目录）

    Names of the files a reset moves back to the top level: those on record that
    still exist, plus everything in the rating / species folders recognised by
    structure, which is the only match once photos were renamed after the cull.
    """
    from tools.find_bird_util import list_flatten_files

    names: Set[str] = set()
    for _original, current in db_paths.values():
        parts = current.replace("\\", "/").split("/")
        if len(parts) > 1 and os.path.isfile(os.path.join(directory, *parts)):
            names.add(parts[-1])
    names.update(os.path.basename(p) for p in list_flatten_files(directory))
    return names


def _unrecorded(directory: str, cfg: Any) -> Optional[Dict[str, Any]]:
    """
    整理过、但选片记录不在了的文件夹（例如在 Lightroom 里移动过，隐藏的记录没跟着走）：
    重置会移回顶层的照片张数，以及会被拆开的子文件夹。

    参数:
    directory (str): 选片目录
    cfg: AdvancedConfig 实例

    返回:
    Optional[Dict[str, Any]]: {"photos": 张数, "folders": [子文件夹名]}；不是这种情况时为 None

    A folder organized before whose cull record is gone (as after a move in Lightroom, which
    leaves hidden files behind): how many photos a reset moves back and which subfolders it
    takes apart. None when this is not the case.
    """
    from tools.find_bird_util import list_flatten_files, unrecorded_cull_dirs

    dirs = unrecorded_cull_dirs(directory)
    if not dirs:
        return None
    names = {os.path.basename(p) for p in list_flatten_files(directory)}
    total, _by_format, _skipped = _count_photos(directory, cfg.get_allowed_extensions(), names)
    return {"photos": total, "folders": [os.path.basename(d) for d in dirs]} if total else None


def _birdid_summary(settings: Any, cfg: Any, i18n: Any) -> Dict[str, Any]:
    """
    识鸟这一项的摘要：开没开、数据源、国家 / 省州代码和一句显示文字。

    参数:
    settings: ProcessingSettings（已合并命令行参数与设置）
    cfg: AdvancedConfig 实例
    i18n: I18n 实例

    返回:
    Dict[str, Any]: on / source / country / region / label

    The Bird ID summary: whether it is on, the data source, the country /
    region codes and one display line.
    """
    on = bool(settings.auto_identify)
    source = "ebird" if settings.birdid_use_geo_filter else "global"
    country = settings.birdid_country_code or None
    if country == "GLOBAL":
        country = None
    region = (settings.birdid_region_code or None) if country else None
    label: Optional[str] = None
    if on:
        if source == "global":
            label = i18n.t("settings.birdid_source_gbif")
        elif country is None:
            label = i18n.t("birdid.country_auto_gps")
        else:
            from core.country_shortlist import country_display_name
            from core.region_data import country_index, load_regions_data, region_display_name

            is_english = i18n.current_lang.startswith("en")
            index = country_index(load_regions_data())
            label = country_display_name(country, i18n.t, is_english, index) or country
            sub = {r.get("code"): r for r in index.get(country, {}).get("regions", [])}
            if region and region in sub:
                label += " - " + region_display_name(sub[region], is_english)
    return {"on": on, "source": source, "country": country, "region": region, "label": label}


def build_plan(directory: str, settings: Any, *, organize: bool, cfg: Any,
               i18n: Any) -> Dict[str, Any]:
    """
    生成开始前摘要（plan 事件的内容，不含 "event" 键）。只读。

    参数:
    directory (str): 要选片的文件夹
    settings: ProcessingSettings（tools.cli_settings.resolve_processing_settings 的结果，
        已合并命令行参数与设置）
    organize (bool): 这一次是否整理文件（命令行 --no-organize 时为 False）
    cfg: AdvancedConfig 实例（已应用命令行的临时覆盖，不保存）
    i18n: I18n 实例（按 --lang 选好语言）

    返回:
    Dict[str, Any]: dir / blocked / photos / subfolders_with_photos / removable /
        resume_available / processed / unrecorded / reset_scope / moves_files / folders / settings / notes

    Build the pre-run summary (the plan event body). Read-only.
    """
    from core.folder_layout import LAYOUT_FLAT, normalize_layout
    from core.incremental_cull import inspect_directory_delta
    from core.recursive_scanner import (DEFAULT_SCAN_MAX_DEPTH, is_dangerous_root,
                                        scan_directories)
    from core.settings_schema import effective_rating
    from tools.resume_state import ResumeStateManager

    t = i18n.t
    directory = os.path.abspath(directory)
    plan: Dict[str, Any] = {
        "dir": directory, "blocked": None,
        "photos": {"total": 0, "by_format": {}, "filtered_out": 0},
        "subfolders_with_photos": 0, "subfolders": [], "subfolders_truncated": False,
        "removable": False, "resume_available": False,
        "processed": None, "unrecorded": None, "reset_scope": None, "moves_files": False, "folders": [], "settings": {}, "notes": [],
    }

    dangerous, reason = is_dangerous_root(directory)
    if dangerous:
        plan["blocked"] = {"code": "dangerous_dir",
                           "message": t("health.dangerous_dir_msg", directory=directory,
                                        reason=reason)}
        return plan

    delta = inspect_directory_delta(directory)
    # 上次选片已移进鸟种 / 星级子文件夹的照片也算：重置后重选会先把它们移回来。
    # 没有选片记录的文件夹不会先重置，只看顶层。
    # Photos the last run moved into species / rating subfolders count too: culling again
    # after a reset moves them back first. Without a cull record there is no reset.
    organized = (_organized_names(directory, delta.db_paths)
                 if delta.has_valid_db and delta.existing_count > 0 else set())
    total, by_format, filtered_out = _count_photos(
        directory, cfg.get_allowed_extensions(), organized)
    plan["photos"] = {"total": total, "by_format": by_format, "filtered_out": filtered_out}
    if total == 0:
        try:
            subs = [d for d in scan_directories(directory, max_depth=DEFAULT_SCAN_MAX_DEPTH)
                    if os.path.abspath(d.path) != directory]
        except Exception:
            subs = []
        plan["subfolders_with_photos"] = len(subs)
        # 直接子文件夹中顶层有照片的那些（按名称排序，绝对路径，最多 MAX_PLAN_SUBFOLDERS 个）
        # Direct subfolders whose top level has photos (sorted by name, abs paths, capped)
        direct_subs = sorted(
            (os.path.abspath(d.path) for d in subs if d.depth == 1 and d.photo_count > 0),
            key=lambda p: os.path.basename(p).casefold(),
        )
        plan["subfolders"] = direct_subs[:MAX_PLAN_SUBFOLDERS]
        plan["subfolders_truncated"] = len(direct_subs) > MAX_PLAN_SUBFOLDERS
        plan["unrecorded"] = None if organized else _unrecorded(directory, cfg)
        # 仍然算 blocked：不认识 unrecorded 的调用方不会直接开始。
        # Still blocked, so callers unaware of `unrecorded` do not just start.
        key = "cli.plan_unrecorded" if plan["unrecorded"] else "cli.plan_no_photos_root"
        message = t(key, directory=directory)
        if subs and not plan["unrecorded"]:
            message += "\n" + t("cli.plan_subfolders_hint", count=len(subs))
        plan["blocked"] = {"code": "no_photos", "message": message}

    plan["removable"] = is_removable_path(directory)
    try:
        plan["resume_available"] = bool(ResumeStateManager(directory).exists())
    except Exception:
        plan["resume_available"] = False
    if delta.has_valid_db and delta.existing_count > 0:
        plan["processed"] = {"existing": int(delta.existing_count), "new": int(delta.new_count),
                             "manual": int(delta.manual_count)}
        plan["previous_aesthetics_weight"] = delta.aesthetics_weight
        plan["older_rating_formula"] = delta.older_formula

    if plan["processed"] or plan["unrecorded"]:
        from core.reset_scope import inspect_reset_scope
        plan["reset_scope"] = inspect_reset_scope(directory)

    layout = normalize_layout(cfg.folder_layout)
    birdid = _birdid_summary(settings, cfg, i18n)
    plan["moves_files"] = bool(organize and layout != LAYOUT_FLAT)
    plan["folders"] = folder_rows(layout, birdid["on"], t) if plan["moves_files"] else []
    rating = effective_rating(cfg)
    plan["settings"] = {
        "skill_level": cfg.skill_level,
        "rating_algorithm": cfg.rating_algorithm,
        "quota3": rating["rating_quota3"], "quota2": rating["rating_quota2"],
        "aesthetics_weight": cfg.v2_aesthetics_weight,
        "sharpness": settings.sharpness_threshold, "aesthetics": settings.nima_threshold,
        "flight": bool(settings.detect_flight), "burst": bool(settings.detect_burst),
        "birdid": birdid, "folder_layout": layout,
        "metadata_write_mode": cfg.get_metadata_write_mode(),
    }

    # 提示的顺序与旧确认框一致 / Notes in the legacy confirmation's order
    notes: List[str] = []
    if plan["processed"]:
        notes.append(t("cli.plan_note_processed", **plan["processed"]))
        if cfg.rating_algorithm == "v2" and delta.aesthetics_weight not in (None, cfg.v2_aesthetics_weight):
            notes.append(t("cli.plan_note_aes_weight", old=delta.aesthetics_weight, new=cfg.v2_aesthetics_weight))
        # 两次都只看美学时，算法改动不影响名次 / Aesthetics only both times: the formula does not matter
        if (cfg.rating_algorithm == "v2" and delta.older_formula
                and not delta.aesthetics_weight == cfg.v2_aesthetics_weight == 100):
            notes.append(t("cli.plan_note_formula"))
    if plan["resume_available"]:
        notes.append(t("cli.plan_note_resume"))
    if not plan["moves_files"]:
        notes.append(t("cli.plan_note_no_move"))
    if settings.detect_flight:
        notes.append(t("dialogs.note_flight"))
    if birdid["on"]:
        notes.append(t("dialogs.note_birdid"))
        if birdid["label"]:
            notes.append(t("cli.plan_note_birdid_location", location=birdid["label"]))
    if settings.detect_burst:
        notes.append(burst_note(cfg, t, organize=plan["moves_files"]))
    fmt = format_filter_note(cfg, t, i18n.current_lang.startswith("en"))
    if fmt:
        notes.append(fmt)
    if plan["removable"]:
        notes.append(t("cli.plan_note_removable"))
    plan["notes"] = notes
    return plan
